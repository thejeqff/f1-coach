import { getAnyTrackReference } from "../shared/disciplineReferenceData";
import type {
  CornerMetric,
  ExtraChannelMeta,
  FullLapTrace60Hz,
  LapDisciplineMetrics,
  LapInputMetrics,
  ParsedSessionPayload,
  RacingDiscipline,
  SessionCapabilities,
  TracePoint,
} from "../shared/types";
import { cToF, formatLapTime, kgToLbs, kphToMph } from "../shared/units";

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
export function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function createEmptyFullLap60Hz(
  lapNumber: number,
  options?: { version?: 1 | 2; sampleRateHz?: number }
): FullLapTrace60Hz {
  const version = options?.version ?? 1;
  return {
    version,
    lap_number: lapNumber,
    sample_count: 0,
    ...(options?.sampleRateHz ? { sample_rate_hz: options.sampleRateHz } : {}),
    d: [],
    t: [],
    spd: [],
    thr: [],
    brk: [],
    str: [],
    g: [],
    rpm: [],
    ers: [],
    ers_mode: [],
    aero: [],
    ot: [],
    gx: [],
    gy: [],
    x: [],
    y: [],
    slip: [[], [], [], []],
    tyre_t: [[], [], [], []],
    terrain: [[], [], [], []],
  };
}

export function createEmptyFullLapTrace(
  lapNumber: number,
  sampleRateHz: number,
  caps: SessionCapabilities
): FullLapTrace60Hz {
  const full = createEmptyFullLap60Hz(lapNumber, { version: 2, sampleRateHz: round1(sampleRateHz) });
  if (caps.has_clutch) full.clt = [];
  if (caps.has_handbrake) full.hb = [];
  if (caps.has_abs_tc_channels) {
    full.abs = [];
    full.tc = [];
  }
  if (caps.has_elevation) full.z = [];
  if (caps.has_yaw) full.yaw = [];
  if (caps.has_suspension || caps.has_elevation) full.gz = [];
  if (caps.has_tyre_pressures) full.tyre_p = [[], [], [], []];
  if (caps.has_brake_temps) full.brake_t = [[], [], [], []];
  if (caps.has_suspension) full.susp = [[], [], [], []];
  if (caps.extra_channels && caps.extra_channels.length > 0) {
    full.extra_channels = {};
    for (const ec of caps.extra_channels) {
      full.extra_channels[ec.key] = [];
    }
  }
  return full;
}

export function computeMedianDt(dts: number[]): number {
  if (dts.length === 0) return 1 / 60;
  const sorted = [...dts].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Minimum circuit distance coverage (%) for an ACC lap to be retained in recorded CSVs
 * and parsed multi-lap sessions. Empirical analysis of completed ACC sessions shows
 * post-race cooldown stubs consistently fall between 3.5% and 10.9%, while genuine
 * early-lap incidents/retirements begin at 17%+.
 */
export const ACC_MIN_LAP_COVERAGE_PCT = 12;

/**
 * Compute unique forward distance covered along a circuit lap by merging consecutive
 * forward distance intervals [d0, d1] and rejecting backward S/F wraps or large
 * teleport jumps (e.g., stale normalizedCarPosition=0.999 frames at S/F crossing or
 * post-race teleports back to pit lane).
 */
export function computeCoveredDistanceM(distances: number[], trackLengthM: number): number {
  if (distances.length < 2) return 0;
  const maxStepM = trackLengthM > 0 ? Math.max(250, trackLengthM * 0.15) : 500;
  const clampMax = trackLengthM > 0 ? trackLengthM : Number.POSITIVE_INFINITY;
  const intervals: Array<[number, number]> = [];

  for (let i = 1; i < distances.length; i++) {
    const raw0 = distances[i - 1];
    const raw1 = distances[i];
    if (!Number.isFinite(raw0) || !Number.isFinite(raw1)) continue;
    const step = raw1 - raw0;
    if (step <= 0 || step > maxStepM) continue;
    const d0 = Math.max(0, Math.min(clampMax, raw0));
    const d1 = Math.max(0, Math.min(clampMax, raw1));
    if (d1 > d0) intervals.push([d0, d1]);
  }

  if (intervals.length === 0) return 0;
  intervals.sort((a, b) => a[0] - b[0]);

  let total = 0;
  let curStart = intervals[0][0];
  let curEnd = intervals[0][1];
  for (let i = 1; i < intervals.length; i++) {
    const [s, e] = intervals[i];
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      total += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  total += curEnd - curStart;
  return total;
}

export function computeLapCoveragePct(distances: number[], trackLengthM: number): number {
  if (trackLengthM <= 0) return 100;
  const coveredM = computeCoveredDistanceM(distances, trackLengthM);
  return round1(Math.min(100, Math.max(0, (coveredM / trackLengthM) * 100)));
}

/**
 * Guard against physically impossible lap times being treated as complete valid laps
 * (e.g., a 12-second post-race partial lap whose distance telemetry was corrupted).
 * Even Monza F1 averages ~265 km/h and Monza ACC GT3 averages ~198 km/h.
 */
export function isPhysicallyPlausibleLapTime(
  lapTimeS: number,
  trackLengthM: number,
  sim?: string
): boolean {
  if (!Number.isFinite(lapTimeS) || lapTimeS <= 10) return false;
  if (!Number.isFinite(trackLengthM) || trackLengthM <= 500) return true;
  const maxAvgKph = (sim || "").toLowerCase() === "acc" ? 280 : 350;
  const impliedAvgKph = ((trackLengthM * 0.95) / lapTimeS) * 3.6;
  return impliedAvgKph <= maxAvgKph;
}

/**
 * Identify brief mid-braking ECU/auto-blip throttle spikes across downshift gear transitions
 * so they aren't miscounted as two-foot pedal overlap.
 *
 * Preserves real brake-initiation overlaps (where throttle was already >= 5% on the prior
 * sample) and real heavy corner-exit ramps.
 */
export function computeDownshiftBlipMask(full: FullLapTrace60Hz): {
  mask: Uint8Array;
  blipCount: number;
} {
  const n = full.d.length;
  const mask = new Uint8Array(n);
  let blipCount = 0;

  let i = 0;
  while (i < n) {
    if (full.thr[i] >= 5 && full.brk[i] >= 5) {
      const i0 = i;
      while (i < n && full.thr[i] >= 5 && full.brk[i] >= 5) {
        i++;
      }
      const i1 = i - 1;

      const startsMidBrakeOffThrottle = i0 > 0 && full.thr[i0 - 1] < 5 && full.brk[i0 - 1] >= 5;
      const durationS = full.t[i1] - full.t[i0];
      if (!startsMidBrakeOffThrottle || durationS > 0.28) {
        continue;
      }

      let gBefore = 0;
      for (let j = i0 - 1; j >= 0 && full.t[i0] - full.t[j] <= 0.16; j--) {
        if (full.g[j] > 0) {
          gBefore = full.g[j];
          break;
        }
      }

      let gAfter = 0;
      for (let j = i1; j < n && full.t[j] - full.t[i1] <= 0.16; j++) {
        if (full.g[j] > 0) {
          gAfter = full.g[j];
          break;
        }
      }

      if (!(gBefore > gAfter && gAfter > 0)) {
        continue;
      }

      let hasNeutral = false;
      for (let k = i0; k <= i1; k++) {
        if (full.g[k] === 0) {
          hasNeutral = true;
          break;
        }
      }

      const endsWithoutHeavyRamp = i1 + 1 >= n || full.thr[i1 + 1] < 25;
      if (hasNeutral || endsWithoutHeavyRamp) {
        for (let k = i0; k <= i1; k++) {
          mask[k] = 1;
        }
        blipCount++;
      }
    } else {
      i++;
    }
  }

  return { mask, blipCount };
}

export function computeLapInputMetricsFrom60Hz(full: FullLapTrace60Hz): LapInputMetrics {
  const n = full.d.length;
  const { mask: blipMask, blipCount } = computeDownshiftBlipMask(full);
  let overlapMs = 0;
  let overlapM = 0;
  let overlapEvents = 0;
  let currentOverlapMs = 0;
  let peakOverlapPct = 0;

  let brakeDragMs = 0;
  let brakeDragMaxPct = 0;

  let coastMs = 0;
  let coastM = 0;

  let totalDist = 0;
  let aeroOpenDist = 0;
  let overtakeUsedMs = 0;

  for (let i = 1; i < n; i++) {
    const dt = Math.max(0, Math.min(0.2, full.t[i] - full.t[i - 1]));
    const dtMs = dt * 1000;
    const dd = Math.max(0, Math.min(50, full.d[i] - full.d[i - 1]));
    const thr = full.thr[i];
    const brk = full.brk[i];
    const spd = full.spd[i];

    totalDist += dd;
    if (full.aero[i] > 0) aeroOpenDist += dd;
    if (full.ot[i] > 0) overtakeUsedMs += dtMs;

    if (thr >= 5 && brk >= 5 && blipMask[i] === 0) {
      overlapMs += dtMs;
      overlapM += dd;
      currentOverlapMs += dtMs;
      const ov = Math.min(thr, brk);
      if (ov > peakOverlapPct) peakOverlapPct = ov;
    } else if (currentOverlapMs > 0) {
      if (currentOverlapMs >= 50) overlapEvents++;
      currentOverlapMs = 0;
    }

    if (thr >= 80 && brk >= 0.5 && brk < 5) {
      brakeDragMs += dtMs;
      if (brk > brakeDragMaxPct) brakeDragMaxPct = brk;
    }

    if (thr < 5 && brk < 5 && spd > 30) {
      coastMs += dtMs;
      coastM += dd;
    }
  }
  if (currentOverlapMs >= 50) overlapEvents++;

  return {
    pedal_overlap_ms: Math.round(overlapMs),
    pedal_overlap_m: round1(overlapM),
    pedal_overlap_events: overlapEvents,
    peak_overlap_pct: round1(peakOverlapPct),
    brake_drag_ms: Math.round(brakeDragMs),
    brake_drag_max_pct: round1(brakeDragMaxPct),
    coast_ms: Math.round(coastMs),
    coast_m: round1(coastM),
    aero_open_pct: totalDist > 0 ? round1((aeroOpenDist / totalDist) * 100) : 0,
    overtake_used_ms: Math.round(overtakeUsedMs),
    ...(blipCount > 0 ? { downshift_blips: blipCount } : {}),
  };
}

export function computeInputMetricsFromTracePoints(points: TracePoint[]): LapInputMetrics {
  const n = points.length;
  let overlapMs = 0;
  let overlapM = 0;
  let overlapEvents = 0;
  let currentOverlapMs = 0;
  let peakOverlapPct = 0;
  let coastMs = 0;
  let coastM = 0;
  let totalDist = 0;
  let aeroOpenDist = 0;
  let overtakeUsedMs = 0;

  for (let i = 1; i < n; i++) {
    const dt = Math.max(0, Math.min(0.5, points[i].t - points[i - 1].t));
    const dtMs = dt * 1000;
    const dd = Math.max(0, Math.min(80, points[i].d - points[i - 1].d));
    const thr = points[i].thr;
    const brk = points[i].brk;
    const spd = points[i].spd;

    totalDist += dd;
    if (points[i].aero > 0) aeroOpenDist += dd;
    if (points[i].ot > 0) overtakeUsedMs += dtMs;

    if (thr >= 5 && brk >= 5) {
      overlapMs += dtMs;
      overlapM += dd;
      currentOverlapMs += dtMs;
      const ov = Math.min(thr, brk);
      if (ov > peakOverlapPct) peakOverlapPct = ov;
    } else if (currentOverlapMs > 0) {
      if (currentOverlapMs >= 50) overlapEvents++;
      currentOverlapMs = 0;
    }

    if (thr < 5 && brk < 5 && spd > 30) {
      coastMs += dtMs;
      coastM += dd;
    }
  }
  if (currentOverlapMs >= 50) overlapEvents++;

  return {
    pedal_overlap_ms: Math.round(overlapMs),
    pedal_overlap_m: round1(overlapM),
    pedal_overlap_events: overlapEvents,
    peak_overlap_pct: round1(peakOverlapPct),
    brake_drag_ms: 0,
    brake_drag_max_pct: 0,
    coast_ms: Math.round(coastMs),
    coast_m: round1(coastM),
    aero_open_pct: totalDist > 0 ? round1((aeroOpenDist / totalDist) * 100) : 0,
    overtake_used_ms: Math.round(overtakeUsedMs),
  };
}

export function computeLapDisciplineMetrics(
  full: FullLapTrace60Hz,
  caps: SessionCapabilities,
  discipline: RacingDiscipline,
  trackLengthM: number
): LapDisciplineMetrics {
  const n = full.d.length;
  const dm: LapDisciplineMetrics = {};
  if (n < 2) return dm;

  let totalTimeMs = 0;
  let brakeTimeMs = 0;
  let thrTimeMs = 0;
  let absActiveMs = 0;
  let tcActiveMs = 0;
  let hbMs = 0;
  let hbCurMs = 0;
  let hbEvents = 0;
  let cltCurMs = 0;
  let cltEvents = 0;
  let jumpCount = 0;
  let airtimeMs = 0;
  let curAirMs = 0;
  let spdSum = 0;

  let elevGain = 0;
  let elevLoss = 0;
  let lastElev = full.z && full.z.length > 0 ? full.z[0] : 0;

  let yawAbsSum = 0;
  let yawAbsCount = 0;
  let maxSlipAngle = 0;

  const psiSums = [0, 0, 0, 0];
  const psiCounts = [0, 0, 0, 0];

  let brakeTempSum = 0;
  let brakeTempCount = 0;
  let maxBrakeTemp = 0;

  for (let i = 0; i < n; i++) {
    spdSum += full.spd[i];
    const dt = i > 0 ? Math.max(0, Math.min(0.25, full.t[i] - full.t[i - 1])) : 0;
    const dtMs = dt * 1000;
    totalTimeMs += dtMs;

    if (full.brk[i] >= 5) brakeTimeMs += dtMs;
    if (full.thr[i] >= 5) thrTimeMs += dtMs;

    if (caps.has_abs_tc_channels && full.abs && full.tc) {
      if (full.abs[i] > 0.01) absActiveMs += dtMs;
      if (full.tc[i] > 0.01) tcActiveMs += dtMs;
    }

    if (caps.has_handbrake && full.hb) {
      if (full.hb[i] >= 10) {
        hbMs += dtMs;
        hbCurMs += dtMs;
      } else if (hbCurMs > 0) {
        if (hbCurMs >= 80) hbEvents++;
        hbCurMs = 0;
      }
    }

    if (caps.has_clutch && full.clt) {
      if (full.clt[i] >= 25) {
        cltCurMs += dtMs;
      } else if (cltCurMs > 0) {
        if (cltCurMs >= 50) cltEvents++;
        cltCurMs = 0;
      }
    }

    if (caps.has_elevation && full.z && full.z.length === n) {
      const z = full.z[i];
      if (i > 0) {
        const dz = z - lastElev;
        if (Math.abs(dz) >= 0.15) {
          if (dz > 0) elevGain += dz;
          else elevLoss += -dz;
          lastElev = z;
        }
      }
    }

    if (caps.has_yaw && full.yaw && full.yaw.length === n) {
      const ay = Math.abs(full.yaw[i]);
      if (full.spd[i] > 15 && Number.isFinite(ay) && ay < 120) {
        yawAbsSum += ay;
        yawAbsCount++;
        if (ay > maxSlipAngle) maxSlipAngle = ay;
      }
    }

    if (discipline === "rally" && full.gz && full.gz.length === n) {
      if (full.gz[i] < -0.55 && full.spd[i] > 35) {
        curAirMs += dtMs;
      } else if (curAirMs > 0) {
        if (curAirMs >= 120) {
          jumpCount++;
          airtimeMs += curAirMs;
        }
        curAirMs = 0;
      }
    }

    if (caps.has_tyre_pressures && full.tyre_p) {
      for (let w = 0; w < 4; w++) {
        const p = full.tyre_p[w][i] ?? 0;
        if (p > 5 && p < 60) {
          psiSums[w] += p;
          psiCounts[w]++;
        }
      }
    }

    if (caps.has_brake_temps && full.brake_t) {
      for (let w = 0; w < 4; w++) {
        const bt = full.brake_t[w][i] ?? 0;
        if (bt > 0 && bt < 2000) {
          brakeTempSum += bt;
          brakeTempCount++;
          if (bt > maxBrakeTemp) maxBrakeTemp = bt;
        }
      }
    }
  }

  if (hbCurMs >= 80) hbEvents++;
  if (cltCurMs >= 50) cltEvents++;
  if (curAirMs >= 120) {
    jumpCount++;
    airtimeMs += curAirMs;
  }

  if (caps.has_abs_tc_channels && full.abs) {
    dm.abs_active_ms = Math.round(absActiveMs);
    dm.abs_active_pct = brakeTimeMs > 0 ? round1((absActiveMs / brakeTimeMs) * 100) : 0;
  }
  if (caps.has_abs_tc_channels && full.tc) {
    dm.tc_active_ms = Math.round(tcActiveMs);
    dm.tc_active_pct = thrTimeMs > 0 ? round1((tcActiveMs / thrTimeMs) * 100) : 0;
  }
  if (caps.has_tyre_pressures && psiCounts.some((c) => c > 0)) {
    dm.avg_tyre_psi = [
      psiCounts[0] > 0 ? round1(psiSums[0] / psiCounts[0]) : 0,
      psiCounts[1] > 0 ? round1(psiSums[1] / psiCounts[1]) : 0,
      psiCounts[2] > 0 ? round1(psiSums[2] / psiCounts[2]) : 0,
      psiCounts[3] > 0 ? round1(psiSums[3] / psiCounts[3]) : 0,
    ];
  }
  if (caps.has_brake_temps && brakeTempCount > 0) {
    dm.avg_brake_temp_c = round1(brakeTempSum / brakeTempCount);
    dm.max_brake_temp_c = round1(maxBrakeTemp);
  }
  if (caps.has_handbrake && full.hb) {
    dm.handbrake_ms = Math.round(hbMs);
    dm.handbrake_events = hbEvents;
  }
  if (caps.has_clutch && full.clt && cltEvents > 0) {
    dm.clutch_events = cltEvents;
  }
  if (caps.has_elevation && full.z && (elevGain > 0 || elevLoss > 0)) {
    dm.elevation_gain_m = round1(elevGain);
    dm.elevation_loss_m = round1(elevLoss);
  }
  if (caps.has_yaw && yawAbsCount > 0) {
    dm.avg_slip_angle_deg = round1(yawAbsSum / yawAbsCount);
    dm.max_slip_angle_deg = round1(maxSlipAngle);
  }
  if (discipline === "rally" && jumpCount > 0) {
    dm.jump_count = jumpCount;
    dm.airtime_ms = Math.round(airtimeMs);
  }
  if (full.susp && caps.has_suspension) {
    let hits = 0;
    let inHit = false;
    const minSusp = [Infinity, Infinity, Infinity, Infinity];
    for (let i = 0; i < n; i++) {
      for (let w = 0; w < 4; w++) {
        const s = full.susp[w][i] ?? 0;
        if (s > 0 && s < minSusp[w]) minSusp[w] = s;
      }
    }
    const maxObserved = Math.max(
      ...full.susp.map((arr) => arr.reduce((m, v) => (v > m ? v : m), 0))
    );
    if (maxObserved > 5) {
      const thresh = maxObserved * 0.96;
      for (let i = 0; i < n; i++) {
        const hit =
          (full.susp[0][i] ?? 0) >= thresh ||
          (full.susp[1][i] ?? 0) >= thresh ||
          (full.susp[2][i] ?? 0) >= thresh ||
          (full.susp[3][i] ?? 0) >= thresh;
        if (hit && !inHit && full.spd[i] > 40) {
          hits++;
          inHit = true;
        } else if (!hit) {
          inHit = false;
        }
      }
      if (hits > 0 && totalTimeMs > 5000) dm.bumpstop_hits = hits;
    }
  }

  dm.avg_speed_kph = round1(spdSum / n);
  const distSpan = Math.max(0, full.d[n - 1] - full.d[0]);
  if (discipline === "rally" || trackLengthM > 8000) {
    dm.stage_distance_m = Math.round(distSpan || trackLengthM);
  }

  return dm;
}

/**
 * Adaptive 3:1 corner-focused downsampling per lap/stage keeping ~650 points
 * for circuits (up to ~1000 points for long point-to-point rally stages).
 */
export function downsampleLapTrace(points: TracePoint[], maxPoints = 650): TracePoint[] {
  const n = points.length;
  if (n <= maxPoints) return points;

  const hiIdx: number[] = [];
  const steadyIdx: number[] = [];
  for (let i = 0; i < n; i++) {
    if (i === 0 || i === n - 1 || points[i].hi === 1) {
      hiIdx.push(i);
    } else {
      steadyIdx.push(i);
    }
  }

  const nHi = hiIdx.length;
  const nSteady = steadyIdx.length;
  const weightHi = 3.0;
  const denom = weightHi * nHi + nSteady;

  const pickEvenly = (arr: number[], count: number): number[] => {
    if (count <= 0 || arr.length === 0) return [];
    if (count >= arr.length) return arr;
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      const pos = Math.floor((i * (arr.length - 1)) / Math.max(1, count - 1));
      out.push(arr[pos]);
    }
    return out;
  };

  let picked: number[];
  if (denom <= 0) {
    picked = pickEvenly(
      Array.from({ length: n }, (_, i) => i),
      maxPoints
    );
  } else {
    const rawHi = Math.round(maxPoints * ((weightHi * nHi) / denom));
    const minSteady = nSteady > 0 ? Math.min(nSteady, Math.max(1, Math.floor(maxPoints * 0.15))) : 0;
    let keepHi = Math.min(nHi, Math.max(1, Math.min(rawHi, maxPoints - minSteady)));
    const keepSteady = Math.min(nSteady, Math.max(0, maxPoints - keepHi));
    if (keepHi + keepSteady < maxPoints && keepHi < nHi) {
      keepHi = Math.min(nHi, maxPoints - keepSteady);
    }
    picked = [...pickEvenly(hiIdx, keepHi), ...pickEvenly(steadyIdx, keepSteady)].sort((a, b) => a - b);
  }

  return picked.map((idx) => points[idx]);
}

function matchCornerRefName(
  distM: number,
  trackLengthM: number,
  ref: ReturnType<typeof getAnyTrackReference>,
  fallbackIndex: number
): string {
  let cornerName = `Corner ${fallbackIndex}`;
  if (ref) {
    const pct = distM / trackLengthM;
    let bestRef = null;
    let bestDiff = 0.085;
    for (const c of ref.corners) {
      const diff = Math.abs(c.approx_dist_pct - pct);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestRef = c;
      }
    }
    if (bestRef) {
      cornerName = bestRef.name ? `${bestRef.turn} (${bestRef.name})` : bestRef.turn;
    }
  }
  return cornerName;
}

function smoothSpeedByDistance(dists: number[], speeds: number[], halfWindowM = 12.5): number[] {
  const n = speeds.length;
  const smooth = new Array<number>(n);
  let left = 0;
  let right = 0;
  let sum = 0;

  for (let i = 0; i < n; i++) {
    const center = dists[i];
    while (right < n && dists[right] - center <= halfWindowM) {
      sum += speeds[right];
      right++;
    }
    while (left < i && center - dists[left] > halfWindowM) {
      sum -= speeds[left];
      left++;
    }
    const count = Math.max(1, right - left);
    smooth[i] = sum / count;
  }

  return smooth;
}

function computePercentile(vals: number[], p: number): number {
  if (vals.length === 0) return 0;
  const sorted = [...vals].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

interface CornerThresholds {
  minApexSpacingM: number;
  speedDrop: number;
  minLatG: number;
  minStr: number;
  lookbackM: number;
  lookaheadM: number;
  localHalfM: number;
  allowStrongSteerFallback: boolean;
}

function getCornerThresholds(discipline: RacingDiscipline): CornerThresholds {
  if (discipline === "formula") {
    return {
      minApexSpacingM: 140,
      speedDrop: 22,
      minLatG: 1.8,
      minStr: 0.08,
      lookbackM: 220,
      lookaheadM: 160,
      localHalfM: 15,
      allowStrongSteerFallback: false,
    };
  }
  if (discipline === "rally") {
    return {
      minApexSpacingM: 55,
      speedDrop: 14,
      minLatG: 0.65,
      minStr: 0.12,
      lookbackM: 110,
      lookaheadM: 90,
      localHalfM: 10,
      allowStrongSteerFallback: true,
    };
  }
  if (discipline === "gt" || discipline === "prototype" || discipline === "touring") {
    return {
      minApexSpacingM: 100,
      speedDrop: 18,
      minLatG: 1.25,
      minStr: 0.08,
      lookbackM: 200,
      lookaheadM: 150,
      localHalfM: 15,
      allowStrongSteerFallback: false,
    };
  }
  return {
    minApexSpacingM: 80,
    speedDrop: 14,
    minLatG: 0.9,
    minStr: 0.08,
    lookbackM: 160,
    lookaheadM: 120,
    localHalfM: 12,
    allowStrongSteerFallback: true,
  };
}

function runCornerDetectionPass(
  full: FullLapTrace60Hz,
  trackLengthM: number,
  trackCity: string,
  discipline: RacingDiscipline,
  caps: SessionCapabilities | undefined,
  cfg: CornerThresholds
): CornerMetric[] {
  const n = full.d.length;
  const { mask: blipMask } = computeDownshiftBlipMask(full);
  const smooth = smoothSpeedByDistance(full.d, full.spd, discipline === "rally" ? 8 : 12.5);
  const corners: CornerMetric[] = [];
  const ref = discipline === "rally" ? null : getAnyTrackReference(trackCity);
  let lastApexDist = -999;
  let leftRef = 0;
  let rightRef = 0;

  for (let i = 3; i < n - 3; i++) {
    const dist = full.d[i];
    while (leftRef < i - 2 && dist - full.d[leftRef + 1] >= cfg.localHalfM) leftRef++;
    while (rightRef < n - 1 && (rightRef < i + 2 || full.d[rightRef] - dist < cfg.localHalfM)) rightRef++;
    const safeLeft = Math.min(i - 2, Math.max(0, leftRef));
    const safeRight = Math.max(i + 2, Math.min(n - 1, rightRef));

    const v = smooth[i];
    if (
      v <= smooth[i - 1] &&
      v <= smooth[i + 1] &&
      v < smooth[safeLeft] &&
      v < smooth[safeRight]
    ) {
      if (dist - lastApexDist < cfg.minApexSpacingM) continue;

      let entrySpeed = v;
      let brakeStart: number | null = null;
      let brakeStartIdx: number | null = null;
      let maxBrake = 0;
      let minGear = full.g[i];
      let startDist = Math.max(0, dist - Math.min(150, cfg.lookbackM));
      let backIdx = i;

      for (let j = i; j >= 0 && dist - full.d[j] <= cfg.lookbackM; j--) {
        backIdx = j;
        if (full.spd[j] > entrySpeed) entrySpeed = full.spd[j];
        if (full.brk[j] > maxBrake) maxBrake = full.brk[j];
        if (full.brk[j] >= 8) {
          brakeStart = full.d[j];
          brakeStartIdx = j;
          startDist = full.d[j];
        }
        if (full.g[j] > 0 && (minGear <= 0 || full.g[j] < minGear)) minGear = full.g[j];
      }

      const speedDrop = entrySpeed - v;
      const isCorner =
        speedDrop >= cfg.speedDrop ||
        (Math.abs(full.gy[i]) >= cfg.minLatG && Math.abs(full.str[i]) >= cfg.minStr) ||
        (cfg.allowStrongSteerFallback && Math.abs(full.str[i]) >= 0.25 && speedDrop >= 10);
      if (!isCorner) continue;

      let exitSpeed = v;
      let throttleOn: number | null = null;
      let exitDist = Math.min(trackLengthM, dist + Math.min(140, cfg.lookaheadM));
      let fwdIdx = i;
      for (let j = i; j < n && full.d[j] - dist <= cfg.lookaheadM; j++) {
        fwdIdx = j;
        if (full.spd[j] > exitSpeed) exitSpeed = full.spd[j];
        if (throttleOn === null && full.thr[j] >= 80) {
          throttleOn = full.d[j];
        }
        exitDist = full.d[j];
      }

      let entryOverlapMs = 0;
      let exitOverlapMs = 0;
      let peakOverlapPct = 0;
      let coastMs = 0;
      let coastM = 0;
      let steeringAtHeavyBrake = 0;
      let trailFirstM: number | null = null;
      let trailEndM: number | null = null;
      let kerbUsed = false;
      let offTrack = false;
      let absTriggered = false;
      let tcTriggered = false;
      let handbrakeUsed = false;
      let maxSlipAngle = 0;
      const lockupSet = new Set<"FL" | "FR">();
      const spinSet = new Set<"RL" | "RR">();

      const trailSearchStart = brakeStartIdx ?? backIdx;
      for (let j = backIdx; j <= fwdIdx; j++) {
        const dt = j > 0 ? Math.max(0, Math.min(0.2, full.t[j] - full.t[j - 1])) : 0;
        const dtMs = dt * 1000;
        const dd = j > 0 ? Math.max(0, Math.min(50, full.d[j] - full.d[j - 1])) : 0;
        const thr = full.thr[j];
        const brk = full.brk[j];
        const strAbs = Math.abs(full.str[j]);

        if (thr >= 5 && brk >= 5 && blipMask[j] === 0) {
          if (j <= i) entryOverlapMs += dtMs;
          else exitOverlapMs += dtMs;
          const ov = Math.min(thr, brk);
          if (ov > peakOverlapPct) peakOverlapPct = ov;
        }

        if (thr < 5 && brk < 5 && full.spd[j] > 30) {
          coastMs += dtMs;
          coastM += dd;
        }

        if (brk >= 80 && strAbs > steeringAtHeavyBrake) {
          steeringAtHeavyBrake = strAbs;
        }

        if (
          brakeStart !== null &&
          j >= trailSearchStart &&
          full.d[j] <= dist + 60 &&
          brk >= 2 &&
          strAbs >= 0.06
        ) {
          if (trailFirstM === null) trailFirstM = full.d[j];
          trailEndM = full.d[j];
        }

        const absVal = full.abs?.[j] ?? 0;
        const tcVal = full.tc?.[j] ?? 0;
        const hbVal = full.hb?.[j] ?? 0;
        if (absVal > 0.01) absTriggered = true;
        if (tcVal > 0.01) tcTriggered = true;
        if (hbVal >= 10) handbrakeUsed = true;

        if (full.yaw && full.yaw.length > j) {
          const ay = Math.abs(full.yaw[j]);
          if (ay > maxSlipAngle && ay < 120) maxSlipAngle = ay;
        }

        if (brk >= 40) {
          // Suppress false lockup alerts when factory ABS is managing wheel slip unless severe lock
          const lockThresh = absVal > 0.01 ? -0.30 : -0.18;
          if (full.slip[0][j] < lockThresh) lockupSet.add("FL");
          if (full.slip[1][j] < lockThresh) lockupSet.add("FR");
        }
        if (thr >= 50 && !(discipline === "rally" && hbVal >= 15)) {
          if (full.slip[2][j] > 0.18) spinSet.add("RL");
          if (full.slip[3][j] > 0.18) spinSet.add("RR");
        }

        const ter0 = full.terrain[0][j];
        const ter1 = full.terrain[1][j];
        const ter2 = full.terrain[2][j];
        const ter3 = full.terrain[3][j];
        if (ter0 === 1 || ter1 === 1 || ter2 === 1 || ter3 === 1) {
          kerbUsed = true;
        }
        const offCount = (ter0 >= 2 ? 1 : 0) + (ter1 >= 2 ? 1 : 0) + (ter2 >= 2 ? 1 : 0) + (ter3 >= 2 ? 1 : 0);
        if (offCount >= 2) {
          offTrack = true;
        }
      }

      lastApexDist = dist;
      const trailDist =
        trailFirstM !== null && trailEndM !== null && trailEndM >= trailFirstM
          ? Math.round(trailEndM - trailFirstM)
          : null;

      const elevDelta =
        caps?.has_elevation && full.z && full.z.length > fwdIdx
          ? round1(full.z[fwdIdx] - full.z[backIdx])
          : undefined;

      corners.push({
        corner_index: corners.length + 1,
        name: matchCornerRefName(dist, trackLengthM, ref, corners.length + 1),
        start_dist_m: Math.round(startDist),
        apex_dist_m: Math.round(dist),
        exit_dist_m: Math.round(exitDist),
        entry_speed_kph: round1(entrySpeed),
        min_speed_kph: round1(v),
        exit_speed_kph: round1(exitSpeed),
        brake_start_m: brakeStart !== null ? Math.round(brakeStart) : null,
        max_brake_pct: Math.round(maxBrake),
        min_gear: minGear,
        throttle_on_m: throttleOn !== null ? Math.round(throttleOn) : null,
        trail_brake_end_m: trailEndM !== null ? Math.round(trailEndM) : null,
        trail_brake_dist_m: trailDist,
        entry_overlap_ms: Math.round(entryOverlapMs),
        exit_overlap_ms: Math.round(exitOverlapMs),
        peak_overlap_pct: round1(peakOverlapPct),
        coast_ms: Math.round(coastMs),
        coast_m: round1(coastM),
        steering_at_heavy_brake: round3(steeringAtHeavyBrake),
        lockup_wheels: [...lockupSet],
        wheelspin_wheels: [...spinSet],
        kerb_used: kerbUsed,
        off_track: offTrack,
        ...(caps?.has_abs_tc_channels ? { abs_triggered: absTriggered, tc_triggered: tcTriggered } : {}),
        ...(caps?.has_handbrake ? { handbrake_used: handbrakeUsed } : {}),
        ...(caps?.has_yaw && maxSlipAngle > 0 ? { max_slip_angle_deg: round1(maxSlipAngle) } : {}),
        ...(elevDelta !== undefined ? { elevation_delta_m: elevDelta } : {}),
      });
    }
  }

  return corners;
}

/**
 * Detect corners deterministically from un-downsampled arrays with discipline-calibrated
 * thresholds and self-calibrating fallback for unknown cars/sims.
 */
export function detectLapCorners60Hz(
  full: FullLapTrace60Hz,
  trackLengthM: number,
  trackCity: string,
  options?: { discipline?: RacingDiscipline; capabilities?: SessionCapabilities }
): CornerMetric[] {
  const n = full.d.length;
  if (n < 25 || trackLengthM <= 0) return [];

  const discipline = options?.discipline ?? "formula";
  const caps = options?.capabilities;
  let cfg = getCornerThresholds(discipline);

  if (discipline === "road" || discipline === "other") {
    const absG = full.gy.map((v) => Math.abs(v)).filter((v) => Number.isFinite(v));
    const p95 = computePercentile(absG, 0.95);
    if (p95 > 0.2) {
      cfg = {
        ...cfg,
        minLatG: Math.max(0.45, Math.min(1.5, p95 * 0.55)),
        speedDrop: 12,
        minApexSpacingM: 75,
      };
    }
  }

  let corners = runCornerDetectionPass(full, trackLengthM, trackCity, discipline, caps, cfg);

  // Self-calibrating retry if a substantial lap produced 0 corners under default thresholds
  if (corners.length === 0 && discipline !== "formula" && trackLengthM > 800) {
    const absG = full.gy.map((v) => Math.abs(v)).filter((v) => Number.isFinite(v));
    const p95 = computePercentile(absG, 0.95);
    const fallbackCfg: CornerThresholds = {
      ...cfg,
      minApexSpacingM: 75,
      speedDrop: 12,
      minLatG: Math.max(0.45, Math.min(1.5, p95 * 0.55)),
      allowStrongSteerFallback: true,
    };
    corners = runCornerDetectionPass(full, trackLengthM, trackCity, discipline, caps, fallbackCfg);
  }

  return corners;
}

/**
 * Reconstruct a 2D (x, y) track layout from speed + lateral G or yaw rate when GPS
 * coordinates aren't logged (e.g., native ACC MoTeC .ld files).
 */
export function reconstructTrackMapXY(
  speedsKph: number[],
  latG: number[],
  yawRateRadS: number[] | null,
  timesS: number[],
  isClosedLoop: boolean
): { x: number[]; y: number[] } {
  const n = speedsKph.length;
  const x = new Array<number>(n).fill(0);
  const y = new Array<number>(n).fill(0);
  if (n < 2) return { x, y };

  let heading = 0;
  for (let i = 1; i < n; i++) {
    const dt = Math.max(0, Math.min(0.25, timesS[i] - timesS[i - 1]));
    const vMs = Math.max(0, speedsKph[i] / 3.6);
    let omega = 0;
    if (yawRateRadS && Number.isFinite(yawRateRadS[i])) {
      omega = yawRateRadS[i];
    } else if (vMs > 5) {
      omega = (latG[i] * 9.80665) / vMs;
    }
    heading += omega * dt;
    x[i] = x[i - 1] + Math.cos(heading) * vMs * dt;
    y[i] = y[i - 1] + Math.sin(heading) * vMs * dt;
  }

  // Linearly distribute closure drift on closed circuits so start/finish joins cleanly
  if (isClosedLoop && n > 10) {
    const errX = x[n - 1] - x[0];
    const errY = y[n - 1] - y[0];
    if (Math.abs(errX) + Math.abs(errY) < 800) {
      for (let i = 1; i < n; i++) {
        const frac = i / (n - 1);
        x[i] -= errX * frac;
        y[i] -= errY * frac;
      }
    }
  }

  return {
    x: x.map((v) => round1(v)),
    y: y.map((v) => round1(v)),
  };
}

export function inferDisciplineFromTelemetry(args: {
  carId: string;
  sim: string;
  caps: SessionCapabilities;
  maxSpeedKph: number;
  p95LatG: number;
  sessionFormat?: "circuit" | "stage";
}): RacingDiscipline {
  const { carId, sim, caps, maxSpeedKph, p95LatG, sessionFormat } = args;
  const s = sim.toLowerCase();
  const c = carId.toLowerCase();

  if (s === "ea_f1" || /\b(f1|f2|f3|formula|indy|sf23|super\s*formula)\b/.test(c)) return "formula";
  if (s === "ea_wrc" || s === "rbr" || sessionFormat === "stage" || caps.has_handbrake || /\b(wrc|rally|r5|group\s*b|evo\s*x|impreza)\b/.test(c)) {
    return "rally";
  }
  if (/\b(lmp|hypercar|lmh|lmdh|gtp|dpi|prototype|oreca|cadillac\s*v-series|porsche\s*963)\b/.test(c)) {
    return "prototype";
  }
  if (s === "acc" || /\b(gt3|gt4|gt2|gte|cup|super\s*trofeo|challenge|corvette\s*z06)\b/.test(c)) {
    return "gt";
  }
  if (/\b(tcr|btcc|wtcc|tcx|touring|nascar|supercars)\b/.test(c)) return "touring";
  if (p95LatG >= 2.8 && maxSpeedKph >= 290) return "formula";
  if (p95LatG >= 1.5 && maxSpeedKph >= 220) return "gt";
  if (maxSpeedKph > 0) return "road";
  return "other";
}

const SKIP_EXTRA_RE = /^(validBin|carId|trackId|trackLength|lapIndex|lapNum|lapFlag|binIndex|lap_number|lap_distance|lap_time|lap_time_invalid|last_lap_time|sessionType|isSprintWeekend|totalLaps|numPitStops|pitLaneTimerActive|pitStatus|pitStopTimer|cornerCuttingWarnings|fia_flag|brake_bias|world_position_|world_forward_|world_right_|velocity_|gforce_|throttle|brake|clutch|steering|handbrake|gear|rpm|fuel|tyre_press_|tyre_temp|tyre_wear_|tyre_compound_|tyres_age|brake_temp_|susp_pos_|wheel_slip_|slipRatio_|slipAngle_|terrain_|ers_|activeAero_|drs|overtake|abs$|traction_ctrl$|pit_status|pit_limiter|race_position|flags_status|resultStatus|safetyCar|weather|track_temp|air_temp|startGridPosition|gameMode|ruleSet|sessionLength|eqCarPerf|timeOfDay|pitIdealLap|pitLatestLap|pitRejoinPos|pitStopTime|pitLaneTime|warnings|corner_cut_warnings|penalties|penalty_type|ai$|ignition_on|starter_on|engine_on|missing_pits|networkGame|mandatory_pit|pit_win_|rain_status|track_grip_status|tyre_set|penaltiesEnabled|aid_|auto_shifter|tc_lvl|tccut_lvl|abs_lvl|engine_map|racingLineAssist|steeringAssist|brakeAssist|gearAssist|pitAssist|pitReleaseAssist|ersAssist|drsAssist|absAssist|tractionCtrlAssist|.*_setup|.*_damage|tyre_angular_vel_|wheelSlip_|kerb_vibr|slip_vibr|g_vibr|abs_vibr|force_feedback|brake_press_|brake_pad_thick_|brake_disc_thick_|front_brake_type|rear_brake_type|front_brake_bias|diff_onThrottle|diff_offThrottle|angular_vel_|yaw$|pitch$|roll$)/i;

export interface DynamicChannelDiscovery {
  candidates: Map<string, { label: string; min: number; max: number; sum: number; count: number; unique: Set<string>; values: number[] }>;
}

export function createDynamicChannelDiscovery(): DynamicChannelDiscovery {
  return { candidates: new Map() };
}

export function shouldConsiderExtraChannel(colName: string): boolean {
  const c = colName.trim();
  if (!c || c.length > 48) return false;
  if (SKIP_EXTRA_RE.test(c)) return false;
  return true;
}

export function recordExtraChannelSample(
  disc: DynamicChannelDiscovery,
  colName: string,
  val: number,
  rawStr: string,
  trackValues: boolean
) {
  if (disc.candidates.size >= 40 && !disc.candidates.has(colName)) return;
  let entry = disc.candidates.get(colName);
  if (!entry) {
    const label = colName
      .replace(/[_-]+/g, " ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/\b\w/g, (ch) => ch.toUpperCase())
      .trim();
    entry = { label, min: val, max: val, sum: 0, count: 0, unique: new Set(), values: [] };
    disc.candidates.set(colName, entry);
  }
  if (val < entry.min) entry.min = val;
  if (val > entry.max) entry.max = val;
  entry.sum += val;
  entry.count++;
  if (entry.unique.size < 16) entry.unique.add(rawStr);
  if (trackValues && entry.values.length < 1) entry.values.push(val);
}

const PRIORITY_EXTRA_RE = /(turbo|boost|water|oil|exhaust|hybrid|soc|battery|flap|aero|ride|pitch|roll|camber|diff|bias|brake|temp|press|slip|power|torque|lean|wheel|speed|fuel|ers|mguk|mguh)/i;

export function selectExtraChannels(
  disc: DynamicChannelDiscovery,
  maxChannels = 8
): { dynamic: ExtraChannelMeta[]; constants: Record<string, string> } {
  const constants: Record<string, string> = {};
  const dynamicList: Array<ExtraChannelMeta & { priority: number }> = [];

  for (const [key, st] of disc.candidates) {
    if (st.count < 5) continue;
    const span = st.max - st.min;
    if (st.unique.size === 1 || span < 1e-5) {
      // Constant column: expose in Auto-Discovered Parameters if numeric & non-zero
      if (Math.abs(st.min) > 1e-6) {
        constants[st.label] = Number.isInteger(st.min) ? String(st.min) : round2(st.min).toString();
      }
      continue;
    }
    if (st.unique.size < 4) continue;
    dynamicList.push({
      key,
      label: st.label,
      min: round2(st.min),
      max: round2(st.max),
      priority: PRIORITY_EXTRA_RE.test(key) ? 2 : 1,
    });
  }

  dynamicList.sort((a, b) => b.priority - a.priority || a.label.localeCompare(b.label));
  return {
    dynamic: dynamicList.slice(0, maxChannels).map(({ priority: _, ...rest }) => rest),
    constants,
  };
}

export function isRaceSessionType(sessionType: string): boolean {
  const st = (sessionType || "").trim().toUpperCase();
  return st === "RACE" || st === "SPRINT" || st === "GP" || st === "FEATURE" || st === "ENDURANCE";
}

export function formatDurationHuman(totalSeconds: number): string {
  const s = Math.max(0, Math.round(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${h}h ${String(m).padStart(2, "0")}m ${String(rem).padStart(2, "0")}s`;
  }
  return `${m}m ${String(rem).padStart(2, "0")}s`;
}

export function extractSessionTypeHintFromText(
  text: string,
  sim?: string
): { sessionType: string; gameModeLabel: string; matchedToken: string } | null {
  const cleaned = (text || "").replace(/\.(csv|tsv|txt|ld|ldx)$/i, "").trim();
  if (!cleaned) return null;

  const isF1 = (sim || "").toLowerCase() === "ea_f1";
  const isAcc = (sim || "").toLowerCase() === "acc";
  const rules: Array<{
    re: RegExp;
    resolve: (matched: string) => { sessionType: string; gameModeLabel: string };
  }> = [
    {
      re: /(?:^|[\s._/()-])(hotlap[\s_-]*superpole|superpole)(?:$|[\s._/()-])/i,
      resolve: () => ({ sessionType: "SUPERPOLE", gameModeLabel: "Hotlap Superpole" }),
    },
    {
      re: /(?:^|[\s._/()-])(hot[\s_-]*stint)(?:$|[\s._/()-])/i,
      resolve: () => ({ sessionType: "HOTSTINT", gameModeLabel: "Hotstint" }),
    },
    {
      re: /(?:^|[\s._/()-])(hot[\s_-]*lap)(?:$|[\s._/()-])/i,
      resolve: () => ({ sessionType: isAcc ? "HOTLAP" : "TIME TRIAL", gameModeLabel: "Hotlap" }),
    },
    {
      re: /(?:^|[\s._/()-])(time[\s_-]*attack)(?:$|[\s._/()-])/i,
      resolve: () => ({ sessionType: "TIME ATTACK", gameModeLabel: "Time Attack" }),
    },
    {
      re: /(?:^|[\s._/()-])(time[\s_-]*trial|tt)(?:$|[\s._/()-])/i,
      resolve: () => ({ sessionType: "TIME TRIAL", gameModeLabel: "Time Trial" }),
    },
    {
      re: /(?:^|[\s._/()-])(sprint[\s_-]*(?:quali|qualifying|shootout)|sq[123]?)(?:$|[\s._/()-])/i,
      resolve: () => ({ sessionType: isF1 ? "SQ" : "QUALIFYING", gameModeLabel: "Sprint Qualifying" }),
    },
    {
      re: /(?:^|[\s._/()-])(sprint(?:[\s_-]*(?:cup|race|[12]))?)(?:$|[\s._/()-])/i,
      resolve: () => ({ sessionType: "SPRINT", gameModeLabel: "Sprint" }),
    },
    {
      re: /(?:^|[\s._/()-])(endurance|feature(?:[\s_-]*race)?|grand[\s_-]*prix|gp|race(?:[\s_-]*[12])?)(?:$|[\s._/()-])/i,
      resolve: (m) => ({
        sessionType: isF1 ? "GP" : "RACE",
        gameModeLabel: /endurance/i.test(m) ? "Endurance Race" : "Race",
      }),
    },
    {
      re: /(?:^|[\s._/()-])(qualifying|quali|qual|q[123])(?:$|[\s._/()-])/i,
      resolve: () => ({ sessionType: isF1 ? "Q" : "QUALIFYING", gameModeLabel: "Qualifying" }),
    },
    {
      re: /(?:^|[\s._/()-])(free[\s_-]*practice|practice|shakedown|warm[\s_-]*up|fp[123]?)(?:$|[\s._/()-])/i,
      resolve: () => ({ sessionType: isF1 ? "FP" : "PRACTICE", gameModeLabel: "Practice" }),
    },
  ];

  for (const rule of rules) {
    const match = cleaned.match(rule.re);
    if (match && match[1]) {
      const resolved = rule.resolve(match[1]);
      return { ...resolved, matchedToken: match[1] };
    }
  }
  return null;
}

export function buildSessionPreamble(
  payload: Omit<ParsedSessionPayload, "preamble_text">
): string {
  const caps = payload.capabilities;
  const isStage = payload.session_format === "stage";
  const isRace = isRaceSessionType(payload.session_type);
  const discLabel = (payload.discipline || "other").toUpperCase();
  const classTag = payload.car_class || (payload.regulation_year ? `${payload.regulation_year} Regs` : discLabel);
  const surfaceTag = payload.surface_type && payload.surface_type !== "tarmac" ? ` | Surface: ${payload.surface_type}` : "";

  const lines: string[] = [
    `SESSION: ${payload.game_display_name} | ${discLabel} · ${classTag} | ${payload.car_id} @ ${payload.track_city} (${payload.track_length_m}m) | ${payload.session_type}${surfaceTag}`,
    `Date: ${payload.recorded_at} | Weather: ${payload.weather}${payload.track_temp_c > 0 ? ` (Track ${cToF(payload.track_temp_c)}°F / Air ${cToF(payload.air_temp_c)}°F)` : ""} | Rate: ${payload.sample_rate_hz ?? 60} Hz`,
    "",
  ];

  const sessionRules = payload.constant_groups["Session & Rules"];
  if (sessionRules && Object.keys(sessionRules).length > 0) {
    lines.push("[SESSION & RULES]");
    for (const [k, v] of Object.entries(sessionRules)) lines.push(`  ${k}: ${v}`);
    lines.push("");
  }

  if (Object.keys(payload.setup).length > 0) {
    lines.push("[CAR SETUP / ELECTRONICS]");
    for (const [k, v] of Object.entries(payload.setup)) lines.push(`  ${k}: ${v}`);
    lines.push("");
  }

  if (Object.keys(payload.assists).length > 0) {
    lines.push("[ASSISTS]");
    for (const [k, v] of Object.entries(payload.assists)) lines.push(`  ${k}: ${v}`);
    lines.push("");
  }

  const autoDisc = payload.constant_groups["Auto-Discovered Parameters"];
  if (autoDisc && Object.keys(autoDisc).length > 0) {
    lines.push("[AUTO-DISCOVERED PARAMETERS]");
    for (const [k, v] of Object.entries(autoDisc)) lines.push(`  ${k}: ${v}`);
    lines.push("");
  }

  lines.push(isStage ? "[STAGE RUN SUMMARY]" : "[LAP-BY-LAP SUMMARY]");
  for (const l of payload.laps) {
    const st = l.is_partial ? "INCOMPLETE" : l.is_valid ? (l.is_best ? "BEST" : "VALID") : "INVALID";
    const parts: string[] = [
      `${isStage ? "Run" : "Lap"} ${l.lap_number}: ${formatLapTime(l.lap_time_s)} [${st}]`,
    ];
    if (l.pos_end > 0) parts.push(isRace ? `P${l.pos_end}` : `Timing P${l.pos_end}`);
    if (l.compound && l.compound !== "Unknown") parts.push(l.compound);
    parts.push(`Top ${kphToMph(l.max_speed_kph)}mph`);
    if (caps?.has_tyre_temps && l.avg_tyre_temp_c > 0) parts.push(`Tyre ${cToF(l.avg_tyre_temp_c)}°F`);
    if (caps?.has_tyre_wear) parts.push(`Wear ${l.wear_fl_pct}/${l.wear_fr_pct}/${l.wear_rl_pct}/${l.wear_rr_pct}%`);
    if (caps?.has_fuel && l.fuel_end_kg > 0) {
      parts.push(
        caps.fuel_unit === "L" ? `Fuel ${round1(l.fuel_end_kg)}L` : `Fuel ${kgToLbs(l.fuel_end_kg)}lbs`
      );
    }
    if (caps?.has_ers) parts.push(`ERS ${l.ers_end_pct}%`);
    const dm = l.discipline_metrics;
    if (dm?.avg_tyre_psi) parts.push(`PSI ${dm.avg_tyre_psi.join("/")}`);
    if (dm?.abs_active_pct !== undefined) parts.push(`ABS ${dm.abs_active_pct}%`);
    if (dm?.tc_active_pct !== undefined) parts.push(`TC ${dm.tc_active_pct}%`);
    if (dm?.max_brake_temp_c) parts.push(`MaxBrk ${cToF(dm.max_brake_temp_c)}°F`);
    if (dm?.handbrake_events) parts.push(`HB ${dm.handbrake_events}x`);
    if (dm?.jump_count) parts.push(`Jumps ${dm.jump_count}`);
    if (dm?.elevation_gain_m || dm?.elevation_loss_m) {
      parts.push(`Elev +${dm.elevation_gain_m ?? 0}/-${dm.elevation_loss_m ?? 0}m`);
    }
    if (dm?.max_slip_angle_deg) parts.push(`Slip ${dm.max_slip_angle_deg}°`);
    if (l.input_metrics) {
      parts.push(`Overlap ${l.input_metrics.pedal_overlap_ms}ms`);
      parts.push(`Coast ${l.input_metrics.coast_ms}ms`);
    }
    lines.push("  " + parts.join(" | "));
  }

  lines.push("");
  lines.push("[KEY SESSION EVENTS]");
  if (payload.events.length === 0) {
    lines.push("  No discrete events recorded.");
  } else {
    for (const ev of payload.events.slice(0, 120)) {
      lines.push(`  [${isStage ? "Run" : "Lap"} ${ev.lap} | ${ev.distance_m}m] [${ev.category}] ${ev.message}`);
    }
  }

  return lines.join("\n");
}
