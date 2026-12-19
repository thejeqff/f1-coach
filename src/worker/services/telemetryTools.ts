import { getTrackReference } from "../../shared/f1ReferenceData";
import type {
  CornerMetric,
  FullLapTrace60Hz,
  GroundingSource,
  LapInputMetrics,
  LapSummary,
  TracePoint,
  TraceResolution,
} from "../../shared/types";
import { cToF, formatLapTime, kgToLbs, kphToMph } from "../../shared/units";
import {
  computeInputMetricsFromTracePoints,
  detectLapCorners,
} from "../../telemetry/srtParser";
import type { GeminiFunctionDeclaration, GeminiToolExecutionResult } from "./gemini";
import { getFullLapTrace60Hz, getTraceBundle } from "./traceStorage";

const MAX_TRACE_FRAMES_PER_LAP = 320;
const MAX_TRACE_LAPS = 3;

const ERS_MODE_SHORT: Record<number, string> = {
  0: "Off",
  1: "Med",
  2: "Hot",
  3: "OT",
};

export const TELEMETRY_FUNCTION_DECLARATIONS: readonly GeminiFunctionDeclaration[] = [
  {
    name: "get_session_overview",
    description:
      "Retrieve full metadata, setup, assists, Session & Rules (grid position, session length, starting compound, ERS harvest limit), complete lap-by-lap table (position, tyre age, 4-wheel wear FL/FR/RL/RR, fuel start->end, temps, ERS, lockups/spin, 60 Hz pedal overlap/brake drag/coast/aero), and full chronological race events for ANY uploaded session_id.",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Exact session UUID from the uploaded telemetry sessions index.",
        },
        lap_start: {
          type: "integer",
          description: "Optional first lap number (inclusive) to narrow very long races.",
        },
        lap_end: {
          type: "integer",
          description: "Optional last lap number (inclusive) to narrow very long races.",
        },
      },
      required: ["session_id"],
    },
  },
  {
    name: "analyze_session_corners",
    description:
      "Analyze deterministic corner braking, apex, exit, trail-braking, entry/exit foot overlap (thr+brk >= 5%), resting brake drag, coasting, heavy-brake steering, FL/FR lockups, RL/RR wheelspin, kerb usage, and stint degradation across ALL laps or targeted laps/corners of ANY session_id.",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Exact session UUID from the uploaded telemetry sessions index.",
        },
        lap_numbers: {
          type: "array",
          items: { type: "integer" },
          description: "Optional list of specific lap numbers to inspect. Omit to scan all valid laps.",
        },
        corner_query: {
          type: "string",
          description: "Optional turn filter such as 'T1', 'Turn 11', 'Tarzan', or 'chicane'. Omit to inspect all corners.",
        },
        include_stint_trend: {
          type: "boolean",
          description: "Include early- vs late-stint pace and tyre wear trend when scanning all laps (default true).",
        },
      },
      required: ["session_id"],
    },
  },
  {
    name: "get_telemetry_trace_slice",
    description:
      "Pull un-downsampled 60 Hz frame-by-frame telemetry (or 650-pt legacy fallback) from R2 for up to 3 laps of ANY session_id, including 0.1%-precision throttle/brake, steering, gear, RPM, ERS & deploy mode, Active Aero/DRS, Overtake, G-forces, 4-wheel slip, 4-wheel tyre temps (°F), and 4-wheel surface/kerb codes. Best scoped to a corner_query or 250-450m range for true 1:1 60 Hz pedal overlap inspection.",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Exact session UUID from the uploaded telemetry sessions index.",
        },
        lap_numbers: {
          type: "array",
          items: { type: "integer" },
          description: "1 to 3 lap numbers to inspect.",
        },
        corner_query: {
          type: "string",
          description: "Optional turn name/number (e.g. 'T1', 'Turn 11', 'Hairpin') to auto-window [start-60m, exit+60m].",
        },
        start_dist_m: {
          type: "number",
          description: "Optional manual start distance in meters along the lap.",
        },
        end_dist_m: {
          type: "number",
          description: "Optional manual end distance in meters along the lap.",
        },
        resolution: {
          type: "string",
          enum: ["raw_60hz", "adaptive"],
          description: "Use 'raw_60hz' (default) for 1:1 frames within the 320-frame/lap guardrail.",
        },
      },
      required: ["session_id", "lap_numbers"],
    },
  },
];

function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
}

function normalizeResolution(raw: unknown): TraceResolution {
  return String(raw || "") === "60hz" ? "60hz" : "adaptive_650";
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function sessionShortLabel(sess: Record<string, unknown>): string {
  return `${sess.track_city || "Unknown"} ${sess.session_type || ""}`.trim();
}

function parseLapNumbers(raw: unknown, maxCount?: number): number[] {
  if (!Array.isArray(raw)) return [];
  const nums = raw
    .map((v) => Math.round(Number(v)))
    .filter((n) => Number.isFinite(n) && n > 0);
  const unique = [...new Set(nums)];
  return maxCount !== undefined ? unique.slice(0, maxCount) : unique;
}

function normalizeCornerQuery(q: string): string {
  return q.trim().toLowerCase().replace(/\bturn\s*/g, "t").replace(/[^a-z0-9]+/g, "");
}

function cornerMatchesQuery(name: string, query: string): boolean {
  const qNorm = normalizeCornerQuery(query);
  if (!qNorm) return true;
  const rawLower = query.trim().toLowerCase();
  const nLower = name.toLowerCase();
  if (nLower.includes(rawLower)) return true;

  // Match exact turn tokens like "T1" against "T1 (Tarzanbocht)" or "T1-T2" without matching "T11"
  const turnToken = /^t(\d+)$/.exec(qNorm);
  if (turnToken) {
    const num = turnToken[1];
    const re = new RegExp(`\\bt${num}\\b`, "i");
    if (re.test(nLower)) return true;
  }
  return normalizeCornerQuery(name).includes(qNorm);
}

function formatLapInputSuffix(im: LapInputMetrics | undefined): string {
  if (!im || Object.keys(im).length === 0) return "";
  const parts: string[] = [];
  if (im.pedal_overlap_ms > 0) {
    parts.push(`ovlp=${im.pedal_overlap_ms}ms(pk ${im.peak_overlap_pct}%,${im.pedal_overlap_events}ev)`);
  }
  if (im.brake_drag_ms > 0) {
    parts.push(`drag=${im.brake_drag_ms}ms(max ${im.brake_drag_max_pct}%)`);
  }
  if (im.coast_ms > 0) {
    parts.push(`coast=${im.coast_ms}ms`);
  }
  if (im.aero_open_pct > 0) parts.push(`aero=${im.aero_open_pct}%`);
  if (im.overtake_used_ms > 0) parts.push(`OT=${im.overtake_used_ms}ms`);
  return parts.length > 0 ? ` | ${parts.join(" ")}` : "";
}

function mapLapRow(l: Record<string, unknown>): LapSummary {
  const parsedIm = safeParseJson<Partial<LapInputMetrics>>(l.input_metrics_json, {});
  return {
    id: String(l.id ?? ""),
    session_id: String(l.session_id ?? ""),
    lap_number: Number(l.lap_number),
    lap_time_s: Number(l.lap_time_s),
    is_valid: Number(l.is_valid) === 1,
    is_partial: Number(l.is_partial) === 1,
    is_best: Number(l.is_best) === 1,
    coverage_pct: Number(l.coverage_pct),
    compound: String(l.compound),
    tyre_age: Number(l.tyre_age),
    fuel_start_kg: Number(l.fuel_start_kg),
    fuel_end_kg: Number(l.fuel_end_kg),
    wear_fl_pct: Number(l.wear_fl_pct),
    wear_fr_pct: Number(l.wear_fr_pct),
    wear_rl_pct: Number(l.wear_rl_pct),
    wear_rr_pct: Number(l.wear_rr_pct),
    max_speed_kph: Number(l.max_speed_kph),
    avg_tyre_temp_c: Number(l.avg_tyre_temp_c),
    max_tyre_temp_c: Number(l.max_tyre_temp_c),
    ers_end_pct: Number(l.ers_end_pct),
    pos_end: Number(l.pos_end),
    lockup_events: Number(l.lockup_events),
    wheelspin_events: Number(l.wheelspin_events),
    corner_metrics: safeParseJson<CornerMetric[]>(l.corner_metrics_json, []),
    input_metrics: Object.keys(parsedIm).length > 0 ? (parsedIm as LapInputMetrics) : undefined,
  };
}

async function handleGetSessionOverview(
  env: Env,
  args: Record<string, unknown>
): Promise<GeminiToolExecutionResult> {
  const sessionId = String(args.session_id || "").trim();
  if (!sessionId) {
    return { response: { error: "session_id is required" } };
  }

  const sess = await env.DB.prepare("SELECT * FROM sessions WHERE id = ?")
    .bind(sessionId)
    .first<Record<string, unknown>>();
  if (!sess) {
    return { response: { error: `Session not found: ${sessionId}` } };
  }

  const { results: lapRows } = await env.DB.prepare(
    "SELECT * FROM laps WHERE session_id = ? ORDER BY lap_number ASC"
  )
    .bind(sessionId)
    .all<Record<string, unknown>>();

  const allLaps = lapRows.map(mapLapRow);
  const lapStart = args.lap_start !== undefined ? Number(args.lap_start) : undefined;
  const lapEnd = args.lap_end !== undefined ? Number(args.lap_end) : undefined;
  const filteredLaps = allLaps.filter((l) => {
    if (lapStart !== undefined && Number.isFinite(lapStart) && l.lap_number < lapStart) return false;
    if (lapEnd !== undefined && Number.isFinite(lapEnd) && l.lap_number > lapEnd) return false;
    return true;
  });

  const constantGroups = safeParseJson<Record<string, Record<string, string>>>(
    sess.constant_groups_json,
    {}
  );
  const events = safeParseJson<Array<{ lap: number; distance_m: number; category: string; message: string }>>(
    sess.events_json,
    []
  );
  const filteredEvents = events.filter((ev) => {
    if (lapStart !== undefined && Number.isFinite(lapStart) && ev.lap < lapStart) return false;
    if (lapEnd !== undefined && Number.isFinite(lapEnd) && ev.lap > lapEnd) return false;
    return true;
  });

  const res = normalizeResolution(sess.trace_resolution);
  const lapLines = filteredLaps.map((l) => {
    const st = l.is_partial ? "PARTIAL" : l.is_best ? "BEST" : l.is_valid ? "VALID" : "INVALID";
    const posStr = l.pos_end > 0 ? `P${l.pos_end}` : "-";
    return `L${l.lap_number} ${formatLapTime(l.lap_time_s)} [${st}] ${posStr} | ${l.compound}(age ${l.tyre_age}) | Wear ${l.wear_fl_pct}/${l.wear_fr_pct}/${l.wear_rl_pct}/${l.wear_rr_pct}% | Fuel ${kgToLbs(l.fuel_start_kg)}->${kgToLbs(l.fuel_end_kg)}lbs | Top ${kphToMph(l.max_speed_kph)}mph | AvgTyre ${cToF(l.avg_tyre_temp_c)}F(max ${cToF(l.max_tyre_temp_c)}F) | ERS ${l.ers_end_pct}% | Lock:${l.lockup_events} Spin:${l.wheelspin_events}${formatLapInputSuffix(l.input_metrics)}`;
  });

  const eventLines = filteredEvents
    .slice(0, 120)
    .map((ev) => `L${ev.lap}@${ev.distance_m}m [${ev.category}] ${ev.message}`);

  const sources: GroundingSource[] = [
    {
      type: "telemetry",
      title: `Session Overview: ${sess.car_id} @ ${sess.track_city} (${sess.regulation_year} ${sess.session_type})`,
    },
  ];

  return {
    sources,
    response: {
      session_id: sessionId,
      trace_resolution: res,
      summary: `${sess.game_display_name} | ${sess.regulation_year} | ${sess.car_id} @ ${sess.track_city} (${sess.track_length_m}m) | ${sess.session_type} | Best ${formatLapTime(sess.best_lap_s !== null ? Number(sess.best_lap_s) : null)} | ${sess.valid_lap_count}/${sess.total_lap_count} valid`,
      date: sess.recorded_at,
      filename: sess.filename,
      user_notes: String(sess.user_notes || ""),
      weather: `${sess.weather} (Track ${cToF(Number(sess.track_temp_c || 0))}°F / Air ${cToF(Number(sess.air_temp_c || 0))}°F)`,
      session_rules: constantGroups["Session & Rules"] ?? {},
      setup: safeParseJson<Record<string, string>>(sess.setup_json, {}),
      assists: safeParseJson<Record<string, string>>(sess.assists_json, {}),
      lap_count_returned: filteredLaps.length,
      laps: lapLines,
      event_count_total: filteredEvents.length,
      events_truncated: filteredEvents.length > 120,
      events: eventLines,
    },
  };
}

async function handleAnalyzeSessionCorners(
  env: Env,
  args: Record<string, unknown>
): Promise<GeminiToolExecutionResult> {
  const sessionId = String(args.session_id || "").trim();
  if (!sessionId) {
    return { response: { error: "session_id is required" } };
  }

  const sess = await env.DB.prepare(
    "SELECT id, car_id, track_city, track_length_m, regulation_year, session_type, trace_resolution, r2_trace_key FROM sessions WHERE id = ?"
  )
    .bind(sessionId)
    .first<Record<string, unknown>>();
  if (!sess) {
    return { response: { error: `Session not found: ${sessionId}` } };
  }

  const { results: lapRows } = await env.DB.prepare(
    "SELECT * FROM laps WHERE session_id = ? ORDER BY lap_number ASC"
  )
    .bind(sessionId)
    .all<Record<string, unknown>>();

  const allLaps = lapRows.map(mapLapRow);
  const res = normalizeResolution(sess.trace_resolution);
  const requestedLaps = parseLapNumbers(args.lap_numbers);
  const cornerQuery = typeof args.corner_query === "string" ? args.corner_query.trim() : "";
  const includeStintTrend = args.include_stint_trend !== false;

  const targetLaps =
    requestedLaps.length > 0
      ? allLaps.filter((l) => requestedLaps.includes(l.lap_number))
      : allLaps.filter((l) => !l.is_partial);

  // Backfill corner/input metrics on the fly from legacy 650-pt R2 traces if a legacy session lacks 60 Hz metrics
  let usedLegacyFallback = false;
  const needsFallback = targetLaps.some(
    (l) => !l.is_partial && (l.corner_metrics.length === 0 || (l.corner_metrics[0] && l.corner_metrics[0].entry_overlap_ms === undefined))
  );
  if (needsFallback && sess.r2_trace_key && res !== "60hz") {
    const bundles = await getTraceBundle(env.TELEMETRY_BUCKET, String(sess.r2_trace_key));
    const bundleMap = new Map(bundles.map((b) => [b.lap_number, b.points]));
    const trackLen = Number(sess.track_length_m || 0);
    const city = String(sess.track_city || "");
    for (const l of targetLaps) {
      const pts = bundleMap.get(l.lap_number);
      if (!pts || pts.length < 25) continue;
      if (l.corner_metrics.length === 0 || l.corner_metrics[0].entry_overlap_ms === undefined) {
        l.corner_metrics = detectLapCorners(pts, trackLen || (pts[pts.length - 1]?.d ?? 0), city);
        usedLegacyFallback = true;
      }
      if (!l.input_metrics) {
        l.input_metrics = computeInputMetricsFromTracePoints(pts);
      }
    }
  }

  const label = sessionShortLabel(sess);
  const scopeDesc =
    requestedLaps.length > 0
      ? `L${requestedLaps.slice(0, 6).join(",")}${requestedLaps.length > 6 ? "…" : ""}`
      : `All ${targetLaps.length} laps`;
  const chipPrefix = res === "60hz" && !usedLegacyFallback ? "60Hz Corner & Pedal Scan" : "Corner & Pedal Scan (650pt)";
  const sources: GroundingSource[] = [
    {
      type: "telemetry",
      title: `${chipPrefix}: ${label} (${scopeDesc}${cornerQuery ? ` · ${cornerQuery}` : ""})`,
    },
  ];

  // Targeted mode: lap-by-lap breakdown when specific lap(s) or corner_query is requested
  if (requestedLaps.length > 0 || cornerQuery) {
    const rows: string[] = [];
    for (const l of targetLaps) {
      const matched = l.corner_metrics.filter((cm) => cornerMatchesQuery(cm.name, cornerQuery));
      for (const cm of matched) {
        const flags: string[] = [];
        if ((cm.entry_overlap_ms ?? 0) > 0) flags.push(`entryOvlp=${cm.entry_overlap_ms}ms`);
        if ((cm.exit_overlap_ms ?? 0) > 0) flags.push(`exitOvlp=${cm.exit_overlap_ms}ms`);
        if ((cm.peak_overlap_pct ?? 0) > 0) flags.push(`pkOvlp=${cm.peak_overlap_pct}%`);
        if ((cm.coast_ms ?? 0) > 0) flags.push(`coast=${cm.coast_ms}ms/${cm.coast_m ?? 0}m`);
        if (cm.trail_brake_dist_m !== null && cm.trail_brake_dist_m !== undefined) {
          flags.push(`trail=${cm.trail_brake_dist_m}m(to ${cm.trail_brake_end_m}m)`);
        }
        if ((cm.steering_at_heavy_brake ?? 0) >= 0.08) {
          flags.push(`brkStr=${cm.steering_at_heavy_brake}`);
        }
        if (cm.lockup_wheels && cm.lockup_wheels.length > 0) flags.push(`LOCK:${cm.lockup_wheels.join("/")}`);
        if (cm.wheelspin_wheels && cm.wheelspin_wheels.length > 0) flags.push(`SPIN:${cm.wheelspin_wheels.join("/")}`);
        if (cm.kerb_used) flags.push("kerb");
        if (cm.off_track) flags.push("OFF_TRACK");

        rows.push(
          `L${l.lap_number} ${cm.name} [${cm.start_dist_m}-${cm.exit_dist_m}m, apex ${cm.apex_dist_m}m] | brk@${
            cm.brake_start_m !== null ? `${cm.brake_start_m}m` : "none"
          }(${cm.max_brake_pct}%) entry=${kphToMph(cm.entry_speed_kph)} apex=${kphToMph(
            cm.min_speed_kph
          )}(G${cm.min_gear}) exit=${kphToMph(cm.exit_speed_kph)}mph thr@${
            cm.throttle_on_m !== null ? `${cm.throttle_on_m}m` : "n/a"
          }${flags.length ? ` | ${flags.join(" ")}` : ""}`
        );
      }
    }

    return {
      sources,
      response: {
        session_id: sessionId,
        source_resolution: res === "60hz" && !usedLegacyFallback ? "60hz" : "adaptive_650",
        mode: "targeted",
        corner_query: cornerQuery || null,
        laps_scanned: targetLaps.map((l) => l.lap_number),
        row_count: rows.length,
        rows: rows.slice(0, 140),
        truncated: rows.length > 140,
      },
    };
  }

  // Whole-race aggregate mode: group corners by name across all full laps
  interface CornerAgg {
    name: string;
    samples: number;
    brakeStarts: number[];
    apexMph: number[];
    exitMph: number[];
    trailDists: number[];
    entryOverlapMs: number[];
    exitOverlapMs: number[];
    worstOverlapMs: number;
    worstOverlapLap: number | null;
    worstOverlapPeakPct: number;
    coastMsTotal: number;
    lockupLaps: number[];
    spinLaps: number[];
    lockupWheels: Set<string>;
    spinWheels: Set<string>;
    offTrackLaps: number[];
    kerbLaps: number;
  }

  const aggs = new Map<string, CornerAgg>();
  for (const l of targetLaps) {
    for (const cm of l.corner_metrics) {
      let a = aggs.get(cm.name);
      if (!a) {
        a = {
          name: cm.name,
          samples: 0,
          brakeStarts: [],
          apexMph: [],
          exitMph: [],
          trailDists: [],
          entryOverlapMs: [],
          exitOverlapMs: [],
          worstOverlapMs: 0,
          worstOverlapLap: null,
          worstOverlapPeakPct: 0,
          coastMsTotal: 0,
          lockupLaps: [],
          spinLaps: [],
          lockupWheels: new Set(),
          spinWheels: new Set(),
          offTrackLaps: [],
          kerbLaps: 0,
        };
        aggs.set(cm.name, a);
      }
      a.samples++;
      if (cm.brake_start_m !== null) a.brakeStarts.push(cm.brake_start_m);
      a.apexMph.push(kphToMph(cm.min_speed_kph));
      a.exitMph.push(kphToMph(cm.exit_speed_kph));
      if (cm.trail_brake_dist_m !== null && cm.trail_brake_dist_m !== undefined) {
        a.trailDists.push(cm.trail_brake_dist_m);
      }
      const entOv = cm.entry_overlap_ms ?? 0;
      const extOv = cm.exit_overlap_ms ?? 0;
      a.entryOverlapMs.push(entOv);
      a.exitOverlapMs.push(extOv);
      if (entOv + extOv > a.worstOverlapMs) {
        a.worstOverlapMs = entOv + extOv;
        a.worstOverlapLap = l.lap_number;
      }
      if ((cm.peak_overlap_pct ?? 0) > a.worstOverlapPeakPct) {
        a.worstOverlapPeakPct = cm.peak_overlap_pct ?? 0;
      }
      a.coastMsTotal += cm.coast_ms ?? 0;
      if (cm.lockup_wheels && cm.lockup_wheels.length > 0) {
        a.lockupLaps.push(l.lap_number);
        cm.lockup_wheels.forEach((w) => a.lockupWheels.add(w));
      }
      if (cm.wheelspin_wheels && cm.wheelspin_wheels.length > 0) {
        a.spinLaps.push(l.lap_number);
        cm.wheelspin_wheels.forEach((w) => a.spinWheels.add(w));
      }
      if (cm.off_track) a.offTrackLaps.push(l.lap_number);
      if (cm.kerb_used) a.kerbLaps++;
    }
  }

  const avg = (arr: number[]) =>
    arr.length > 0 ? round1(arr.reduce((s, v) => s + v, 0) / arr.length) : null;

  const cornerLines = [...aggs.values()].map((a) => {
    const brkRange =
      a.brakeStarts.length > 0
        ? `${Math.min(...a.brakeStarts)}-${Math.max(...a.brakeStarts)}m`
        : "no-brk";
    const apexRange = `${Math.min(...a.apexMph)}-${Math.max(...a.apexMph)}mph`;
    const exitRange = `${Math.min(...a.exitMph)}-${Math.max(...a.exitMph)}mph`;
    const extra: string[] = [];
    if (a.worstOverlapMs > 0) {
      extra.push(
        `ovlp avg=${avg(a.entryOverlapMs)}/${avg(a.exitOverlapMs)}ms(ent/ext) worst=${a.worstOverlapMs}ms@L${a.worstOverlapLap}(pk ${a.worstOverlapPeakPct}%)`
      );
    }
    if (a.coastMsTotal > 0) extra.push(`coastAvg=${Math.round(a.coastMsTotal / a.samples)}ms`);
    if (a.trailDists.length > 0) extra.push(`trailAvg=${avg(a.trailDists)}m`);
    if (a.lockupLaps.length > 0) {
      extra.push(`LOCK(${[...a.lockupWheels].join("/")}) on L${a.lockupLaps.slice(0, 6).join(",")}`);
    }
    if (a.spinLaps.length > 0) {
      extra.push(`SPIN(${[...a.spinWheels].join("/")}) on L${a.spinLaps.slice(0, 6).join(",")}`);
    }
    if (a.offTrackLaps.length > 0) extra.push(`OFF on L${a.offTrackLaps.slice(0, 5).join(",")}`);
    if (a.kerbLaps > 0) extra.push(`kerb=${a.kerbLaps}/${a.samples}`);
    return `${a.name} (${a.samples}L): brk ${brkRange} | apex ${apexRange} | exit ${exitRange}${extra.length ? ` | ${extra.join(" | ")}` : ""}`;
  });

  // Lap-level overlap / brake-drag summary
  const lapPedalSummary = targetLaps
    .filter((l) => l.input_metrics && (l.input_metrics.pedal_overlap_ms > 0 || l.input_metrics.brake_drag_ms > 0))
    .sort((a, b) => (b.input_metrics?.pedal_overlap_ms ?? 0) - (a.input_metrics?.pedal_overlap_ms ?? 0))
    .slice(0, 8)
    .map(
      (l) =>
        `L${l.lap_number}: overlap=${l.input_metrics!.pedal_overlap_ms}ms(${l.input_metrics!.pedal_overlap_events}ev, pk ${l.input_metrics!.peak_overlap_pct}%) drag=${l.input_metrics!.brake_drag_ms}ms(max ${l.input_metrics!.brake_drag_max_pct}%) coast=${l.input_metrics!.coast_ms}ms`
    );

  let stintTrend: Record<string, unknown> | undefined;
  if (includeStintTrend) {
    const valid = targetLaps.filter((l) => l.is_valid && !l.is_partial && l.lap_time_s > 10);
    if (valid.length >= 4) {
      const half = Math.floor(valid.length / 2);
      const early = valid.slice(0, half);
      const late = valid.slice(valid.length - half);
      const earlyAvg = early.reduce((s, l) => s + l.lap_time_s, 0) / early.length;
      const lateAvg = late.reduce((s, l) => s + l.lap_time_s, 0) / late.length;
      const last = valid[valid.length - 1];
      stintTrend = {
        early_laps: `L${early[0].lap_number}-L${early[early.length - 1].lap_number}`,
        early_avg_lap: formatLapTime(earlyAvg),
        late_laps: `L${late[0].lap_number}-L${late[late.length - 1].lap_number}`,
        late_avg_lap: formatLapTime(lateAvg),
        pace_delta_s: `${lateAvg - earlyAvg >= 0 ? "+" : ""}${(lateAvg - earlyAvg).toFixed(3)}s`,
        final_wear_pct: `FL ${last.wear_fl_pct}% / FR ${last.wear_fr_pct}% / RL ${last.wear_rl_pct}% / RR ${last.wear_rr_pct}%`,
      };
    }
  }

  return {
    sources,
    response: {
      session_id: sessionId,
      source_resolution: res === "60hz" && !usedLegacyFallback ? "60hz" : "adaptive_650",
      mode: "whole_race_aggregate",
      laps_analyzed: targetLaps.length,
      worst_overlap_laps: lapPedalSummary,
      ...(stintTrend ? { stint_trend: stintTrend } : {}),
      corners: cornerLines,
      hint: "To inspect raw 60 Hz pedal/steering/slip frames on a specific corner and lap, call get_telemetry_trace_slice with corner_query or start_dist_m/end_dist_m.",
    },
  };
}

interface NormalizedFrame {
  d: number;
  t: number;
  spd: number;
  thr: number;
  brk: number;
  str: number;
  g: number;
  rpm: number;
  ers: number;
  ers_mode: number;
  aero: number;
  ot: number;
  gx: number;
  gy: number;
  slip: [number, number, number, number];
  tyre_t: [number, number, number, number];
  terrain: [number, number, number, number];
}

function fullLapToFramesInWindow(
  full: FullLapTrace60Hz,
  startM: number,
  endM: number
): NormalizedFrame[] {
  const frames: NormalizedFrame[] = [];
  for (let i = 0; i < full.d.length; i++) {
    const d = full.d[i];
    if (d < startM || d > endM) continue;
    frames.push({
      d,
      t: full.t[i],
      spd: full.spd[i],
      thr: full.thr[i],
      brk: full.brk[i],
      str: full.str[i],
      g: full.g[i],
      rpm: full.rpm[i],
      ers: full.ers[i],
      ers_mode: full.ers_mode[i] ?? 0,
      aero: full.aero[i],
      ot: full.ot[i],
      gx: full.gx[i],
      gy: full.gy[i],
      slip: [
        full.slip[0][i] ?? 0,
        full.slip[1][i] ?? 0,
        full.slip[2][i] ?? 0,
        full.slip[3][i] ?? 0,
      ],
      tyre_t: [
        full.tyre_t[0][i] ?? 0,
        full.tyre_t[1][i] ?? 0,
        full.tyre_t[2][i] ?? 0,
        full.tyre_t[3][i] ?? 0,
      ],
      terrain: [
        full.terrain[0][i] ?? 0,
        full.terrain[1][i] ?? 0,
        full.terrain[2][i] ?? 0,
        full.terrain[3][i] ?? 0,
      ],
    });
  }
  return frames;
}

function tracePointsToFramesInWindow(
  points: TracePoint[],
  startM: number,
  endM: number
): NormalizedFrame[] {
  return points
    .filter((p) => p.d >= startM && p.d <= endM)
    .map((p) => ({
      d: p.d,
      t: p.t,
      spd: p.spd,
      thr: p.thr,
      brk: p.brk,
      str: p.str,
      g: p.g,
      rpm: p.rpm,
      ers: p.ers,
      ers_mode: 0,
      aero: p.aero,
      ot: p.ot,
      gx: p.gx,
      gy: p.gy,
      slip: [0, 0, 0, 0],
      tyre_t: [0, 0, 0, 0],
      terrain: [0, 0, 0, 0],
    }));
}

/**
 * Cap overly wide windows to `maxFrames` while ALWAYS preserving:
 * - endpoints
 * - pedal overlap frames (thr >= 5 && brk >= 5)
 * - resting brake-drag frames (thr >= 80 && brk >= 0.5 && brk < 5)
 * - lockup/wheelspin extrema
 * - apex minimum speed frame
 */
function guardFrameBudget(
  frames: NormalizedFrame[],
  maxFrames = MAX_TRACE_FRAMES_PER_LAP
): { frames: NormalizedFrame[]; wasStrided: boolean } {
  const n = frames.length;
  if (n <= maxFrames) return { frames, wasStrided: false };

  const mustKeep = new Set<number>([0, n - 1]);
  let minSpdIdx = 0;
  let maxBrkIdx = 0;
  let maxOverlapIdx = -1;
  let maxOverlapVal = 0;

  for (let i = 0; i < n; i++) {
    const f = frames[i];
    if (f.spd < frames[minSpdIdx].spd) minSpdIdx = i;
    if (f.brk > frames[maxBrkIdx].brk) maxBrkIdx = i;
    if (f.thr >= 5 && f.brk >= 5) {
      const ov = Math.min(f.thr, f.brk);
      if (ov > maxOverlapVal) {
        maxOverlapVal = ov;
        maxOverlapIdx = i;
      }
      if (mustKeep.size < Math.floor(maxFrames * 0.45)) mustKeep.add(i);
    } else if (f.thr >= 80 && f.brk >= 0.5 && f.brk < 5) {
      if (mustKeep.size < Math.floor(maxFrames * 0.5)) mustKeep.add(i);
    } else if (
      (f.brk >= 40 && (f.slip[0] < -0.18 || f.slip[1] < -0.18)) ||
      (f.thr >= 50 && (f.slip[2] > 0.18 || f.slip[3] > 0.18))
    ) {
      if (mustKeep.size < Math.floor(maxFrames * 0.6)) mustKeep.add(i);
    }
  }
  mustKeep.add(minSpdIdx);
  mustKeep.add(maxBrkIdx);
  if (maxOverlapIdx >= 0) mustKeep.add(maxOverlapIdx);

  const remainingSlots = Math.max(0, maxFrames - mustKeep.size);
  if (remainingSlots > 0) {
    const available: number[] = [];
    for (let i = 0; i < n; i++) {
      if (!mustKeep.has(i)) available.push(i);
    }
    if (remainingSlots >= available.length) {
      for (const idx of available) mustKeep.add(idx);
    } else {
      for (let k = 0; k < remainingSlots; k++) {
        const pos = Math.floor((k * (available.length - 1)) / Math.max(1, remainingSlots - 1));
        mustKeep.add(available[pos]);
      }
    }
  }

  const ordered = [...mustKeep].sort((a, b) => a - b).slice(0, maxFrames);
  return { frames: ordered.map((i) => frames[i]), wasStrided: true };
}

function resolveWindow(
  cornerQuery: string,
  startArg: unknown,
  endArg: unknown,
  lapSummary: LapSummary | undefined,
  trackCity: string,
  trackLengthM: number
): { startM: number; endM: number; label: string } {
  if (startArg !== undefined && endArg !== undefined) {
    const s = Math.max(0, Number(startArg));
    const e = Math.max(s + 10, Number(endArg));
    if (Number.isFinite(s) && Number.isFinite(e)) {
      return { startM: Math.round(s), endM: Math.round(e), label: `${Math.round(s)}–${Math.round(e)}m` };
    }
  }

  if (cornerQuery && lapSummary?.corner_metrics.length) {
    const cm = lapSummary.corner_metrics.find((c) => cornerMatchesQuery(c.name, cornerQuery));
    if (cm) {
      const startM = Math.max(0, cm.start_dist_m - 60);
      const endM = trackLengthM > 0 ? Math.min(trackLengthM, cm.exit_dist_m + 60) : cm.exit_dist_m + 60;
      return { startM: Math.round(startM), endM: Math.round(endM), label: `${cm.name} (${Math.round(startM)}–${Math.round(endM)}m)` };
    }
  }

  if (cornerQuery) {
    const ref = getTrackReference(trackCity);
    const refCorner = ref?.corners.find((c) =>
      cornerMatchesQuery(c.name ? `${c.turn} (${c.name})` : c.turn, cornerQuery)
    );
    if (ref && refCorner) {
      const apex = refCorner.approx_dist_pct * (trackLengthM || ref.length_m);
      const startM = Math.max(0, apex - 220);
      const endM = Math.min(trackLengthM || ref.length_m, apex + 220);
      return { startM: Math.round(startM), endM: Math.round(endM), label: `${refCorner.turn} (${Math.round(startM)}–${Math.round(endM)}m)` };
    }
  }

  const endDefault = trackLengthM > 0 ? trackLengthM : 6500;
  return { startM: 0, endM: endDefault, label: `Full lap (0–${endDefault}m)` };
}

function formatTraceCsv(frames: NormalizedFrame[], is60Hz: boolean): string {
  const header = is60Hz
    ? "d_m,t_s,mph,thr_pct,brk_pct,steer,g,rpm,ers_pct,ers_mode,aero,ot,gx,gy,slip_FL/FR/RL/RR,tempF_FL/FR/RL/RR,surf_FL/FR/RL/RR"
    : "d_m,t_s,mph,thr_pct,brk_pct,steer,g,rpm,ers_pct,aero,ot,gx,gy";
  const lines = frames.map((f) => {
    const base = `${f.d},${f.t.toFixed(3)},${kphToMph(f.spd)},${f.thr},${f.brk},${f.str},${f.g},${f.rpm},${f.ers}`;
    if (!is60Hz) {
      return `${base},${f.aero},${f.ot},${f.gx},${f.gy}`;
    }
    const mode = ERS_MODE_SHORT[f.ers_mode] ?? String(f.ers_mode);
    const slip = `${f.slip[0]}/${f.slip[1]}/${f.slip[2]}/${f.slip[3]}`;
    const temps = `${cToF(f.tyre_t[0])}/${cToF(f.tyre_t[1])}/${cToF(f.tyre_t[2])}/${cToF(f.tyre_t[3])}`;
    const surf = `${f.terrain[0]}/${f.terrain[1]}/${f.terrain[2]}/${f.terrain[3]}`;
    return `${base},${mode},${f.aero},${f.ot},${f.gx},${f.gy},${slip},${temps},${surf}`;
  });
  return [header, ...lines].join("\n");
}

async function handleGetTelemetryTraceSlice(
  env: Env,
  args: Record<string, unknown>
): Promise<GeminiToolExecutionResult> {
  const sessionId = String(args.session_id || "").trim();
  const lapNumbers = parseLapNumbers(args.lap_numbers, MAX_TRACE_LAPS);
  if (!sessionId || lapNumbers.length === 0) {
    return { response: { error: "session_id and 1-3 lap_numbers are required" } };
  }

  const sess = await env.DB.prepare(
    "SELECT id, car_id, track_city, track_length_m, regulation_year, session_type, trace_resolution, r2_trace_key FROM sessions WHERE id = ?"
  )
    .bind(sessionId)
    .first<Record<string, unknown>>();
  if (!sess) {
    return { response: { error: `Session not found: ${sessionId}` } };
  }

  const { results: lapRows } = await env.DB.prepare(
    "SELECT * FROM laps WHERE session_id = ? ORDER BY lap_number ASC"
  )
    .bind(sessionId)
    .all<Record<string, unknown>>();
  const lapMap = new Map(lapRows.map((r) => [Number(r.lap_number), mapLapRow(r)]));

  const cornerQuery = typeof args.corner_query === "string" ? args.corner_query.trim() : "";
  const trackCity = String(sess.track_city || "");
  const trackLengthM = Number(sess.track_length_m || 0);
  const prefer60Hz = normalizeResolution(sess.trace_resolution) === "60hz";
  let legacyBundleCache: Awaited<ReturnType<typeof getTraceBundle>> | null = null;
  let used60Hz = false;
  let windowLabel = "";

  const slices: Array<Record<string, unknown>> = [];

  for (const ln of lapNumbers) {
    const lapSummary = lapMap.get(ln);
    const win = resolveWindow(cornerQuery, args.start_dist_m, args.end_dist_m, lapSummary, trackCity, trackLengthM);
    if (!windowLabel) windowLabel = win.label;

    let frames: NormalizedFrame[] = [];
    let sliceIs60Hz = false;

    if (prefer60Hz) {
      const full = await getFullLapTrace60Hz(env.TELEMETRY_BUCKET, sessionId, ln);
      if (full && full.d.length > 0) {
        frames = fullLapToFramesInWindow(full, win.startM, win.endM);
        sliceIs60Hz = true;
        used60Hz = true;
      }
    }

    if (!sliceIs60Hz && sess.r2_trace_key) {
      if (legacyBundleCache === null) {
        legacyBundleCache = await getTraceBundle(env.TELEMETRY_BUCKET, String(sess.r2_trace_key));
      }
      const b = legacyBundleCache.find((x) => x.lap_number === ln);
      if (b && b.points.length > 0) {
        frames = tracePointsToFramesInWindow(b.points, win.startM, win.endM);
      }
    }

    if (frames.length === 0) {
      slices.push({
        lap_number: ln,
        window: win.label,
        error: `No trace samples found for Lap ${ln} in ${win.label}`,
      });
      continue;
    }

    const totalFramesInWindow = frames.length;
    const { frames: returnedFrames, wasStrided } = guardFrameBudget(
      frames,
      args.resolution === "adaptive" ? 200 : MAX_TRACE_FRAMES_PER_LAP
    );

    slices.push({
      lap_number: ln,
      lap_time: lapSummary ? formatLapTime(lapSummary.lap_time_s) : "unknown",
      window: win.label,
      source_resolution: sliceIs60Hz ? "60hz" : "adaptive_650",
      total_frames_in_window: totalFramesInWindow,
      frames_returned: returnedFrames.length,
      was_strided: wasStrided,
      ...(wasStrided
        ? {
            zoom_hint: `Window had ${totalFramesInWindow} native frames (> ${MAX_TRACE_FRAMES_PER_LAP}). Extrema/overlap/lockup frames were preserved. Call get_telemetry_trace_slice again with a narrower start_dist_m/end_dist_m (~250-450m) for exact 1:1 60 Hz frames.`,
          }
        : {}),
      csv: formatTraceCsv(returnedFrames, sliceIs60Hz),
    });
  }

  const label = sessionShortLabel(sess);
  const chipPrefix = used60Hz ? "60Hz Trace" : "Trace (650pt fallback)";
  const sources: GroundingSource[] = [
    {
      type: "telemetry",
      title: `${chipPrefix}: ${label} · L${lapNumbers.join(",")} (${cornerQuery || windowLabel})`,
    },
  ];

  return {
    sources,
    response: {
      session_id: sessionId,
      source_resolution: used60Hz ? "60hz" : "adaptive_650",
      slices,
    },
  };
}

export function createTelemetryToolExecutor(env: Env) {
  return async (call: {
    name: string;
    args?: Record<string, unknown>;
  }): Promise<GeminiToolExecutionResult> => {
    const args = call.args ?? {};
    if (call.name === "get_session_overview") {
      return handleGetSessionOverview(env, args);
    }
    if (call.name === "analyze_session_corners") {
      return handleAnalyzeSessionCorners(env, args);
    }
    if (call.name === "get_telemetry_trace_slice") {
      return handleGetTelemetryTraceSlice(env, args);
    }
    return { response: { error: `Unknown tool: ${call.name}` } };
  };
}
