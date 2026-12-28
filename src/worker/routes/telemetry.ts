import { Hono } from "hono";
import { formatSimShortName } from "../../shared/disciplineReferenceData";
import { resolveBaseSimUiProfile } from "../../shared/simUiConfig";
import {
  inferSessionCapabilities,
  type KnownTelemetryFile,
  type LapDisciplineMetrics,
  type LapInputMetrics,
  type LapSummary,
  type LapTraceBundle,
  type ParsedSessionPayload,
  type RacingDiscipline,
  type SessionCapabilities,
  type SessionDetail,
  type SessionFormat,
  type SessionListItem,
  type SessionPatch,
  type SurfaceType,
  type TrackPbEntry,
  type TraceResolution,
} from "../../shared/types";
import {
  ACC_MIN_LAP_COVERAGE_PCT,
  isPhysicallyPlausibleLapTime,
  isRaceSessionType,
} from "../../telemetry/analysisCore";
import {
  deleteAllSessionTraces,
  deleteFullLapTraces60Hz,
  getTraceBundle,
  putRawGzippedFullLapTrace,
  putTraceBundle,
} from "../services/traceStorage";

export const telemetryRoutes = new Hono<{ Bindings: Env }>();

const LEGACY_FAULT_DAMAGE_RE = /\b(?:DRS|ERS)\s+damage:/i;
function hasLegacyDamageBugEvent(eventsJson: unknown): boolean {
  if (!eventsJson) return false;
  return LEGACY_FAULT_DAMAGE_RE.test(String(eventsJson));
}

function parseJsonObject<T>(raw: unknown): T | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(String(raw)) as T;
    if (!parsed || typeof parsed !== "object" || Object.keys(parsed as object).length === 0) {
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}

function normalizeResolution(raw: unknown): TraceResolution {
  return String(raw || "") === "60hz" ? "60hz" : "adaptive_650";
}

function hydrateSessionCapabilities(row: Record<string, unknown>): SessionCapabilities {
  const parsedCaps = parseJsonObject<Partial<SessionCapabilities>>(row.capabilities_json);
  return inferSessionCapabilities({
    sim: String(row.sim || "ea_f1"),
    filename: row.filename ? String(row.filename) : undefined,
    game_display_name: row.game_display_name ? String(row.game_display_name) : undefined,
    discipline: row.discipline ? String(row.discipline) : undefined,
    regulation_year: row.regulation_year ? String(row.regulation_year) : undefined,
    capabilities: parsedCaps,
  });
}

function buildLapInsertStatements(db: D1Database, sessionId: string, laps: LapSummary[]) {
  return laps.map((l) =>
    db
      .prepare(
        `INSERT INTO laps (
          id, session_id, lap_number, lap_time_s, is_valid, is_partial, is_best,
          coverage_pct, compound, tyre_age, fuel_start_kg, fuel_end_kg,
          wear_fl_pct, wear_fr_pct, wear_rl_pct, wear_rr_pct, max_speed_kph,
          avg_tyre_temp_c, max_tyre_temp_c, ers_end_pct, pos_end,
          lockup_events, wheelspin_events, corner_metrics_json, input_metrics_json,
          discipline_metrics_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        crypto.randomUUID(),
        sessionId,
        l.lap_number,
        l.lap_time_s,
        l.is_valid ? 1 : 0,
        l.is_partial ? 1 : 0,
        l.is_best ? 1 : 0,
        l.coverage_pct,
        l.compound,
        l.tyre_age,
        l.fuel_start_kg,
        l.fuel_end_kg,
        l.wear_fl_pct,
        l.wear_fr_pct,
        l.wear_rl_pct,
        l.wear_rr_pct,
        l.max_speed_kph,
        l.avg_tyre_temp_c,
        l.max_tyre_temp_c,
        l.ers_end_pct,
        l.pos_end,
        l.lockup_events,
        l.wheelspin_events,
        JSON.stringify(l.corner_metrics ?? []),
        JSON.stringify(l.input_metrics ?? {}),
        JSON.stringify(l.discipline_metrics ?? {})
      )
  );
}

telemetryRoutes.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, sim, game_display_name, filename, car_id, track_raw, track_city,
            track_length_m, regulation_year, discipline, car_class, session_format,
            surface_type, sample_rate_hz, capabilities_json, session_type,
            game_mode_label, recorded_at, weather, track_temp_c, air_temp_c,
            best_lap_s, valid_lap_count, total_lap_count, user_notes,
            trace_resolution, source_file_size, created_at
     FROM sessions
     ORDER BY recorded_at DESC, created_at DESC
     LIMIT 1000`
  ).all<Record<string, unknown>>();

  const sessions: SessionListItem[] = results.map((r) => ({
    id: String(r.id),
    sim: String(r.sim || "ea_f1"),
    game_display_name: String(r.game_display_name || "EA Sports F1"),
    filename: String(r.filename),
    car_id: String(r.car_id),
    track_raw: String(r.track_raw),
    track_city: String(r.track_city),
    track_length_m: Number(r.track_length_m),
    regulation_year: String(r.regulation_year),
    discipline: (r.discipline ? String(r.discipline) : r.sim === "ea_f1" ? "formula" : "other") as RacingDiscipline,
    car_class: r.car_class ? String(r.car_class) : undefined,
    session_format: (String(r.session_format || "") === "stage" ? "stage" : "circuit") as SessionFormat,
    surface_type: (r.surface_type ? String(r.surface_type) : "tarmac") as SurfaceType,
    sample_rate_hz: Number(r.sample_rate_hz || 60),
    capabilities: hydrateSessionCapabilities(r),
    session_type: String(r.session_type),
    game_mode_label: String(r.game_mode_label || ""),
    recorded_at: String(r.recorded_at),
    weather: String(r.weather || ""),
    track_temp_c: Number(r.track_temp_c || 0),
    air_temp_c: Number(r.air_temp_c || 0),
    best_lap_s: r.best_lap_s !== null && r.best_lap_s !== undefined ? Number(r.best_lap_s) : null,
    valid_lap_count: Number(r.valid_lap_count || 0),
    total_lap_count: Number(r.total_lap_count || 0),
    user_notes: String(r.user_notes || ""),
    trace_resolution: normalizeResolution(r.trace_resolution),
    source_file_size: Number(r.source_file_size || 0),
    created_at: String(r.created_at),
  }));

  return c.json({ sessions });
});

telemetryRoutes.get("/filenames", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, filename, sim, game_display_name, session_reason,
            capabilities_json, constant_groups_json, session_confidence,
            trace_resolution, source_file_size, total_lap_count, track_length_m,
            events_json
     FROM sessions`
  ).all<{
    id: string;
    filename: string;
    sim?: string;
    game_display_name?: string;
    session_reason?: string;
    capabilities_json?: string | null;
    constant_groups_json?: string | null;
    session_confidence?: string | null;
    trace_resolution?: string;
    source_file_size?: number;
    total_lap_count?: number;
    track_length_m?: number;
    events_json?: string | null;
  }>();

  const brokenPartialSessionIds = new Set<string>();
  try {
    const { results: brokenLapRows } = await c.env.DB.prepare(
      `SELECT DISTINCT l.session_id
       FROM laps l
       JOIN sessions s ON s.id = l.session_id
       WHERE COALESCE(s.session_format, 'circuit') != 'stage'
         AND (
           (
             (s.total_lap_count > 1 OR LOWER(COALESCE(s.sim, 'ea_f1')) IN ('ea_f1', 'acc'))
             AND (l.is_partial = 0 OR l.is_valid = 1 OR l.is_best = 1)
             AND (
               l.coverage_pct < 95
               OR (
                 s.track_length_m > 500
                 AND l.lap_time_s > 0
                 AND ((s.track_length_m * 0.95) / l.lap_time_s) * 3.6 >
                   CASE WHEN LOWER(COALESCE(s.sim, 'ea_f1')) = 'acc' THEN 280 ELSE 350 END
               )
             )
           )
           OR (
             LOWER(COALESCE(s.sim, 'ea_f1')) = 'acc'
             AND s.total_lap_count > 1
             AND s.track_length_m > 100
             AND l.coverage_pct < ${ACC_MIN_LAP_COVERAGE_PCT}
             AND EXISTS (
               SELECT 1 FROM laps l2
               WHERE l2.session_id = s.id AND l2.coverage_pct >= ${ACC_MIN_LAP_COVERAGE_PCT}
             )
           )
         )
       UNION
       SELECT l.session_id
       FROM laps l
       JOIN sessions s ON s.id = l.session_id
       WHERE COALESCE(s.session_format, 'circuit') != 'stage'
         AND LOWER(COALESCE(s.sim, 'ea_f1')) = 'acc'
       GROUP BY l.session_id
       HAVING COUNT(*) > 1 AND (MAX(l.lap_number) - MIN(l.lap_number) + 1) != COUNT(*)`
    ).all<{ session_id: string }>();
    for (const row of brokenLapRows) {
      if (row.session_id) brokenPartialSessionIds.add(String(row.session_id));
    }
  } catch {
    // Ignore if laps query fails on partial schemas/mocks
  }

  const files: KnownTelemetryFile[] = results.map((r) => {
    const reason = String(r.session_reason || "");
    const isMotec = String(r.filename).toLowerCase().endsWith(".ld");
    const hasLdx = isMotec && reason.includes("+ .ldx");
    const hasCapabilities = Boolean(r.capabilities_json && String(r.capabilities_json).trim().length > 2);
    let hasSessionRules = false;
    try {
      const cg = JSON.parse(String(r.constant_groups_json || "{}")) as Record<string, Record<string, string>>;
      hasSessionRules = Boolean(cg["Session & Rules"]?.["Completion Status"]);
    } catch {
      hasSessionRules = false;
    }
    const needsReparse =
      hasLegacyDamageBugEvent(r.events_json) || brokenPartialSessionIds.has(String(r.id));
    return {
      id: String(r.id),
      filename: String(r.filename),
      sim: r.sim ? String(r.sim) : undefined,
      game_display_name: r.game_display_name ? String(r.game_display_name) : undefined,
      trace_resolution: normalizeResolution(r.trace_resolution),
      source_file_size: Number(r.source_file_size || 0),
      total_lap_count: Number(r.total_lap_count || 0),
      track_length_m: Number(r.track_length_m || 0),
      has_capabilities: hasCapabilities,
      has_session_rules: hasSessionRules,
      needs_reparse: needsReparse,
      ...(isMotec ? { companion_count: hasLdx ? 1 : 0 } : {}),
    };
  });

  return c.json({ filenames: files.map((f) => f.filename), files });
});

telemetryRoutes.get("/:id", async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT * FROM sessions WHERE id = ?").bind(id).first<Record<string, unknown>>();
  if (!row) {
    return c.json({ error: "Session not found" }, 404);
  }

  const { results: lapRows } = await c.env.DB.prepare(
    "SELECT * FROM laps WHERE session_id = ? ORDER BY lap_number ASC"
  )
    .bind(id)
    .all<Record<string, unknown>>();

  const laps: LapSummary[] = lapRows.map((l) => ({
    id: String(l.id),
    session_id: String(l.session_id),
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
    corner_metrics: JSON.parse(String(l.corner_metrics_json || "[]")),
    input_metrics: parseJsonObject<LapInputMetrics>(l.input_metrics_json),
    discipline_metrics: parseJsonObject<LapDisciplineMetrics>(l.discipline_metrics_json),
  }));

  let traces: LapTraceBundle[] = [];
  const r2Key = String(row.r2_trace_key || "");
  if (r2Key) {
    traces = await getTraceBundle(c.env.TELEMETRY_BUCKET, r2Key);
  }

  const detail: SessionDetail = {
    id: String(row.id),
    sim: String(row.sim || "ea_f1"),
    game_display_name: String(row.game_display_name || "EA Sports F1"),
    filename: String(row.filename),
    car_id: String(row.car_id),
    track_raw: String(row.track_raw),
    track_city: String(row.track_city),
    track_length_m: Number(row.track_length_m),
    regulation_year: String(row.regulation_year),
    discipline: (row.discipline ? String(row.discipline) : row.sim === "ea_f1" ? "formula" : "other") as RacingDiscipline,
    car_class: row.car_class ? String(row.car_class) : undefined,
    session_format: (String(row.session_format || "") === "stage" ? "stage" : "circuit") as SessionFormat,
    surface_type: (row.surface_type ? String(row.surface_type) : "tarmac") as SurfaceType,
    sample_rate_hz: Number(row.sample_rate_hz || 60),
    capabilities: hydrateSessionCapabilities(row),
    session_type: String(row.session_type),
    session_confidence: String(row.session_confidence),
    session_reason: String(row.session_reason),
    game_mode_label: String(row.game_mode_label),
    recorded_at: String(row.recorded_at),
    weather: String(row.weather),
    track_temp_c: Number(row.track_temp_c),
    air_temp_c: Number(row.air_temp_c),
    best_lap_s: row.best_lap_s !== null ? Number(row.best_lap_s) : null,
    valid_lap_count: Number(row.valid_lap_count),
    total_lap_count: Number(row.total_lap_count),
    user_notes: String(row.user_notes || ""),
    trace_resolution: normalizeResolution(row.trace_resolution),
    source_file_size: Number(row.source_file_size || 0),
    created_at: String(row.created_at),
    constant_groups: JSON.parse(String(row.constant_groups_json || "{}")),
    assists: JSON.parse(String(row.assists_json || "{}")),
    setup: JSON.parse(String(row.setup_json || "{}")),
    events: JSON.parse(String(row.events_json || "[]")),
    preamble_text: String(row.preamble_text || ""),
    laps,
    traces,
  };

  return c.json({ session: detail });
});

export function buildPbKey(payload: {
  sim?: string;
  game_display_name?: string;
  track_city: string;
  regulation_year: string;
  car_class?: string;
}): string {
  const sim = (payload.sim || "ea_f1").toLowerCase();
  if (sim === "ea_f1") {
    return `${payload.track_city} (${payload.regulation_year})`;
  }
  const simShort = formatSimShortName(sim, payload.game_display_name);
  const classSuffix = payload.car_class ? ` (${payload.car_class})` : "";
  return `${simShort} · ${payload.track_city}${classSuffix}`;
}

async function updateProfileStats(
  db: D1Database,
  payload: ParsedSessionPayload,
  sessionId: string
) {
  const profileRow = await db
    .prepare(
      "SELECT latest_assists_json, assists_by_sim_json, track_pbs_json FROM driver_profile WHERE id = 1"
    )
    .first<{
      latest_assists_json: string;
      assists_by_sim_json?: string;
      track_pbs_json: string;
    }>();

  if (!profileRow) return;

  const pbs = JSON.parse(profileRow.track_pbs_json || "{}") as Record<string, TrackPbEntry>;
  const pbKey = buildPbKey(payload);

  const affectedPbKeys = new Set<string>();
  for (const [k, entry] of Object.entries(pbs)) {
    if (
      entry?.session_id === sessionId &&
      (k !== pbKey ||
        payload.best_lap_s === null ||
        payload.best_lap_s === undefined ||
        payload.best_lap_s > entry.lap_time_s)
    ) {
      affectedPbKeys.add(k);
    }
  }

  if (affectedPbKeys.size > 0) {
    const { results: sessionRows } = await db
      .prepare(
        `SELECT id, sim, game_display_name, track_city, regulation_year,
                discipline, car_class, car_id, best_lap_s, recorded_at
         FROM sessions
         WHERE best_lap_s IS NOT NULL AND best_lap_s > 0`
      )
      .all<Record<string, unknown>>();

    const bestByKey = new Map<string, TrackPbEntry>();
    for (const r of sessionRows) {
      if (r.best_lap_s === null || r.best_lap_s === undefined) continue;
      const lapTime = Number(r.best_lap_s);
      if (!Number.isFinite(lapTime) || lapTime <= 0) continue;
      const rSim = r.sim ? String(r.sim) : "ea_f1";
      const rKey = buildPbKey({
        sim: rSim,
        game_display_name: r.game_display_name ? String(r.game_display_name) : undefined,
        track_city: String(r.track_city || ""),
        regulation_year: String(r.regulation_year || ""),
        car_class: r.car_class ? String(r.car_class) : undefined,
      });
      if (!affectedPbKeys.has(rKey)) continue;
      const prev = bestByKey.get(rKey);
      if (!prev || lapTime < prev.lap_time_s) {
        const carClass = r.car_class ? String(r.car_class) : undefined;
        bestByKey.set(rKey, {
          lap_time_s: lapTime,
          car_id: String(r.car_id || ""),
          regulation_year: String(r.regulation_year || ""),
          session_id: String(r.id),
          date: String(r.recorded_at || ""),
          sim: rSim,
          discipline: (r.discipline ? String(r.discipline) : "formula") as RacingDiscipline,
          ...(carClass ? { car_class: carClass } : {}),
        });
      }
    }

    for (const key of affectedPbKeys) {
      const bestEntry = bestByKey.get(key);
      if (bestEntry) {
        pbs[key] = bestEntry;
      } else {
        delete pbs[key];
      }
    }
  }

  if (
    payload.best_lap_s !== null &&
    (!pbs[pbKey] || payload.best_lap_s < pbs[pbKey].lap_time_s)
  ) {
    pbs[pbKey] = {
      lap_time_s: payload.best_lap_s,
      car_id: payload.car_id,
      regulation_year: payload.regulation_year,
      session_id: sessionId,
      date: payload.recorded_at,
      sim: payload.sim || "ea_f1",
      discipline: payload.discipline || "formula",
      ...(payload.car_class ? { car_class: payload.car_class } : {}),
    };
  }

  const assistsBySim = JSON.parse(profileRow.assists_by_sim_json || "{}") as Record<
    string,
    Record<string, string>
  >;
  const simKey = (payload.sim || "ea_f1").toLowerCase();
  const hasAssists = payload.assists && Object.keys(payload.assists).length > 0;
  if (hasAssists) {
    assistsBySim[simKey] = payload.assists;
  }

  const nextLatestAssists =
    hasAssists && simKey === "ea_f1"
      ? payload.assists
      : hasAssists && Object.keys(JSON.parse(profileRow.latest_assists_json || "{}")).length === 0
        ? payload.assists
        : JSON.parse(profileRow.latest_assists_json || "{}");

  await db
    .prepare(
      `UPDATE driver_profile
       SET latest_assists_json = ?, assists_by_sim_json = ?, track_pbs_json = ?, updated_at = datetime('now')
       WHERE id = 1`
    )
    .bind(
      JSON.stringify(nextLatestAssists),
      JSON.stringify(assistsBySim),
      JSON.stringify(pbs)
    )
    .run();
}

telemetryRoutes.post("/", async (c) => {
  const payload = (await c.req.json()) as ParsedSessionPayload;
  if (!payload || !payload.track_city || !Array.isArray(payload.laps)) {
    return c.json({ error: "Invalid telemetry payload" }, 400);
  }

  const sim = payload.sim || "ea_f1";
  const discipline: RacingDiscipline = payload.discipline || (sim === "ea_f1" ? "formula" : "other");
  const sessionFormat: SessionFormat = payload.session_format || "circuit";
  const surfaceType: SurfaceType = payload.surface_type || "tarmac";
  const sampleRateHz = Number(payload.sample_rate_hz || 60);
  const uiProfile = resolveBaseSimUiProfile(
    sim,
    discipline,
    sessionFormat,
    payload.filename,
    payload.game_display_name
  );
  const normalizedRegYear = uiProfile.hasRegulationYear ? payload.regulation_year || "" : "";
  const capabilities = inferSessionCapabilities({
    sim,
    filename: payload.filename,
    game_display_name: payload.game_display_name,
    discipline,
    regulation_year: normalizedRegYear,
    capabilities: payload.capabilities,
  });
  const incomingFileSize = Math.max(0, Math.round(Number(payload.source_file_size || 0)));

  let existing = await c.env.DB.prepare(
    `SELECT id, filename, sim, game_display_name, capabilities_json, constant_groups_json,
            events_json, trace_resolution, source_file_size, total_lap_count,
            track_length_m, valid_lap_count, best_lap_s,
            user_notes, session_confidence, session_reason, session_type, game_mode_label,
            track_city, car_id, regulation_year, discipline, car_class,
            session_format, surface_type, r2_trace_key
     FROM sessions
     WHERE LOWER(filename) = LOWER(?)
       AND (
         recorded_at = ?
         OR track_city = ?
         OR capabilities_json = '{}'
         OR capabilities_json IS NULL
       )
     ORDER BY created_at DESC
     LIMIT 1`
  )
    .bind(payload.filename, payload.recorded_at, payload.track_city)
    .first<Record<string, unknown>>();

  if (!existing && payload.force_reparse) {
    existing = await c.env.DB.prepare(
      `SELECT id, filename, sim, game_display_name, capabilities_json, constant_groups_json,
              events_json, trace_resolution, source_file_size, total_lap_count,
              track_length_m, valid_lap_count, best_lap_s,
              user_notes, session_confidence, session_reason, session_type, game_mode_label,
              track_city, car_id, regulation_year, discipline, car_class,
              session_format, surface_type, r2_trace_key
       FROM sessions
       WHERE LOWER(filename) = LOWER(?)
       ORDER BY created_at DESC
       LIMIT 1`
    )
      .bind(payload.filename)
      .first<Record<string, unknown>>();
  }

  if (existing) {
    const forcedReparse = Boolean(payload.force_reparse);
    const existingRes = normalizeResolution(existing.trace_resolution);
    const existingSize = Number(existing.source_file_size || 0);
    const existingLaps = Number(existing.total_lap_count || 0);
    const existingTrackLen = Number(existing.track_length_m || 0);
    const existingValidLaps = Number(existing.valid_lap_count || 0);
    const existingBestLap =
      existing.best_lap_s !== null && existing.best_lap_s !== undefined
        ? Number(existing.best_lap_s)
        : null;
    const gainedLaps = payload.total_lap_count > existingLaps;
    const gainedTrackLength = existingTrackLen <= 0 && Number(payload.track_length_m || 0) > 0;
    const gainedValidLaps = existingValidLaps === 0 && Number(payload.valid_lap_count || 0) > 0;
    const gainedBestLap =
      existingBestLap === null && payload.best_lap_s !== null && payload.best_lap_s !== undefined;
    const fileGrew = incomingFileSize > 0 && incomingFileSize > existingSize;
    const gainedLdx =
      String(existing.session_reason || "").includes("(no .ldx)") &&
      String(payload.session_reason || "").includes("+ .ldx");
    const existingHasCaps = Boolean(
      existing.capabilities_json && String(existing.capabilities_json).trim().length > 2
    );
    const simChanged = String(existing.sim || "ea_f1") !== sim;
    const legacyNonF1Reparse = !existingHasCaps && sim !== "ea_f1";
    const hasLegacyFaultDamageEvent = hasLegacyDamageBugEvent(existing.events_json);
    const isManual = existing.session_confidence === "manual";
    let existingSessionRules: Record<string, string> = {};
    try {
      const existingCg = JSON.parse(String(existing.constant_groups_json || "{}")) as Record<string, Record<string, string>>;
      existingSessionRules = existingCg["Session & Rules"] ?? {};
    } catch {
      existingSessionRules = {};
    }
    const incomingSessionRules = payload.constant_groups?.["Session & Rules"] ?? {};
    const gainedSessionRules =
      Object.keys(incomingSessionRules).length > 0 &&
      (Object.keys(existingSessionRules).length === 0 ||
        (Boolean(incomingSessionRules["Completion Status"]) && !existingSessionRules["Completion Status"]));
    const autoSessionTypeChanged =
      !isManual &&
      Boolean(payload.session_type) &&
      String(existing.session_type || "").toUpperCase() !== String(payload.session_type || "").toUpperCase();
    let needsUpgrade =
      forcedReparse ||
      existingRes !== "60hz" ||
      gainedLaps ||
      gainedTrackLength ||
      gainedValidLaps ||
      gainedBestLap ||
      fileGrew ||
      gainedLdx ||
      simChanged ||
      legacyNonF1Reparse ||
      autoSessionTypeChanged ||
      gainedSessionRules ||
      hasLegacyFaultDamageEvent;

    if (!needsUpgrade && String(existing.session_format || "circuit") !== "stage") {
      const { results: existingLapRows } = await c.env.DB.prepare(
        "SELECT lap_number, lap_time_s, coverage_pct, is_partial, is_valid, is_best FROM laps WHERE session_id = ?"
      )
        .bind(existing.id)
        .all<Record<string, unknown>>();
      const hasBrokenPartial =
        (existingLapRows.length > 1 || sim === "ea_f1" || sim === "acc") &&
        existingLapRows.some((l) => {
          const markedCompleteOrBest =
            Number(l.is_partial ?? 0) === 0 ||
            Number(l.is_valid ?? 0) === 1 ||
            Number(l.is_best ?? 0) === 1;
          if (!markedCompleteOrBest) return false;
          if (Number(l.coverage_pct ?? 100) < 95) return true;
          const lt = Number(l.lap_time_s ?? 0);
          return existingTrackLen > 500 && lt > 0 && !isPhysicallyPlausibleLapTime(lt, existingTrackLen, sim);
        });
      const hasAccShortStub =
        sim === "acc" &&
        existingLapRows.length > 1 &&
        existingTrackLen > 100 &&
        existingLapRows.some((l) => Number(l.coverage_pct ?? 100) < ACC_MIN_LAP_COVERAGE_PCT) &&
        existingLapRows.some((l) => Number(l.coverage_pct ?? 100) >= ACC_MIN_LAP_COVERAGE_PCT);
      let hasNonContiguousAccLaps = false;
      if (sim === "acc" && existingLapRows.length > 1) {
        const nums = existingLapRows
          .map((l) => Number(l.lap_number))
          .filter((n) => Number.isFinite(n));
        if (nums.length === existingLapRows.length) {
          hasNonContiguousAccLaps = Math.max(...nums) - Math.min(...nums) + 1 !== nums.length;
        }
      }
      if (hasBrokenPartial || hasAccShortStub || hasNonContiguousAccLaps) {
        needsUpgrade = true;
      }
    }

    if (!needsUpgrade) {
      console.log(
        JSON.stringify({
          event: "session_duplicate_skipped",
          existingId: existing.id,
          filename: payload.filename,
        })
      );
      return c.json({ id: existing.id, status: "duplicate", skipped: true }, 200);
    }

    const sessionId = String(existing.id);
    const r2Key = String(existing.r2_trace_key || `traces/${sessionId}.json`);
    const keptSessionType = isManual ? String(existing.session_type || payload.session_type) : payload.session_type;
    const keptGameModeLabel = isManual ? String(existing.game_mode_label || payload.game_mode_label) : payload.game_mode_label;
    const keptConfidence = isManual ? "manual" : payload.session_confidence;
    const keptReason = isManual ? String(existing.session_reason || "Manually edited by user") : payload.session_reason;
    const keptTrackCity = isManual ? String(existing.track_city || payload.track_city) : payload.track_city;
    const keptCarId = isManual ? String(existing.car_id || payload.car_id) : payload.car_id;
    const keptRegYear = uiProfile.hasRegulationYear
      ? isManual
        ? String(existing.regulation_year || normalizedRegYear)
        : normalizedRegYear
      : "";

    let updatedConstantGroups = payload.constant_groups ?? {};
    if (
      isManual &&
      updatedConstantGroups["Session & Rules"] &&
      keptSessionType.toUpperCase() !== String(payload.session_type || "").toUpperCase()
    ) {
      const clonedRules = { ...updatedConstantGroups["Session & Rules"] };
      clonedRules["Session Type"] = `${keptSessionType} (Manual)`;
      const manualIsRace = isRaceSessionType(keptSessionType);
      if (clonedRules["Completion Status"]) {
        const hasCheckered = clonedRules["Checkered Flag"] === "Observed";
        const isDsq = /Disqualified|DSQ/i.test(clonedRules["Completion Status"]);
        if (!manualIsRace) {
          clonedRules["Completion Status"] = isDsq
            ? `Non-Race Session (${keptSessionType}) — Disqualified`
            : hasCheckered
              ? `Non-Race Session (${keptSessionType}) — Session Timer Ended (Checkered Flag Observed; NOT a race finish)`
              : `Non-Race Session (${keptSessionType}) — Practice/Qualifying/Stint Only (NOT a race finish)`;
        } else if (!isDsq) {
          clonedRules["Completion Status"] = hasCheckered
            ? "Race Finished (Checkered Flag Observed)"
            : "Unconfirmed / Likely Incomplete — No Checkered Flag Observed (verify with driver)";
        }
      }
      updatedConstantGroups = { ...updatedConstantGroups, "Session & Rules": clonedRules };
    }

    await deleteFullLapTraces60Hz(c.env.TELEMETRY_BUCKET, sessionId);
    await putTraceBundle(c.env.TELEMETRY_BUCKET, r2Key, payload.traces ?? []);

    await c.env.DB.prepare(
      `UPDATE sessions
       SET sim = ?, game_display_name = ?,
           car_id = ?, track_raw = ?, track_city = ?, track_length_m = ?,
           regulation_year = ?, discipline = ?, car_class = ?, session_format = ?,
           surface_type = ?, sample_rate_hz = ?, capabilities_json = ?,
           session_type = ?, session_confidence = ?, session_reason = ?,
           game_mode_label = ?, weather = ?, track_temp_c = ?, air_temp_c = ?,
           best_lap_s = ?, valid_lap_count = ?, total_lap_count = ?,
           constant_groups_json = ?, assists_json = ?, setup_json = ?,
           events_json = ?, preamble_text = ?, r2_trace_key = ?,
           trace_resolution = 'adaptive_650', source_file_size = ?
       WHERE id = ?`
    )
      .bind(
        sim,
        payload.game_display_name || "EA Sports F1",
        keptCarId,
        payload.track_raw,
        keptTrackCity,
        payload.track_length_m,
        keptRegYear,
        discipline,
        payload.car_class?.trim() || "",
        sessionFormat,
        surfaceType,
        sampleRateHz,
        JSON.stringify(capabilities),
        keptSessionType,
        keptConfidence,
        keptReason,
        keptGameModeLabel,
        payload.weather,
        payload.track_temp_c,
        payload.air_temp_c,
        payload.best_lap_s,
        payload.valid_lap_count,
        payload.total_lap_count,
        JSON.stringify(updatedConstantGroups),
        JSON.stringify(payload.assists ?? {}),
        JSON.stringify(payload.setup ?? {}),
        JSON.stringify(payload.events ?? []),
        payload.preamble_text ?? "",
        r2Key,
        forcedReparse && incomingFileSize > 0
          ? incomingFileSize
          : Math.max(existingSize, incomingFileSize),
        sessionId
      )
      .run();

    await c.env.DB.prepare("DELETE FROM laps WHERE session_id = ?").bind(sessionId).run();
    if (payload.laps.length > 0) {
      await c.env.DB.batch(buildLapInsertStatements(c.env.DB, sessionId, payload.laps));
    }

    await updateProfileStats(
      c.env.DB,
      {
        ...payload,
        sim,
        discipline,
        track_city: keptTrackCity,
        car_id: keptCarId,
        regulation_year: keptRegYear,
      },
      sessionId
    );

    return c.json(
      {
        id: sessionId,
        status: "upgraded",
        upgraded: true,
        gained_laps: gainedLaps,
        ...(forcedReparse ? { reparsed: true } : {}),
      },
      200
    );
  }

  const sessionId = crypto.randomUUID();
  const r2Key = `traces/${sessionId}.json`;

  await putTraceBundle(c.env.TELEMETRY_BUCKET, r2Key, payload.traces ?? []);

  await c.env.DB.prepare(
    `INSERT INTO sessions (
      id, sim, game_display_name, filename, car_id, track_raw, track_city,
      track_length_m, regulation_year, discipline, car_class, session_format,
      surface_type, sample_rate_hz, capabilities_json, session_type,
      session_confidence, session_reason, game_mode_label, recorded_at,
      weather, track_temp_c, air_temp_c, best_lap_s, valid_lap_count,
      total_lap_count, constant_groups_json, assists_json, setup_json,
      events_json, preamble_text, r2_trace_key, trace_resolution, source_file_size
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      sessionId,
      sim,
      payload.game_display_name || "EA Sports F1",
      payload.filename,
      payload.car_id,
      payload.track_raw,
      payload.track_city,
      payload.track_length_m,
      normalizedRegYear,
      discipline,
      payload.car_class?.trim() || "",
      sessionFormat,
      surfaceType,
      sampleRateHz,
      JSON.stringify(capabilities),
      payload.session_type,
      payload.session_confidence,
      payload.session_reason,
      payload.game_mode_label,
      payload.recorded_at,
      payload.weather,
      payload.track_temp_c,
      payload.air_temp_c,
      payload.best_lap_s,
      payload.valid_lap_count,
      payload.total_lap_count,
      JSON.stringify(payload.constant_groups ?? {}),
      JSON.stringify(payload.assists ?? {}),
      JSON.stringify(payload.setup ?? {}),
      JSON.stringify(payload.events ?? []),
      payload.preamble_text ?? "",
      r2Key,
      "adaptive_650",
      incomingFileSize
    )
    .run();

  if (payload.laps.length > 0) {
    await c.env.DB.batch(buildLapInsertStatements(c.env.DB, sessionId, payload.laps));
  }

  await updateProfileStats(
    c.env.DB,
    { ...payload, sim, discipline, regulation_year: normalizedRegYear },
    sessionId
  );

  return c.json({ id: sessionId, status: "saved" }, 201);
});

telemetryRoutes.post("/:id/traces-60hz", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT id FROM sessions WHERE id = ?")
    .bind(id)
    .first<{ id: string }>();
  if (!existing) {
    return c.json({ error: "Session not found" }, 404);
  }

  const formData = await c.req.formData();
  const commit = String(formData.get("commit") ?? "") === "true";
  let storedLaps = 0;

  for (const [key, value] of formData.entries()) {
    const m = /^lap_(\d+)$/.exec(key);
    if (!m) continue;
    if (typeof value === "string") continue;
    const lapNumber = Number(m[1]);
    if (!Number.isFinite(lapNumber) || lapNumber < 0) continue;
    const gzBuffer = await value.arrayBuffer();
    await putRawGzippedFullLapTrace(c.env.TELEMETRY_BUCKET, id, lapNumber, gzBuffer);
    storedLaps++;
  }

  if (commit) {
    await c.env.DB.prepare("UPDATE sessions SET trace_resolution = '60hz' WHERE id = ?")
      .bind(id)
      .run();
  }

  return c.json({ ok: true, stored_laps: storedLaps, committed: commit });
});

const VALID_DISCIPLINES = new Set<string>(["formula", "gt", "prototype", "touring", "rally", "road", "other"]);
const VALID_FORMATS = new Set<string>(["circuit", "stage"]);
const VALID_SURFACES = new Set<string>(["tarmac", "wet_tarmac", "gravel", "snow", "mixed"]);

telemetryRoutes.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(
    `SELECT id, sim, game_display_name, filename, discipline,
            session_format, regulation_year, capabilities_json
     FROM sessions WHERE id = ?`
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) {
    return c.json({ error: "Session not found" }, 404);
  }

  const body = (await c.req.json()) as SessionPatch;
  const sets: string[] = [];
  const params: unknown[] = [];

  const oldSim = String(existing.sim || "ea_f1");
  const oldDiscipline = String(existing.discipline || (oldSim === "ea_f1" ? "formula" : "other"));
  const oldFormat = String(existing.session_format || "circuit");
  const oldDisplayName = String(existing.game_display_name || "");
  const oldRegYear = String(existing.regulation_year || "");
  const filename = String(existing.filename || "");

  let nextSim = oldSim;
  let nextDisplayName = oldDisplayName;
  let nextDiscipline = oldDiscipline;
  let nextFormat = oldFormat;
  let nextRegYear = oldRegYear;
  let simChanged = false;
  let disciplineChanged = false;

  if (typeof body.sim === "string" && body.sim.trim()) {
    const cleanSim = body.sim.trim().toLowerCase().slice(0, 48);
    sets.push("sim = ?");
    params.push(cleanSim);
    nextSim = cleanSim;
    simChanged = cleanSim !== oldSim;
  }
  if (typeof body.game_display_name === "string" && body.game_display_name.trim()) {
    const cleanDisplay = body.game_display_name.trim().slice(0, 80);
    sets.push("game_display_name = ?");
    params.push(cleanDisplay);
    nextDisplayName = cleanDisplay;
  }
  if (typeof body.session_type === "string" && body.session_type.trim()) {
    sets.push("session_type = ?", "session_confidence = ?", "session_reason = ?");
    params.push(body.session_type.trim(), "manual", "Manually edited by user");
  }
  if (typeof body.track_city === "string" && body.track_city.trim()) {
    sets.push("track_city = ?");
    params.push(body.track_city.trim());
  }
  if (typeof body.car_id === "string" && body.car_id.trim()) {
    sets.push("car_id = ?");
    params.push(body.car_id.trim());
  }
  if (typeof body.discipline === "string" && VALID_DISCIPLINES.has(body.discipline)) {
    sets.push("discipline = ?");
    params.push(body.discipline);
    nextDiscipline = body.discipline;
    disciplineChanged = body.discipline !== oldDiscipline;
  }
  if (typeof body.car_class === "string") {
    sets.push("car_class = ?");
    params.push(body.car_class.trim());
  }
  if (typeof body.session_format === "string" && VALID_FORMATS.has(body.session_format)) {
    sets.push("session_format = ?");
    params.push(body.session_format);
    nextFormat = body.session_format;
  }
  if (typeof body.surface_type === "string" && VALID_SURFACES.has(body.surface_type)) {
    sets.push("surface_type = ?");
    params.push(body.surface_type);
  }
  if (typeof body.user_notes === "string") {
    sets.push("user_notes = ?");
    params.push(body.user_notes.trim());
  }

  const uiProfile = resolveBaseSimUiProfile(
    nextSim,
    nextDiscipline,
    nextFormat,
    filename,
    nextDisplayName
  );
  if (uiProfile.hasRegulationYear) {
    if (typeof body.regulation_year === "string" && body.regulation_year.trim()) {
      const cleanYear = body.regulation_year.trim().slice(0, 16);
      sets.push("regulation_year = ?");
      params.push(cleanYear);
      nextRegYear = cleanYear;
    }
  } else if (simChanged || disciplineChanged || oldRegYear !== "") {
    sets.push("regulation_year = ?");
    params.push("");
    nextRegYear = "";
  }

  const parsedCaps = parseJsonObject<Partial<SessionCapabilities>>(existing.capabilities_json);
  const existingCapsEmpty = !parsedCaps || Object.keys(parsedCaps).length === 0;
  if (simChanged || disciplineChanged || existingCapsEmpty) {
    const recomputedCaps = inferSessionCapabilities({
      sim: nextSim,
      filename,
      game_display_name: nextDisplayName,
      discipline: nextDiscipline,
      regulation_year: nextRegYear,
      // When sim or discipline changes on a misclassified row, re-infer defaults from scratch
      // rather than keeping stale F1/non-F1 flags from the previous classification.
      capabilities: simChanged || disciplineChanged ? undefined : parsedCaps,
    });
    sets.push("capabilities_json = ?");
    params.push(JSON.stringify(recomputedCaps));
  }

  if (sets.length === 0) {
    return c.json({ error: "No valid fields to update" }, 400);
  }

  params.push(id);
  await c.env.DB.prepare(`UPDATE sessions SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...params)
    .run();

  return c.json({ updated: true });
});

telemetryRoutes.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT r2_trace_key FROM sessions WHERE id = ?")
    .bind(id)
    .first<{ r2_trace_key: string }>();
  await deleteAllSessionTraces(c.env.TELEMETRY_BUCKET, id, row?.r2_trace_key);
  await c.env.DB.prepare("DELETE FROM laps WHERE session_id = ?").bind(id).run();
  await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
  return c.json({ deleted: true });
});
