import { normalizeTrackName } from "../shared/disciplineReferenceData";
import type {
  FullLapTrace60Hz,
  LapSummary,
  LapTraceBundle,
  ParsedSessionPayload,
  RacingDiscipline,
  SessionCapabilities,
  TracePoint,
} from "../shared/types";
import {
  buildSessionPreamble,
  computeLapDisciplineMetrics,
  computeLapInputMetricsFrom60Hz,
  computeMedianDt,
  createDynamicChannelDiscovery,
  createEmptyFullLapTrace,
  detectLapCorners60Hz,
  downsampleLapTrace,
  extractSessionTypeHintFromText,
  formatDurationHuman,
  inferDisciplineFromTelemetry,
  isRaceSessionType,
  reconstructTrackMapXY,
  recordExtraChannelSample,
  round1,
  round2,
  round3,
  selectExtraChannels,
  shouldConsiderExtraChannel,
} from "./analysisCore";
import type {
  ParseOutput,
  ParseProgress,
  TelemetryFileAdapter,
  TelemetryFileInput,
  TelemetryFileProbe,
} from "./adapter";

const BAR_TO_PSI = 14.503773773;
const KPA_TO_PSI = 0.14503773773;
const PA_TO_PSI = 0.00014503773773;
const MS_TO_KPH = 3.6;
const MPH_TO_KPH = 1.609344;

function splitCsvLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delim && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function detectDelimiter(lines: string[]): string {
  for (const l of lines.slice(0, 30)) {
    if (!l.trim() || l.trim().startsWith("#")) continue;
    const tabs = (l.match(/\t/g) ?? []).length;
    const commas = (l.match(/,/g) ?? []).length;
    const semis = (l.match(/;/g) ?? []).length;
    if (tabs >= 3 && tabs >= commas) return "\t";
    if (semis >= 3 && semis > commas) return ";";
    if (commas >= 3) return ",";
  }
  return ",";
}

function median(vals: number[]): number {
  if (vals.length === 0) return 0;
  const s = [...vals].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

export class GenericCsvAdapter implements TelemetryFileAdapter {
  readonly id = "generic_csv";
  readonly displayName = "Generic Telemetry CSV / TSV (MoTeC i2 / Telemetry Tool / SimHub / Custom)";

  canHandle(probe: TelemetryFileProbe): boolean {
    if (!/\.(csv|tsv|txt)$/i.test(probe.filename)) return false;
    const text = probe.headerText.replace(/^\uFEFF/, "");
    return /(speed|vel|throttle|brake|lap_?time|lap_?dist|\btime\b)/i.test(text);
  }

  async parseFile(
    input: TelemetryFileInput,
    onProgress?: (p: ParseProgress) => void
  ): Promise<ParseOutput> {
    const file = input.file;
    onProgress?.({ bytesRead: 0, totalBytes: file.size, rowsProcessed: 0, stage: "reading" });
    const text = await file.text();
    const allLines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
    const delim = detectDelimiter(allLines);

    // Extract MoTeC i2 CSV or comment metadata before the actual numeric table header
    const meta: Record<string, string> = {};
    let headerIdx = -1;
    let unitsRowIdx = -1;
    let dataStartIdx = -1;

    for (let i = 0; i < Math.min(allLines.length, 40); i++) {
      const trimmed = allLines[i].trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("#")) {
        const kv = trimmed.slice(1).match(/^([a-zA-Z0-9_ ]+)\s*[:=]\s*(.*)$/);
        if (kv) meta[kv[1].toLowerCase().trim()] = kv[2].trim();
        continue;
      }
      const cols = splitCsvLine(trimmed, delim);
      // MoTeC i2 metadata pairs: "Venue","Monza"
      if (cols.length === 2 && /^(format|venue|vehicle|driver|date|time|sample rate|duration|comment|event|session|game|sim|track|car)$/i.test(cols[0])) {
        meta[cols[0].toLowerCase()] = cols[1];
        continue;
      }
      if (cols.length >= 4 && cols.some((c) => /speed|vel|throttle|brake/i.test(c))) {
        headerIdx = i;
        // Check if next non-empty line is a units row (non-numeric strings)
        for (let j = i + 1; j < Math.min(allLines.length, i + 4); j++) {
          const nt = allLines[j].trim();
          if (!nt) continue;
          const nextCols = splitCsvLine(nt, delim);
          const numericCount = nextCols.filter((v) => v !== "" && Number.isFinite(Number(v))).length;
          if (numericCount < Math.max(2, nextCols.length * 0.4)) {
            unitsRowIdx = j;
            continue;
          }
          dataStartIdx = j;
          break;
        }
        break;
      }
    }

    if (headerIdx < 0 || dataStartIdx < 0) {
      throw new Error(`Could not detect a valid telemetry header and numeric rows in ${file.name}.`);
    }

    const headers = splitCsvLine(allLines[headerIdx], delim);
    const units = unitsRowIdx >= 0 ? splitCsvLine(allLines[unitsRowIdx], delim) : headers.map(() => "");

    const findIdx = (patterns: RegExp[]): number => {
      for (const re of patterns) {
        const i = headers.findIndex((h) => re.test(h.toLowerCase()));
        if (i >= 0) return i;
      }
      return -1;
    };

    const idxTime = findIdx([/^(lap_?time|session_?time|time)$/, /time/]);
    const idxDist = findIdx([/^(lap_?dist|distance|corr_?dist|dist)/]);
    const idxLap = findIdx([/^(lap_?num|lap_?number|lapindex|lap)$/]);
    const idxSpd = findIdx([/^(ground\s*)?speed$/, /^car\s*speed$/, /^vel/, /speed/]);
    const idxThr = findIdx([/throttle|accel(erator)?|gas/]);
    const idxBrk = findIdx([/^brake($|[_\s(])(pos|pedal|input)?/]);
    const idxClt = findIdx([/clutch/]);
    const idxHb = findIdx([/handbrake|ebrake/]);
    const idxStr = findIdx([/steer/]);
    const idxGear = findIdx([/^gear|current_?gear/]);
    const idxRpm = findIdx([/rpm/]);
    const idxGx = findIdx([/(long|lon).*(g|acc)|gforce_x|^gx$/]);
    const idxGy = findIdx([/(lat).*(g|acc)|gforce_[yz]|^gy$/]);
    const idxGz = findIdx([/(vert).*(g|acc)|^gz$/]);
    const idxYaw = findIdx([/yaw|slip.?angle/]);
    const idxAbs = findIdx([/^abs($|_|active|status)/]);
    const idxTc = findIdx([/^(tc|traction)($|_|ctrl|active|status)/]);
    const idxX = findIdx([/world_?pos.*x|^pos.?x$|gps.?lon/]);
    const idxY = findIdx([/world_?pos.*y|^pos.?[yz]$|gps.?lat/]);
    const idxZ = findIdx([/alt|elev/]);
    const idxFuel = findIdx([/^fuel/]);

    const mappedIndices = new Set(
      [idxTime, idxDist, idxLap, idxSpd, idxThr, idxBrk, idxClt, idxHb, idxStr, idxGear, idxRpm, idxGx, idxGy, idxGz, idxYaw, idxAbs, idxTc, idxX, idxY, idxZ, idxFuel].filter((i) => i >= 0)
    );

    const extraCols: Array<{ idx: number; name: string; unit: string }> = [];
    for (let i = 0; i < headers.length && extraCols.length < 16; i++) {
      if (mappedIndices.has(i) || !shouldConsiderExtraChannel(headers[i])) continue;
      extraCols.push({ idx: i, name: headers[i], unit: units[i] || "" });
    }
    const disc = createDynamicChannelDiscovery();

    const numAt = (cols: string[], idx: number): number => {
      if (idx < 0 || idx >= cols.length) return 0;
      const v = Number(cols[idx]);
      return Number.isFinite(v) ? v : 0;
    };

    interface Row {
      lapRaw: number;
      t: number;
      d: number;
      spd: number;
      thr: number;
      brk: number;
      clt: number;
      hb: number;
      str: number;
      g: number;
      rpm: number;
      gx: number;
      gy: number;
      gz: number;
      yaw: number;
      abs: number;
      tc: number;
      x: number;
      y: number;
      z: number;
      fuel: number;
      extra: Record<string, number>;
    }

    const rawRows: Row[] = [];
    const spdSamples: number[] = [];
    const thrSamples: number[] = [];
    const brkSamples: number[] = [];
    const cltDriveSamples: number[] = [];
    const strSamples: number[] = [];
    let cltMax = 0;
    let hbMax = 0;
    const dts: number[] = [];
    let prevT = -1;
    let maxGear = 5;

    for (let i = dataStartIdx; i < allLines.length; i++) {
      const trimmed = allLines[i].trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const cols = splitCsvLine(trimmed, delim);
      if (cols.length < 3) continue;

      const t = idxTime >= 0 ? numAt(cols, idxTime) : rawRows.length * (1 / 20);
      if (prevT >= 0) {
        const dt = t - prevT;
        if (dt > 0.001 && dt < 0.5 && dts.length < 2000) dts.push(dt);
      }
      prevT = t;

      const spd = Math.abs(numAt(cols, idxSpd));
      const thr = numAt(cols, idxThr);
      const brk = numAt(cols, idxBrk);
      const clt = numAt(cols, idxClt);
      const hb = numAt(cols, idxHb);
      const str = numAt(cols, idxStr);
      const g = Math.round(numAt(cols, idxGear));
      if (g > maxGear && g < 12) maxGear = g;

      if (spdSamples.length < 500) spdSamples.push(spd);
      if (thrSamples.length < 500) thrSamples.push(thr);
      if (brkSamples.length < 500) brkSamples.push(brk);
      if (strSamples.length < 500) strSamples.push(Math.abs(str));
      if (spd > 20 && thr > 0.2 && cltDriveSamples.length < 500) cltDriveSamples.push(clt);
      if (clt > cltMax) cltMax = clt;
      if (hb > hbMax) hbMax = hb;

      const extra: Record<string, number> = {};
      for (const ec of extraCols) {
        const s = cols[ec.idx];
        if (!s) continue;
        const v = Number(s);
        if (!Number.isFinite(v)) continue;
        recordExtraChannelSample(disc, ec.name, v, s, false);
        extra[ec.name] = v;
      }

      rawRows.push({
        lapRaw: idxLap >= 0 ? Math.round(numAt(cols, idxLap)) : 1,
        t,
        d: idxDist >= 0 ? numAt(cols, idxDist) : 0,
        spd,
        thr,
        brk,
        clt,
        hb,
        str,
        g,
        rpm: Math.round(numAt(cols, idxRpm)),
        gx: numAt(cols, idxGx),
        gy: numAt(cols, idxGy),
        gz: numAt(cols, idxGz),
        yaw: numAt(cols, idxYaw),
        abs: numAt(cols, idxAbs),
        tc: numAt(cols, idxTc),
        x: numAt(cols, idxX),
        y: numAt(cols, idxY),
        z: numAt(cols, idxZ),
        fuel: numAt(cols, idxFuel),
        extra,
      });
    }

    if (rawRows.length < 10) {
      throw new Error(`Not enough numeric telemetry rows found in ${file.name}.`);
    }

    onProgress?.({ bytesRead: file.size, totalBytes: file.size, rowsProcessed: rawRows.length, stage: "analyzing" });

    // Range-based unit/polarity auto-inference
    const spdUnit = (idxSpd >= 0 ? units[idxSpd] : "").toLowerCase();
    const spdMax = Math.max(...spdSamples, 0);
    const spdScale = spdUnit === "m/s" || (!spdUnit && spdMax > 0 && spdMax < 95) ? MS_TO_KPH : spdUnit === "mph" ? MPH_TO_KPH : 1;

    const thrMax = Math.max(...thrSamples, 0);
    const brkMax = Math.max(...brkSamples, 0);
    const pedalScale = thrMax <= 1.2 && brkMax <= 1.2 ? 100 : 1;

    const strMax = Math.max(...strSamples, 1);
    const strScale = strMax <= 1.2 ? 1 : strMax;

    const invertClutch = idxClt >= 0 && cltDriveSamples.length > 10 && median(cltDriveSamples) > 0.9;

    const sampleRateHz = Math.max(5, Math.min(240, round1(1 / computeMedianDt(dts))));
    const { dynamic: extraMeta, constants: autoConstants } = selectExtraChannels(disc, 8);
    for (const em of extraMeta) {
      const match = extraCols.find((e) => e.name === em.key);
      if (match?.unit) em.unit = match.unit;
    }

    // Group into laps (or split on distance reset)
    const buckets = new Map<number, Row[]>();
    let syntheticLap = 1;
    let prevDist = -1;
    for (const r of rawRows) {
      let key = r.lapRaw;
      if (idxLap < 0 && idxDist >= 0 && prevDist > 200 && r.d < 50) {
        syntheticLap++;
      }
      if (idxLap < 0) key = syntheticLap;
      prevDist = r.d;
      const arr = buckets.get(key) ?? [];
      arr.push(r);
      buckets.set(key, arr);
    }

    const sortedLaps = [...buckets.entries()].sort((a, b) => a[0] - b[0]);
    const lapOffset = sortedLaps[0][0] === 0 ? 1 : 0;

    const hasGps = idxX >= 0 && idxY >= 0;
    const caps: SessionCapabilities = {
      has_ers: false,
      has_aero_drs: false,
      has_overtake: false,
      has_abs_tc_channels: idxAbs >= 0 || idxTc >= 0,
      has_clutch: idxClt >= 0,
      has_handbrake: idxHb >= 0,
      has_tyre_temps: false,
      has_tyre_pressures: false,
      has_tyre_wear: false,
      has_brake_temps: false,
      has_suspension: false,
      has_slip: false,
      has_terrain: false,
      has_fuel: idxFuel >= 0,
      fuel_unit: "L",
      has_gps: true,
      gps_reconstructed: !hasGps,
      has_elevation: idxZ >= 0,
      has_yaw: idxYaw >= 0,
      max_gear: maxGear,
      ...(extraMeta.length > 0 ? { extra_channels: extraMeta } : {}),
    };

    const isMotecCsv = (meta["format"] || "").toLowerCase().includes("motec");
    const simGuess = (meta["sim"] || meta["game"] || (isMotecCsv ? "motec" : "generic_csv"))
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_");
    const displayGuess =
      meta["game"] || meta["sim"] || (isMotecCsv ? "MoTeC CSV Export" : "Generic Telemetry CSV");
    const trackCity = normalizeTrackName(meta["venue"] || meta["track"] || "Unknown Track");
    const carDisplay = meta["vehicle"] || meta["car"] || "Unknown Car";

    const maxSpeedKph = spdMax * spdScale;
    const latGSamples = rawRows.slice(0, 1000).map((r) => Math.abs(r.gy)).sort((a, b) => a - b);
    const p95LatG = latGSamples[Math.floor(latGSamples.length * 0.95)] ?? 0;
    const sessionFormat = idxHb >= 0 ? "stage" : "circuit";
    const discipline: RacingDiscipline = inferDisciplineFromTelemetry({
      carId: carDisplay,
      sim: simGuess,
      caps,
      maxSpeedKph,
      p95LatG,
      sessionFormat,
    });

    const laps: LapSummary[] = [];
    const traces: LapTraceBundle[] = [];
    const fullLaps60Hz: FullLapTrace60Hz[] = [];
    let bestTime = Infinity;
    let bestIdx = -1;
    let maxTrackLen = 0;

    // Precompute distances where absent
    const computedLaps = sortedLaps.map(([rawLap, rows]) => {
      const dists: number[] = [];
      let accum = 0;
      const d0 = idxDist >= 0 ? rows[0].d : 0;
      for (let i = 0; i < rows.length; i++) {
        const s = rows[i].spd * spdScale;
        if (i > 0) accum += (s / MS_TO_KPH) * Math.max(0, Math.min(0.5, rows[i].t - rows[i - 1].t));
        dists.push(idxDist >= 0 ? Math.max(0, rows[i].d - d0) : accum);
      }
      const len = dists[dists.length - 1] || 0;
      if (len > maxTrackLen) maxTrackLen = len;
      return { rawLap, rows, dists, len };
    });

    const trackLengthM = Math.round(Math.max(maxTrackLen, 100));

    for (const cl of computedLaps) {
      if (cl.rows.length < 10) continue;
      const lapNumber = cl.rawLap + lapOffset;
      const coveragePct = trackLengthM > 0 ? round1(Math.min(100, (cl.len / trackLengthM) * 100)) : 100;
      const isPartial = computedLaps.length > 1 && coveragePct < 95;
      const t0 = cl.rows[0].t;
      const lapTimeS = round3(Math.max(0, cl.rows[cl.rows.length - 1].t - t0));
      const isValid = !isPartial && lapTimeS > 5;

      const xy = hasGps
        ? { x: cl.rows.map((r) => r.x), y: cl.rows.map((r) => r.y) }
        : reconstructTrackMapXY(
            cl.rows.map((r) => r.spd * spdScale),
            cl.rows.map((r) => r.gy),
            null,
            cl.rows.map((r) => r.t - t0),
            sessionFormat === "circuit" && !isPartial
          );

      const full = createEmptyFullLapTrace(lapNumber, sampleRateHz, caps);
      const tracePoints: TracePoint[] = [];
      let maxSpd = 0;

      const cltIs0To100 = cltMax > 1.2;
      const hbScale = hbMax > 1.2 ? 1 : 100;

      for (let i = 0; i < cl.rows.length; i++) {
        const r = cl.rows[i];
        const s = r.spd * spdScale;
        if (s > maxSpd) maxSpd = s;
        const thr = Math.max(0, Math.min(100, r.thr * pedalScale));
        const brk = Math.max(0, Math.min(100, r.brk * pedalScale));
        const cltNorm = cltIs0To100 ? r.clt / 100 : r.clt;
        const clt = invertClutch ? Math.max(0, Math.min(100, (1 - cltNorm) * 100)) : Math.max(0, Math.min(100, cltNorm * 100));
        const hb = Math.max(0, Math.min(100, r.hb * hbScale));
        const str = Math.max(-1, Math.min(1, r.str / strScale));
        const tRel = Math.max(0, r.t - t0);

        full.d.push(round1(cl.dists[i]));
        full.t.push(round3(tRel));
        full.spd.push(round1(s));
        full.thr.push(round1(thr));
        full.brk.push(round1(brk));
        full.str.push(round3(str));
        full.g.push(r.g);
        full.rpm.push(r.rpm);
        full.ers.push(0);
        full.ers_mode.push(0);
        full.aero.push(0);
        full.ot.push(0);
        full.gx.push(round2(r.gx));
        full.gy.push(round2(r.gy));
        full.x.push(round1(xy.x[i] ?? 0));
        full.y.push(round1(xy.y[i] ?? 0));
        for (let w = 0; w < 4; w++) {
          full.slip[w].push(0);
          full.tyre_t[w].push(0);
          full.terrain[w].push(0);
        }
        if (full.clt) full.clt.push(round1(clt));
        if (full.hb) full.hb.push(round1(hb));
        if (full.abs) full.abs.push(round2(r.abs));
        if (full.tc) full.tc.push(round2(r.tc));
        if (full.z) full.z.push(round1(r.z));
        if (full.yaw) full.yaw.push(round1(r.yaw));
        if (full.gz) full.gz.push(round2(r.gz));

        const extraPt: Record<string, number> = {};
        if (full.extra_channels) {
          for (const ec of extraMeta) {
            const val = round2(r.extra[ec.key] ?? 0);
            full.extra_channels[ec.key].push(val);
            extraPt[ec.key] = val;
          }
        }

        const isHi = brk >= 5 || Math.abs(str) >= 0.08 || Math.abs(r.gy) >= 0.9 ? 1 : 0;
        tracePoints.push({
          d: round1(cl.dists[i]),
          t: round3(tRel),
          spd: round1(s),
          thr: round1(thr),
          brk: round1(brk),
          str: round3(str),
          g: r.g,
          rpm: r.rpm,
          ers: 0,
          aero: 0,
          ot: 0,
          gx: round2(r.gx),
          gy: round2(r.gy),
          x: round1(xy.x[i] ?? 0),
          y: round1(xy.y[i] ?? 0),
          hi: isHi,
          ...(caps.has_clutch ? { clt: round1(clt) } : {}),
          ...(caps.has_handbrake ? { hb: round1(hb) } : {}),
          ...(caps.has_abs_tc_channels ? { abs: round2(r.abs), tc: round2(r.tc) } : {}),
          ...(caps.has_elevation ? { z: round1(r.z) } : {}),
          ...(caps.has_yaw ? { yaw: round1(r.yaw) } : {}),
          ...(Object.keys(extraPt).length > 0 ? { extra: extraPt } : {}),
        });
      }

      full.sample_count = full.d.length;
      const inputMetrics = computeLapInputMetricsFrom60Hz(full);
      const discMetrics = computeLapDisciplineMetrics(full, caps, discipline, trackLengthM);
      const corners = detectLapCorners60Hz(full, trackLengthM, trackCity, {
        discipline,
        capabilities: caps,
      });

      const lapSummary: LapSummary = {
        lap_number: lapNumber,
        lap_time_s: lapTimeS,
        is_valid: isValid,
        is_partial: isPartial,
        is_best: false,
        coverage_pct: coveragePct,
        compound: "Unknown",
        tyre_age: 0,
        fuel_start_kg: cl.rows[0].fuel,
        fuel_end_kg: cl.rows[cl.rows.length - 1].fuel,
        wear_fl_pct: 0,
        wear_fr_pct: 0,
        wear_rl_pct: 0,
        wear_rr_pct: 0,
        max_speed_kph: round1(maxSpd),
        avg_tyre_temp_c: 0,
        max_tyre_temp_c: 0,
        ers_end_pct: 0,
        pos_end: 0,
        lockup_events: 0,
        wheelspin_events: 0,
        corner_metrics: corners,
        input_metrics: inputMetrics,
        discipline_metrics: discMetrics,
      };

      if (isValid && lapTimeS < bestTime) {
        bestTime = lapTimeS;
        bestIdx = laps.length;
      }

      laps.push(lapSummary);
      traces.push({
        lap_number: lapNumber,
        points: downsampleLapTrace(tracePoints, trackLengthM > 8000 ? 1000 : 650),
      });
      fullLaps60Hz.push(full);
    }

    if (bestIdx >= 0) laps[bestIdx].is_best = true;

    const recordedAt = new Date().toISOString();
    const constantGroups: Record<string, Record<string, string>> = {};
    if (Object.keys(autoConstants).length > 0) {
      constantGroups["Auto-Discovered Parameters"] = autoConstants;
    }

    let sessionType = sessionFormat === "stage" ? "STAGE" : "PRACTICE";
    let gameModeLabel = meta["session"] || (sessionFormat === "stage" ? "Stage" : "Practice");
    let sessionConfidence: "high" | "medium" | "low" = "low";
    let classificationBasis = "No explicit session metadata or filename hint (defaulted to Practice)";
    if (sessionFormat !== "stage") {
      const hintCandidates: Array<{ label: string; text?: string }> = [
        { label: "CSV Session", text: meta["session"] },
        { label: "CSV Session Type", text: meta["session type"] },
        { label: "CSV Event", text: meta["event"] },
        { label: "Filename", text: file.name },
      ];
      for (const cand of hintCandidates) {
        if (!cand.text) continue;
        const hint = extractSessionTypeHintFromText(cand.text, simGuess);
        if (hint) {
          sessionType = hint.sessionType;
          gameModeLabel = hint.gameModeLabel;
          sessionConfidence = "high";
          classificationBasis = `${cand.label} hint ("${hint.matchedToken}")`;
          break;
        }
      }
    } else {
      classificationBasis = "Stage format telemetry";
    }

    const totalDrivingTimeS = round1(laps.reduce((s, l) => s + l.lap_time_s, 0));
    const isRace = isRaceSessionType(sessionType);
    const completionStatus = isRace
      ? "Unconfirmed Finish — Generic CSV export does not include checkered-flag/finish telemetry (verify with driver)"
      : `Non-Race Session (${gameModeLabel}) — Practice/Qualifying/Stint Only (NOT a race finish)`;
    constantGroups["Session & Rules"] = {
      "Session Type": `${sessionType} (${gameModeLabel})`,
      "Completion Status": completionStatus,
      "Recorded Driving Time": `${formatDurationHuman(totalDrivingTimeS)} (${laps.length} recorded ${sessionFormat === "stage" ? "run" : "lap"}${laps.length === 1 ? "" : "s"})`,
      "Classification Basis": classificationBasis,
    };

    const basePayload: Omit<ParsedSessionPayload, "preamble_text"> = {
      sim: simGuess,
      game_display_name: displayGuess,
      filename: file.name,
      car_id: carDisplay,
      track_raw: meta["venue"] || meta["track"] || trackCity,
      track_city: trackCity,
      track_length_m: trackLengthM,
      regulation_year: "",
      discipline,
      session_format: sessionFormat,
      surface_type: "tarmac",
      sample_rate_hz: sampleRateHz,
      capabilities: caps,
      session_type: sessionType,
      session_confidence: sessionConfidence,
      session_reason: `Generic CSV auto-detected (${headers.length} cols @ ${sampleRateHz} Hz) · ${classificationBasis}`,
      game_mode_label: gameModeLabel,
      recorded_at: recordedAt,
      weather: "Dry",
      track_temp_c: 0,
      air_temp_c: 0,
      best_lap_s: bestIdx >= 0 ? bestTime : null,
      valid_lap_count: laps.filter((l) => l.is_valid).length,
      total_lap_count: laps.length,
      constant_groups: constantGroups,
      assists: {},
      setup: {},
      events: [],
      laps,
      traces,
      trace_resolution: "60hz",
      source_file_size: file.size,
    };

    return {
      payload: { ...basePayload, preamble_text: buildSessionPreamble(basePayload) },
      fullLaps60Hz,
    };
  }
}

export { BAR_TO_PSI, KPA_TO_PSI, PA_TO_PSI };
