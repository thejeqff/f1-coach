import { matchWrcStageHint } from "../shared/disciplineReferenceData";
import type {
  FullLapTrace60Hz,
  LapSummary,
  LapTraceBundle,
  ParsedSessionPayload,
  SessionCapabilities,
  SurfaceType,
  TracePoint,
} from "../shared/types";
import {
  buildSessionPreamble,
  computeLapDisciplineMetrics,
  computeLapInputMetricsFrom60Hz,
  computeMedianDt,
  createEmptyFullLapTrace,
  detectLapCorners60Hz,
  downsampleLapTrace,
  round1,
  round2,
  round3,
} from "./analysisCore";
import type {
  ParseOutput,
  ParseProgress,
  TelemetryFileAdapter,
  TelemetryFileInput,
  TelemetryFileProbe,
} from "./adapter";

const GRAVITY = 9.80665;
const MS_TO_KPH = 3.6;
const RAD_TO_DEG = 180 / Math.PI;

interface RawWrcRow {
  d: number;
  t: number;
  spd: number;
  thr: number;
  brk: number;
  clt: number;
  str: number;
  hb: number;
  g: number;
  rpm: number;
  gx: number;
  gy: number;
  gz: number;
  x: number;
  y: number;
  z: number;
  yawDeg: number;
  brakeT: [number, number, number, number];
  susp: [number, number, number, number];
  slip: [number, number, number, number];
  stageLen: number;
}

function dot(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  return ax * bx + ay * by + az * bz;
}

export class WrcCsvAdapter implements TelemetryFileAdapter {
  readonly id = "ea_wrc_csv";
  readonly displayName = "EA Sports WRC Stage Telemetry CSV";

  canHandle(probe: TelemetryFileProbe): boolean {
    if (!/\.(csv|tsv|txt)$/i.test(probe.filename)) return false;
    const text = probe.headerText.replace(/^\uFEFF/, "");
    if (/^#\s*sim\s*=\s*ea_wrc\b/im.test(text)) return true;
    const nonComment = text
      .split(/\r?\n/)
      .find((l) => l.trim() && !l.trim().startsWith("#")) ?? "";
    return (
      nonComment.includes("stage_current_time") &&
      nonComment.includes("stage_current_distance") &&
      nonComment.includes("vehicle_speed")
    );
  }

  async parseFile(
    input: TelemetryFileInput,
    onProgress?: (p: ParseProgress) => void
  ): Promise<ParseOutput> {
    const file = input.file;
    onProgress?.({ bytesRead: 0, totalBytes: file.size, rowsProcessed: 0, stage: "reading" });
    const text = await file.text();
    const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);

    const meta: Record<string, string> = {};
    let headerIdx = -1;
    let delim = ",";
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (line.startsWith("#")) {
        const kv = line.slice(1).match(/^([a-zA-Z0-9_]+)\s*=\s*(.*)$/);
        if (kv) meta[kv[1].toLowerCase()] = kv[2].trim();
        continue;
      }
      delim = line.includes("\t") ? "\t" : ",";
      headerIdx = i;
      break;
    }

    if (headerIdx < 0) throw new Error(`Missing CSV header in ${file.name}.`);
    const headers = lines[headerIdx].split(delim).map((s) => s.trim());
    const col = new Map<string, number>();
    headers.forEach((h, i) => col.set(h, i));

    const num = (parts: string[], name: string, fallback = 0): number => {
      const idx = col.get(name);
      if (idx === undefined || idx >= parts.length) return fallback;
      const v = Number(parts[idx]);
      return Number.isFinite(v) ? v : fallback;
    };

    const attempts: RawWrcRow[][] = [];
    let current: RawWrcRow[] = [];
    let prevDist = -1;
    let prevTime = -1;
    const dts: number[] = [];
    let maxGear = 5;
    let stageLengthHint = Number(meta["stage_length"] || 0) || 0;
    let maxThrRaw = 0;
    let maxBrkRaw = 0;
    let maxCltRaw = 0;
    let maxHbRaw = 0;

    for (let i = headerIdx + 1; i < lines.length; i++) {
      const raw = lines[i].trim();
      if (!raw) continue;
      if (raw.startsWith("#")) {
        const kv = raw.slice(1).trim().match(/^([a-zA-Z0-9_]+)\s*=\s*(.*)$/);
        if (kv) meta[kv[1].toLowerCase()] = kv[2].trim();
        continue;
      }
      const parts = raw.split(delim);
      if (parts.length < 10) continue;

      const stageT = num(parts, "stage_current_time", num(parts, "game_total_time", 0));
      const stageD = num(parts, "stage_current_distance", 0);
      const stLen = num(parts, "stage_length", 0);
      if (stLen > stageLengthHint) stageLengthHint = stLen;

      // Split restarts when distance jumps back below 50m after > 200m
      if (prevDist > 200 && stageD < 50 && current.length > 20) {
        attempts.push(current);
        current = [];
        prevTime = -1;
      }
      if (prevTime >= 0) {
        const dt = stageT - prevTime;
        if (dt > 0.002 && dt < 0.2 && dts.length < 3000) dts.push(dt);
      }
      prevDist = stageD;
      prevTime = stageT;

      const spdMs = num(parts, "vehicle_speed", 0);
      const spdKph = Math.abs(spdMs) * MS_TO_KPH;
      const thrRaw = num(parts, "vehicle_throttle", 0);
      const brkRaw = num(parts, "vehicle_brake", 0);
      const cltRaw = num(parts, "vehicle_clutch", 0);
      const hbRaw = num(parts, "vehicle_handbrake", 0);
      const str = Math.max(-1, Math.min(1, num(parts, "vehicle_steering", 0)));
      const gear = Math.round(num(parts, "vehicle_gear_index", 0));
      if (gear > maxGear && gear < 10) maxGear = gear;
      const rpm = Math.round(num(parts, "vehicle_engine_rpm_current", 0));

      // World -> local chassis frame dot products
      const ax = num(parts, "vehicle_acceleration_x", 0);
      const ay = num(parts, "vehicle_acceleration_y", 0);
      const az = num(parts, "vehicle_acceleration_z", 0);
      const fx = num(parts, "vehicle_forward_direction_x", 0);
      const fy = num(parts, "vehicle_forward_direction_y", 0);
      const fz = num(parts, "vehicle_forward_direction_z", 1);
      const lx = num(parts, "vehicle_left_direction_x", 1);
      const ly = num(parts, "vehicle_left_direction_y", 0);
      const lz = num(parts, "vehicle_left_direction_z", 0);
      const ux = num(parts, "vehicle_up_direction_x", 0);
      const uy = num(parts, "vehicle_up_direction_y", 1);
      const uz = num(parts, "vehicle_up_direction_z", 0);

      const gx = dot(ax, ay, az, fx, fy, fz) / GRAVITY;
      const gy = dot(ax, ay, az, lx, ly, lz) / GRAVITY;
      const gz = dot(ax, ay, az, ux, uy, uz) / GRAVITY - 1.0;

      // Drift / yaw slip angle from velocity vs forward vector
      const vx = num(parts, "vehicle_velocity_x", 0);
      const vy = num(parts, "vehicle_velocity_y", 0);
      const vz = num(parts, "vehicle_velocity_z", 0);
      const vFwd = dot(vx, vy, vz, fx, fy, fz);
      const vLeft = dot(vx, vy, vz, lx, ly, lz);
      const yawDeg = spdKph > 15 && Math.hypot(vFwd, vLeft) > 2 ? Math.atan2(vLeft, vFwd) * RAD_TO_DEG : 0;

      // Position mapping: (x, z) -> 2D stage map, y -> elevation
      const posX = num(parts, "vehicle_position_x", 0);
      const posY = num(parts, "vehicle_position_y", 0);
      const posZ = num(parts, "vehicle_position_z", 0);

      // 4-wheel FL/FR/RL/RR order from WRC bl/br/fl/fr
      const cpFl = num(parts, "vehicle_cp_forward_speed_fl", spdMs);
      const cpFr = num(parts, "vehicle_cp_forward_speed_fr", spdMs);
      const cpBl = num(parts, "vehicle_cp_forward_speed_bl", spdMs);
      const cpBr = num(parts, "vehicle_cp_forward_speed_br", spdMs);
      const denom = Math.max(Math.abs(spdMs), 2);
      const slip: [number, number, number, number] = [
        (cpFl - spdMs) / denom,
        (cpFr - spdMs) / denom,
        (cpBl - spdMs) / denom,
        (cpBr - spdMs) / denom,
      ];

      const brakeT: [number, number, number, number] = [
        num(parts, "vehicle_brake_temperature_fl", 0),
        num(parts, "vehicle_brake_temperature_fr", 0),
        num(parts, "vehicle_brake_temperature_bl", 0),
        num(parts, "vehicle_brake_temperature_br", 0),
      ];

      const susp: [number, number, number, number] = [
        num(parts, "vehicle_hub_position_fl", 0) * 1000,
        num(parts, "vehicle_hub_position_fr", 0) * 1000,
        num(parts, "vehicle_hub_position_bl", 0) * 1000,
        num(parts, "vehicle_hub_position_br", 0) * 1000,
      ];

      if (thrRaw > maxThrRaw) maxThrRaw = thrRaw;
      if (brkRaw > maxBrkRaw) maxBrkRaw = brkRaw;
      if (cltRaw > maxCltRaw) maxCltRaw = cltRaw;
      if (hbRaw > maxHbRaw) maxHbRaw = hbRaw;

      current.push({
        d: stageD,
        t: stageT,
        spd: spdKph,
        thr: thrRaw,
        brk: brkRaw,
        clt: cltRaw,
        str,
        hb: hbRaw,
        g: gear,
        rpm,
        gx,
        gy,
        gz,
        x: posX,
        y: posZ,
        z: posY,
        yawDeg,
        brakeT,
        susp,
        slip,
        stageLen: stLen,
      });
    }
    if (current.length > 0) attempts.push(current);

    if (attempts.length === 0 || attempts.every((a) => a.length < 5)) {
      throw new Error(`No valid EA Sports WRC stage samples found in ${file.name}.`);
    }

    const thrScale = maxThrRaw > 1.05 ? 1 : 100;
    const brkScale = maxBrkRaw > 1.05 ? 1 : 100;
    const cltScale = maxCltRaw > 1.05 ? 1 : 100;
    const hbScale = maxHbRaw > 1.05 ? 1 : 100;
    for (const attempt of attempts) {
      for (const row of attempt) {
        row.thr = Math.max(0, Math.min(100, row.thr * thrScale));
        row.brk = Math.max(0, Math.min(100, row.brk * brkScale));
        row.clt = Math.max(0, Math.min(100, row.clt * cltScale));
        row.hb = Math.max(0, Math.min(100, row.hb * hbScale));
      }
    }

    onProgress?.({
      bytesRead: file.size,
      totalBytes: file.size,
      rowsProcessed: attempts.reduce((s, a) => s + a.length, 0),
      stage: "analyzing",
    });

    const sampleRateHz = Math.max(15, Math.min(120, round1(1 / computeMedianDt(dts))));
    const hint = matchWrcStageHint(stageLengthHint);
    const stageName = meta["stage"] || hint?.stage || `Stage (${Math.round(stageLengthHint)}m)`;
    const carName = meta["car"] || "WRC Rally Car";
    const carClass = meta["car_class"] || meta["class"] || "WRC";
    const surfaceRaw = (meta["surface"] || hint?.surface || "gravel").toLowerCase();
    const surfaceType: SurfaceType =
      surfaceRaw === "tarmac" || surfaceRaw === "wet_tarmac" || surfaceRaw === "gravel" || surfaceRaw === "snow" || surfaceRaw === "mixed"
        ? surfaceRaw
        : "gravel";
    const recordedAt = meta["recorded_at"] || new Date().toISOString();

    const caps: SessionCapabilities = {
      has_ers: false,
      has_aero_drs: false,
      has_overtake: false,
      has_abs_tc_channels: false,
      has_clutch: true,
      has_handbrake: true,
      has_tyre_temps: false,
      has_tyre_pressures: false,
      has_tyre_wear: false,
      has_brake_temps: true,
      has_suspension: true,
      has_slip: true,
      has_terrain: false,
      has_fuel: false,
      has_gps: true,
      has_elevation: true,
      has_yaw: true,
      max_gear: maxGear,
    };

    const laps: LapSummary[] = [];
    const traces: LapTraceBundle[] = [];
    const fullLaps60Hz: FullLapTrace60Hz[] = [];
    let bestTime = Infinity;
    let bestIdx = -1;

    attempts.forEach((rawRows, idx) => {
      if (rawRows.length < 5) return;
      let maxT = rawRows.reduce((m, r) => (r.t > m ? r.t : m), 0);
      const rows = [...rawRows];
      let trimmed = 0;
      while (rows.length > 5 && trimmed < 3 && maxT > 10 && rows[rows.length - 1].t < maxT - 5) {
        rows.pop();
        trimmed++;
      }
      maxT = rows.reduce((m, r) => (r.t > m ? r.t : m), 0);
      const runNumber = idx + 1;
      const maxD = rows.reduce((m, r) => (r.d > m ? r.d : m), 0);
      const refLen = stageLengthHint > 100 ? stageLengthHint : maxD;
      const coveragePct = refLen > 0 ? round1(Math.min(100, (maxD / refLen) * 100)) : 100;
      const isPartial = refLen > 500 && coveragePct < 90;
      const lapTimeS = round3(Math.max(0, maxT - rows[0].t));
      const isValid = !isPartial && lapTimeS > 5;

      const full = createEmptyFullLapTrace(runNumber, sampleRateHz, caps);
      const tracePoints: TracePoint[] = [];
      let maxSpd = 0;

      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const tRel = Math.max(0, r.t - rows[0].t);
        if (r.spd > maxSpd) maxSpd = r.spd;

        full.d.push(round1(r.d));
        full.t.push(round3(tRel));
        full.spd.push(round1(r.spd));
        full.thr.push(round1(r.thr));
        full.brk.push(round1(r.brk));
        full.str.push(round3(r.str));
        full.g.push(r.g);
        full.rpm.push(r.rpm);
        full.ers.push(0);
        full.ers_mode.push(0);
        full.aero.push(0);
        full.ot.push(0);
        full.gx.push(round2(r.gx));
        full.gy.push(round2(r.gy));
        full.x.push(round1(r.x));
        full.y.push(round1(r.y));
        full.clt!.push(round1(r.clt));
        full.hb!.push(round1(r.hb));
        full.z!.push(round1(r.z));
        full.yaw!.push(round1(r.yawDeg));
        full.gz!.push(round2(r.gz));

        for (let w = 0; w < 4; w++) {
          full.slip[w].push(round3(r.slip[w]));
          full.tyre_t[w].push(0);
          full.terrain[w].push(0);
          full.brake_t![w].push(round1(r.brakeT[w]));
          full.susp![w].push(round1(r.susp[w]));
        }

        const isHi = r.brk >= 5 || r.hb >= 10 || Math.abs(r.str) >= 0.12 || Math.abs(r.yawDeg) >= 8 ? 1 : 0;
        const avgBt = round1((r.brakeT[0] + r.brakeT[1] + r.brakeT[2] + r.brakeT[3]) / 4);
        tracePoints.push({
          d: round1(r.d),
          t: round3(tRel),
          spd: round1(r.spd),
          thr: round1(r.thr),
          brk: round1(r.brk),
          str: round3(r.str),
          g: r.g,
          rpm: r.rpm,
          ers: 0,
          aero: 0,
          ot: 0,
          gx: round2(r.gx),
          gy: round2(r.gy),
          x: round1(r.x),
          y: round1(r.y),
          hi: isHi,
          clt: round1(r.clt),
          hb: round1(r.hb),
          z: round1(r.z),
          yaw: round1(r.yawDeg),
          gz: round2(r.gz),
          bt: avgBt,
        });
      }

      full.sample_count = full.d.length;
      const inputMetrics = computeLapInputMetricsFrom60Hz(full);
      const discMetrics = computeLapDisciplineMetrics(full, caps, "rally", refLen);
      const corners = detectLapCorners60Hz(full, refLen, stageName, {
        discipline: "rally",
        capabilities: caps,
      });

      const lapSummary: LapSummary = {
        lap_number: runNumber,
        lap_time_s: lapTimeS,
        is_valid: isValid,
        is_partial: isPartial,
        is_best: false,
        coverage_pct: coveragePct,
        compound: surfaceType.charAt(0).toUpperCase() + surfaceType.slice(1).replace("_", " "),
        tyre_age: 0,
        fuel_start_kg: 0,
        fuel_end_kg: 0,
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
        lap_number: runNumber,
        points: downsampleLapTrace(tracePoints, refLen > 8000 ? 1000 : 650),
      });
      fullLaps60Hz.push(full);
    });

    if (bestIdx >= 0) laps[bestIdx].is_best = true;

    const stageFinishedMeta =
      meta["stage_finished"] === "1" || meta["stage_finished"] === "true";
    const lastAttempt = laps[laps.length - 1];
    const fullDistanceCovered = Boolean(
      lastAttempt && !lastAttempt.is_partial && (lastAttempt.coverage_pct ?? 0) >= 98
    );
    const completionStatus = stageFinishedMeta
      ? "Stage Finished (Recorder Detected Finish Stop)"
      : fullDistanceCovered
        ? "Likely Finished (Full Stage Distance Covered; No Explicit Finish Flag in WRC UDP)"
        : "Incomplete / Unfinished Stage Attempt (No Explicit Finish Flag in WRC UDP)";

    const basePayload: Omit<ParsedSessionPayload, "preamble_text"> = {
      sim: "ea_wrc",
      game_display_name: "EA Sports WRC",
      filename: file.name,
      car_id: carName,
      track_raw: stageName,
      track_city: stageName,
      track_length_m: Math.round(stageLengthHint || (laps[0]?.discipline_metrics?.stage_distance_m ?? 0)),
      regulation_year: "",
      discipline: "rally",
      car_class: carClass,
      session_format: "stage",
      surface_type: surfaceType,
      sample_rate_hz: sampleRateHz,
      capabilities: caps,
      session_type: "STAGE",
      session_confidence: meta["stage"] ? "high" : hint ? "medium" : "low",
      session_reason: `EA Sports WRC UDP recorder · ${attempts.length} stage run(s) @ ${sampleRateHz} Hz`,
      game_mode_label: hint ? `${hint.rally}` : "Rally Stage",
      recorded_at: recordedAt,
      weather: surfaceType === "snow" ? "Snow" : surfaceType === "wet_tarmac" ? "Wet" : "Dry",
      track_temp_c: 0,
      air_temp_c: 0,
      best_lap_s: bestIdx >= 0 ? bestTime : null,
      valid_lap_count: laps.filter((l) => l.is_valid).length,
      total_lap_count: laps.length,
      constant_groups: {
        "Session & Rules": {
          "Completion Status": completionStatus,
          "Finish Marker": stageFinishedMeta ? "Observed (recorder)" : "Not Observed",
        },
      },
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
