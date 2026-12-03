import { Hono } from "hono";
import type {
  LapSummary,
  LapTraceBundle,
  ParsedSessionPayload,
  SessionDetail,
  SessionListItem,
  SessionPatch,
} from "../../shared/types";
import { getTraceBundle, putTraceBundle } from "../services/traceStorage";

export const telemetryRoutes = new Hono<{ Bindings: Env }>();

telemetryRoutes.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, sim, game_display_name, filename, car_id, track_raw, track_city,
            track_length_m, regulation_year, session_type, game_mode_label,
            recorded_at, weather, track_temp_c, air_temp_c, best_lap_s,
            valid_lap_count, total_lap_count, user_notes, created_at
     FROM sessions
     ORDER BY recorded_at DESC, created_at DESC
     LIMIT 1000`
  ).all<SessionListItem>();

  return c.json({ sessions: results });
});

telemetryRoutes.get("/filenames", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT filename FROM sessions"
  ).all<{ filename: string }>();

  return c.json({ filenames: results.map((r) => r.filename) });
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

telemetryRoutes.post("/", async (c) => {
  const payload = (await c.req.json()) as ParsedSessionPayload;
  if (!payload || !payload.track_city || !Array.isArray(payload.laps)) {
    return c.json({ error: "Invalid telemetry payload" }, 400);
  }

  // Deduplicate: ignore uploads that are already in the system
  const existing = await c.env.DB.prepare(
    `SELECT id, filename FROM sessions
     WHERE LOWER(filename) = LOWER(?)
       AND (
         recorded_at = ?
         OR (track_city = ? AND total_lap_count = ? AND COALESCE(best_lap_s, -1) = COALESCE(?, -1))
       )
     LIMIT 1`
  )
    .bind(
      payload.filename,
      payload.recorded_at,
      payload.track_city,
      payload.total_lap_count,
      payload.best_lap_s
    )
    .first<{ id: string; filename: string }>();

  if (existing) {
    console.log(
      JSON.stringify({
        event: "session_duplicate_skipped",
        existingId: existing.id,
        filename: payload.filename,
      })
    );
    return c.json({ id: existing.id, status: "duplicate", skipped: true }, 200);
  }

  const sessionId = crypto.randomUUID();
  const r2Key = `traces/${sessionId}.json`;

  // Store gzip-compressed downsampled trace arrays in R2
  await putTraceBundle(c.env.TELEMETRY_BUCKET, r2Key, payload.traces ?? []);

  // Insert session row into D1
  await c.env.DB.prepare(
    `INSERT INTO sessions (
      id, sim, game_display_name, filename, car_id, track_raw, track_city,
      track_length_m, regulation_year, session_type, session_confidence,
      session_reason, game_mode_label, recorded_at, weather, track_temp_c,
      air_temp_c, best_lap_s, valid_lap_count, total_lap_count,
      constant_groups_json, assists_json, setup_json, events_json,
      preamble_text, r2_trace_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
      r2Key
    )
    .run();

  // Batch-insert laps
  if (payload.laps.length > 0) {
    const stmts = payload.laps.map((l) =>
      c.env.DB.prepare(
        `INSERT INTO laps (
          id, session_id, lap_number, lap_time_s, is_valid, is_partial, is_best,
          coverage_pct, compound, tyre_age, fuel_start_kg, fuel_end_kg,
          wear_fl_pct, wear_fr_pct, wear_rl_pct, wear_rr_pct, max_speed_kph,
          avg_tyre_temp_c, max_tyre_temp_c, ers_end_pct, pos_end,
          lockup_events, wheelspin_events, corner_metrics_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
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
        JSON.stringify(l.corner_metrics ?? [])
      )
    );
    await c.env.DB.batch(stmts);
  }

  // Auto-update Driver Profile latest assists & track PB if beaten
  const profileRow = await c.env.DB.prepare(
    "SELECT latest_assists_json, track_pbs_json FROM driver_profile WHERE id = 1"
  ).first<{ latest_assists_json: string; track_pbs_json: string }>();

  if (profileRow) {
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

    await c.env.DB.prepare(
      `UPDATE driver_profile
       SET latest_assists_json = ?, track_pbs_json = ?, updated_at = datetime('now')
       WHERE id = 1`
    )
      .bind(
        JSON.stringify(payload.assists && Object.keys(payload.assists).length > 0 ? payload.assists : JSON.parse(profileRow.latest_assists_json || "{}")),
        JSON.stringify(pbs)
      )
      .run();
  }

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
  if (row?.r2_trace_key) {
    await c.env.TELEMETRY_BUCKET.delete(row.r2_trace_key);
  }
  await c.env.DB.prepare("DELETE FROM laps WHERE session_id = ?").bind(id).run();
  await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
  return c.json({ deleted: true });
});
