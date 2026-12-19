import { Hono } from "hono";
import type {
  KnownTelemetryFile,
  LapInputMetrics,
  LapSummary,
  LapTraceBundle,
  ParsedSessionPayload,
  SessionDetail,
  SessionListItem,
  SessionPatch,
  TraceResolution,
} from "../../shared/types";
import {
  deleteAllSessionTraces,
  getTraceBundle,
  putRawGzippedFullLapTrace,
  putTraceBundle,
} from "../services/traceStorage";

export const telemetryRoutes = new Hono<{ Bindings: Env }>();

function parseInputMetrics(raw: unknown): LapInputMetrics | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(String(raw)) as Partial<LapInputMetrics>;
    if (!parsed || typeof parsed !== "object" || Object.keys(parsed).length === 0) {
      return undefined;
    }
    return parsed as LapInputMetrics;
  } catch {
    return undefined;
  }
}

function normalizeResolution(raw: unknown): TraceResolution {
  return String(raw || "") === "60hz" ? "60hz" : "adaptive_650";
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
          lockup_events, wheelspin_events, corner_metrics_json, input_metrics_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        JSON.stringify(l.input_metrics ?? {})
      )
  );
}

telemetryRoutes.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, sim, game_display_name, filename, car_id, track_raw, track_city,
            track_length_m, regulation_year, session_type, game_mode_label,
            recorded_at, weather, track_temp_c, air_temp_c, best_lap_s,
            valid_lap_count, total_lap_count, user_notes, trace_resolution,
            source_file_size, created_at
     FROM sessions
     ORDER BY recorded_at DESC, created_at DESC
     LIMIT 1000`
  ).all<SessionListItem>();

  return c.json({
    sessions: results.map((r) => ({
      ...r,
      trace_resolution: normalizeResolution(r.trace_resolution),
      source_file_size: Number(r.source_file_size || 0),
    })),
  });
});

telemetryRoutes.get("/filenames", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, filename, trace_resolution, source_file_size, total_lap_count
     FROM sessions`
  ).all<{
    id: string;
    filename: string;
    trace_resolution?: string;
    source_file_size?: number;
    total_lap_count?: number;
  }>();

  const files: KnownTelemetryFile[] = results.map((r) => ({
    id: String(r.id),
    filename: String(r.filename),
    trace_resolution: normalizeResolution(r.trace_resolution),
    source_file_size: Number(r.source_file_size || 0),
    total_lap_count: Number(r.total_lap_count || 0),
  }));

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
    input_metrics: parseInputMetrics(l.input_metrics_json),
  }));

  let traces: LapTraceBundle[] = [];
  const r2Key = String(row.r2_trace_key || "");
  if (r2Key) {
    traces = await getTraceBundle(c.env.TELEMETRY_BUCKET, r2Key);
  }

  const detail: SessionDetail = {
    id: String(row.id),
    sim: String(row.sim),
    game_display_name: String(row.game_display_name),
    filename: String(row.filename),
    car_id: String(row.car_id),
    track_raw: String(row.track_raw),
    track_city: String(row.track_city),
    track_length_m: Number(row.track_length_m),
    regulation_year: String(row.regulation_year) as SessionDetail["regulation_year"],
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

async function updateProfileStats(
  db: D1Database,
  payload: ParsedSessionPayload,
  sessionId: string
) {
  const profileRow = await db
    .prepare("SELECT latest_assists_json, track_pbs_json FROM driver_profile WHERE id = 1")
    .first<{ latest_assists_json: string; track_pbs_json: string }>();

  if (!profileRow) return;

  const pbs = JSON.parse(profileRow.track_pbs_json || "{}") as Record<
    string,
    { lap_time_s: number; car_id: string; regulation_year: string; session_id: string; date: string }
  >;
  const pbKey = `${payload.track_city} (${payload.regulation_year})`;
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
    };
  }

  await db
    .prepare(
      `UPDATE driver_profile
       SET latest_assists_json = ?, track_pbs_json = ?, updated_at = datetime('now')
       WHERE id = 1`
    )
    .bind(
      JSON.stringify(
        payload.assists && Object.keys(payload.assists).length > 0
          ? payload.assists
          : JSON.parse(profileRow.latest_assists_json || "{}")
      ),
      JSON.stringify(pbs)
    )
    .run();
}

telemetryRoutes.post("/", async (c) => {
  const payload = (await c.req.json()) as ParsedSessionPayload;
  if (!payload || !payload.track_city || !Array.isArray(payload.laps)) {
    return c.json({ error: "Invalid telemetry payload" }, 400);
  }

  const incomingFileSize = Math.max(0, Math.round(Number(payload.source_file_size || 0)));

  // Look up matching session by filename + recording timestamp (or track city fallback for legacy/renamed timestamps)
  const existing = await c.env.DB.prepare(
    `SELECT id, filename, trace_resolution, source_file_size, total_lap_count,
            user_notes, session_confidence, session_reason, session_type,
            track_city, car_id, regulation_year, r2_trace_key
     FROM sessions
     WHERE LOWER(filename) = LOWER(?)
       AND (
         recorded_at = ?
         OR track_city = ?
       )
     ORDER BY created_at DESC
     LIMIT 1`
  )
    .bind(payload.filename, payload.recorded_at, payload.track_city)
    .first<{
      id: string;
      filename: string;
      trace_resolution?: string;
      source_file_size?: number;
      total_lap_count?: number;
      user_notes?: string;
      session_confidence?: string;
      session_reason?: string;
      session_type?: string;
      track_city?: string;
      car_id?: string;
      regulation_year?: string;
      r2_trace_key?: string;
    }>();

  if (existing) {
    const existingRes = normalizeResolution(existing.trace_resolution);
    const existingSize = Number(existing.source_file_size || 0);
    const existingLaps = Number(existing.total_lap_count || 0);
    const gainedLaps = payload.total_lap_count > existingLaps;
    const fileGrew = incomingFileSize > 0 && incomingFileSize > existingSize;
    const needsUpgrade = existingRes !== "60hz" || gainedLaps || fileGrew;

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

    // In-place upgrade: preserve id, user_notes, created_at, and manual session metadata edits
    const sessionId = existing.id;
    const r2Key = existing.r2_trace_key || `traces/${sessionId}.json`;
    const isManual = existing.session_confidence === "manual";
    const keptSessionType = isManual ? String(existing.session_type || payload.session_type) : payload.session_type;
    const keptConfidence = isManual ? "manual" : payload.session_confidence;
    const keptReason = isManual ? String(existing.session_reason || "Manually edited by user") : payload.session_reason;
    const keptTrackCity = isManual ? String(existing.track_city || payload.track_city) : payload.track_city;
    const keptCarId = isManual ? String(existing.car_id || payload.car_id) : payload.car_id;
    const keptRegYear = isManual ? String(existing.regulation_year || payload.regulation_year) : payload.regulation_year;

    await putTraceBundle(c.env.TELEMETRY_BUCKET, r2Key, payload.traces ?? []);

    await c.env.DB.prepare(
      `UPDATE sessions
       SET car_id = ?, track_raw = ?, track_city = ?, track_length_m = ?,
           regulation_year = ?, session_type = ?, session_confidence = ?,
           session_reason = ?, game_mode_label = ?, weather = ?,
           track_temp_c = ?, air_temp_c = ?, best_lap_s = ?,
           valid_lap_count = ?, total_lap_count = ?,
           constant_groups_json = ?, assists_json = ?, setup_json = ?,
           events_json = ?, preamble_text = ?, r2_trace_key = ?,
           trace_resolution = 'adaptive_650', source_file_size = ?
       WHERE id = ?`
    )
      .bind(
        keptCarId,
        payload.track_raw,
        keptTrackCity,
        payload.track_length_m,
        keptRegYear,
        keptSessionType,
        keptConfidence,
        keptReason,
        payload.game_mode_label,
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
        Math.max(existingSize, incomingFileSize),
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
        track_city: keptTrackCity,
        car_id: keptCarId,
        regulation_year: keptRegYear as ParsedSessionPayload["regulation_year"],
      },
      sessionId
    );

    console.log(
      JSON.stringify({
        event: "session_upgraded",
        sessionId,
        filename: payload.filename,
        gainedLaps,
        previousRes: existingRes,
        laps: payload.laps.length,
      })
    );

    return c.json({ id: sessionId, status: "upgraded", upgraded: true, gained_laps: gainedLaps }, 200);
  }

  const sessionId = crypto.randomUUID();
  const r2Key = `traces/${sessionId}.json`;

  // Store gzip-compressed downsampled trace arrays in R2 for fast Studio charts
  await putTraceBundle(c.env.TELEMETRY_BUCKET, r2Key, payload.traces ?? []);

  // Insert session row into D1 (trace_resolution commits to '60hz' after all per-lap blobs upload)
  await c.env.DB.prepare(
    `INSERT INTO sessions (
      id, sim, game_display_name, filename, car_id, track_raw, track_city,
      track_length_m, regulation_year, session_type, session_confidence,
      session_reason, game_mode_label, recorded_at, weather, track_temp_c,
      air_temp_c, best_lap_s, valid_lap_count, total_lap_count,
      constant_groups_json, assists_json, setup_json, events_json,
      preamble_text, r2_trace_key, trace_resolution, source_file_size
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      sessionId,
      payload.sim || "ea_f1",
      payload.game_display_name || "EA Sports F1 25",
      payload.filename,
      payload.car_id,
      payload.track_raw,
      payload.track_city,
      payload.track_length_m,
      payload.regulation_year,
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

  await updateProfileStats(c.env.DB, payload, sessionId);

  console.log(
    JSON.stringify({
      event: "session_saved",
      sessionId,
      track: payload.track_city,
      reg: payload.regulation_year,
      laps: payload.laps.length,
    })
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

telemetryRoutes.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT id FROM sessions WHERE id = ?")
    .bind(id)
    .first<{ id: string }>();
  if (!existing) {
    return c.json({ error: "Session not found" }, 404);
  }

  const body = (await c.req.json()) as SessionPatch;
  const sets: string[] = [];
  const params: unknown[] = [];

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
  if (body.regulation_year === "2024" || body.regulation_year === "2025" || body.regulation_year === "2026") {
    sets.push("regulation_year = ?");
    params.push(body.regulation_year);
  }
  if (typeof body.user_notes === "string") {
    sets.push("user_notes = ?");
    params.push(body.user_notes.trim());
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
