import { Hono } from "hono";
import { normalizeUtcTimestamp } from "../../shared/chatState";
import {
  F1_2026_CALENDAR,
  formatSimShortName,
  getAnyTrackReference,
  getDisciplineMechanicsGuide,
} from "../../shared/disciplineReferenceData";
import { cToF, formatLapTime, kgToLbs, kphToMph } from "../../shared/units";
import {
  inferSessionCapabilities,
  type ChatMessage,
  type CornerMetric,
  type GroundingSource,
  type LapDisciplineMetrics,
  type LapInputMetrics,
  type RacingDiscipline,
  type SessionCapabilities,
  type SurfaceType,
} from "../../shared/types";
import {
  callGemini,
  DEFAULT_GEMINI_MODEL,
  GeminiApiError,
  type GeminiMessage,
  normalizeThinkingLevel,
  parseFallbackModels,
} from "../services/gemini";
import {
  createTelemetryToolExecutor,
  TELEMETRY_FUNCTION_DECLARATIONS,
} from "../services/telemetryTools";
import { searchKnowledgeChunks } from "./knowledge";

export const chatRoutes = new Hono<{ Bindings: Env }>();

export function buildGeminiContents(
  rows: ReadonlyArray<{ role: string; content: string }>
): GeminiMessage[] {
  const contents: GeminiMessage[] = [];
  for (const row of rows) {
    const geminiRole: GeminiMessage["role"] = row.role === "assistant" ? "model" : "user";
    const prev = contents[contents.length - 1];
    if (prev && prev.role === geminiRole) {
      prev.parts[0].text = `${prev.parts[0].text}\n\n${row.content}`;
    } else {
      contents.push({
        role: geminiRole,
        parts: [{ text: row.content }],
      });
    }
  }
  return contents;
}

export function buildChannelManifest(caps: SessionCapabilities): string {
  const available: string[] = ["Speed", "Throttle", "Brake", "Steering", "Gear", "RPM", "G-Forces"];
  const unavailable: string[] = [];

  const check = (flag: boolean, label: string) => {
    if (flag) available.push(label);
    else unavailable.push(label);
  };

  check(caps.has_ers, "ERS %");
  check(caps.has_aero_drs, "Active Aero/DRS");
  check(caps.has_overtake, "Overtake Mode");
  check(caps.has_abs_tc_channels, "ABS/TC Interventions");
  check(caps.has_clutch, "Clutch %");
  check(caps.has_handbrake, "Handbrake %");
  check(caps.has_tyre_temps, "Tyre Temps");
  check(caps.has_tyre_pressures, "Tyre Pressures (PSI)");
  check(caps.has_tyre_wear, "Tyre Wear %");
  check(caps.has_brake_temps, "Brake Temps");
  check(caps.has_suspension, "Suspension Travel");
  check(caps.has_slip, "Wheel Slip");
  check(caps.has_yaw, "Yaw / Drift Slip Angle");
  check(caps.has_elevation, "Elevation");
  check(caps.has_fuel, `Fuel (${caps.fuel_unit || "L"})`);
  if (caps.extra_channels && caps.extra_channels.length > 0) {
    available.push(`Extra: ${caps.extra_channels.map((e) => e.label).join(", ")}`);
  }

  return `Available channels: ${available.join(", ")}\nUnavailable channels (DO NOT fabricate values): ${unavailable.join(", ") || "None"}`;
}

chatRoutes.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, role, content, attached_session_id, attached_lap_numbers_json,
            grounding_sources_json, created_at
     FROM chat_messages
     ORDER BY created_at DESC, rowid DESC
     LIMIT 120`
  ).all<Record<string, unknown>>();
  results.reverse();

  const { results: summaries } = await c.env.DB.prepare(
    "SELECT id, summary_text, message_count, created_at FROM memory_summaries ORDER BY created_at ASC"
  ).all<Record<string, unknown>>();

  const messages: ChatMessage[] = results.map((r) => ({
    id: String(r.id),
    role: r.role === "assistant" ? "assistant" : "user",
    content: String(r.content),
    attached_session_id: r.attached_session_id ? String(r.attached_session_id) : null,
    attached_lap_numbers: JSON.parse(String(r.attached_lap_numbers_json || "[]")),
    grounding_sources: JSON.parse(String(r.grounding_sources_json || "[]")),
    created_at: normalizeUtcTimestamp(String(r.created_at)),
  }));

  return c.json({
    messages,
    memory_summary_count: summaries.length,
    server_time: new Date().toISOString(),
  });
});

chatRoutes.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const latest = await c.env.DB.prepare(
    "SELECT id, role FROM chat_messages ORDER BY created_at DESC, rowid DESC LIMIT 1"
  ).first<{ id: string; role: string }>();

  if (!latest || String(latest.id) !== id || String(latest.role) !== "user") {
    return c.json({ deleted: false });
  }

  await c.env.DB.prepare("DELETE FROM chat_messages WHERE id = ?").bind(id).run();
  return c.json({ deleted: true });
});

chatRoutes.post("/", async (c) => {
  const body = (await c.req.json()) as {
    message: string;
    session_id?: string | null;
    lap_numbers?: number[];
  };

  const userText = body.message?.trim();
  if (!userText) {
    return c.json({ error: "Message is required" }, 400);
  }

  const sessionId = body.session_id || null;
  const lapNumbers = Array.isArray(body.lap_numbers) ? body.lap_numbers.slice(0, 3) : [];
  const userMsgId = crypto.randomUUID();
  const userCreatedAt = new Date().toISOString();

  await c.env.DB.prepare(
    `INSERT INTO chat_messages (id, role, content, attached_session_id, attached_lap_numbers_json, created_at)
     VALUES (?, 'user', ?, ?, ?, ?)`
  )
    .bind(userMsgId, userText, sessionId, JSON.stringify(lapNumbers), userCreatedAt)
    .run();

  const apiKey = c.env.GEMINI_API_KEY;
  const model = c.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const summaryModel = c.env.GEMINI_SUMMARY_MODEL?.trim() || model;
  const thinkingLevel = normalizeThinkingLevel(c.env.GEMINI_THINKING_LEVEL, "MEDIUM");
  const fallbackModels = parseFallbackModels(c.env.GEMINI_FALLBACK_MODELS);

  let assistantText = "";
  let allSources: GroundingSource[] = [];
  let assistantMsgId = "";
  let assistantCreatedAt = "";

  try {
    const nameMatch = userText.match(
      /(?:my name is|call me|remember my name(?: is| as)?)\s+([a-zA-Z][a-zA-Z'-]{1,24})\b/i
    );
    if (nameMatch?.[1]) {
      const candidateName = nameMatch[1].trim();
      const skipWords = new Set(["driving", "playing", "trying", "using", "doing", "running", "braking", "losing", "gaining", "new", "here", "ready", "good", "fine", "just", "having", "going", "struggling"]);
      if (!skipWords.has(candidateName.toLowerCase())) {
        const formattedName = candidateName.charAt(0).toUpperCase() + candidateName.slice(1);
        await c.env.DB.prepare(
          "UPDATE driver_profile SET display_name = ?, updated_at = datetime('now') WHERE id = 1 AND display_name = 'Driver'"
        )
          .bind(formattedName)
          .run();
      }
    }

    const groundingSources: GroundingSource[] = [];

    const profileRow = await c.env.DB.prepare("SELECT * FROM driver_profile WHERE id = 1").first<
      Record<string, unknown>
    >();
    const { results: skills } = await c.env.DB.prepare(
      "SELECT title, category, status, discipline, target_assist_or_metric, coach_notes FROM skill_milestones ORDER BY sort_order ASC"
    ).all<Record<string, unknown>>();

    const { results: memories } = await c.env.DB.prepare(
      "SELECT summary_text FROM memory_summaries ORDER BY created_at ASC LIMIT 8"
    ).all<{ summary_text: string }>();

    const { results: recentRows } = await c.env.DB.prepare(
      `SELECT role, content FROM chat_messages
       WHERE is_summarized = 0
       ORDER BY created_at DESC, rowid DESC
       LIMIT 20`
    ).all<{ role: string; content: string }>();
    recentRows.reverse();

    let telemetryContext = "";
    let activeTrackCity = "";
    let activeRegYear = "2026";
    let activeSim = "ea_f1";
    let activeGameDisplay = "EA Sports F1";
    let activeDiscipline: RacingDiscipline = "formula";
    let activeCarClass = "";
    let activeSurface: SurfaceType = "tarmac";
    let activeCaps: SessionCapabilities | null = null;
    const matchedTrackCities = new Set<string>();

    const { results: allSessions } = await c.env.DB.prepare(
      `SELECT id, sim, game_display_name, filename, car_id, track_raw, track_city,
              track_length_m, regulation_year, discipline, car_class, session_format,
              surface_type, sample_rate_hz, capabilities_json, session_type,
              recorded_at, weather, track_temp_c, air_temp_c, best_lap_s,
              valid_lap_count, total_lap_count, user_notes, setup_json, assists_json,
              constant_groups_json, events_json, trace_resolution, r2_trace_key
       FROM sessions
       ORDER BY recorded_at DESC, created_at DESC
       LIMIT 500`
    ).all<Record<string, unknown>>();

    if (allSessions.length > 0) {
      const indexLines = allSessions.map((s) => {
        const note = String(s.user_notes || "").trim();
        const hz = Number(s.sample_rate_hz || 60);
        const resTag = String(s.trace_resolution || "") === "60hz" ? `${hz}Hz` : "650pt";
        const simShort = formatSimShortName(String(s.sim || "ea_f1"), String(s.game_display_name || ""));
        const classStr = s.car_class ? ` ${s.car_class}` : "";
        const isStage = String(s.session_format || "") === "stage";
        return `- [id=${s.id} | ${simShort} | ${resTag}${s.id === sessionId ? " | OPEN IN STUDIO" : ""} | ${String(s.recorded_at).slice(0, 10)}] ${s.track_city} · ${s.session_type}${classStr} · ${s.car_id} | Best ${formatLapTime(s.best_lap_s !== null ? Number(s.best_lap_s) : null)} | ${s.valid_lap_count}/${s.total_lap_count} ${isStage ? "runs" : "laps"} | ${s.weather}${note ? ` | Note: ${note}` : ""} (${s.filename})`;
      });

      const selectedSessions = selectRelevantSessions(allSessions, sessionId, userText, 3);
      const detailBlocks: string[] = [];

      for (const sess of selectedSessions) {
        const sid = String(sess.id);
        const trackCity = String(sess.track_city || "");
        const sim = String(sess.sim || "ea_f1");
        const gameDisplay = String(sess.game_display_name || "EA Sports F1");
        const regYear = String(sess.regulation_year || "2026");
        const discipline = (sess.discipline ? String(sess.discipline) : sim === "ea_f1" ? "formula" : "other") as RacingDiscipline;
        const carClass = sess.car_class ? String(sess.car_class) : "";
        const isStage = String(sess.session_format || "") === "stage";
        const surface = (sess.surface_type ? String(sess.surface_type) : "tarmac") as SurfaceType;
        const hz = Number(sess.sample_rate_hz || 60);
        const resTag = String(sess.trace_resolution || "") === "60hz" ? `${hz}Hz` : "650pt";
        const caps = inferSessionCapabilities({
          sim,
          discipline,
          regulation_year: regYear,
          capabilities: (() => {
            try {
              return JSON.parse(String(sess.capabilities_json || "{}"));
            } catch {
              return undefined;
            }
          })(),
        });

        if (!activeTrackCity) {
          activeTrackCity = trackCity;
          activeRegYear = regYear;
          activeSim = sim;
          activeGameDisplay = gameDisplay;
          activeDiscipline = discipline;
          activeCarClass = carClass;
          activeSurface = surface;
          activeCaps = caps;
        }
        if (trackCity && !isStage) matchedTrackCities.add(trackCity);

        groundingSources.push({
          type: "telemetry",
          title: `${sess.car_id} @ ${trackCity} (${formatSimShortName(sim, gameDisplay)} ${sess.session_type})`,
        });

        const note = String(sess.user_notes || "").trim();
        let autoParams: Record<string, string> = {};
        let sessionRules: Record<string, string> = {};
        try {
          const cg = JSON.parse(String(sess.constant_groups_json || "{}")) as Record<string, Record<string, string>>;
          sessionRules = cg["Session & Rules"] ?? {};
          autoParams = cg["Auto-Discovered Parameters"] ?? {};
        } catch {
          // ignore
        }

        const rulesSummary = [
          sessionRules["Start Grid Position"] ? `Grid ${sessionRules["Start Grid Position"]}` : "",
          sessionRules["Session Length"] ? `Length ${sessionRules["Session Length"]}` : "",
          sessionRules["Starting Compound"] ? `Start Tyre ${sessionRules["Starting Compound"]}` : "",
          sessionRules["ERS Lap Harvest Limit"] ? `ERS Harvest Limit ${sessionRules["ERS Lap Harvest Limit"]}` : "",
        ]
          .filter(Boolean)
          .join(" | ");

        const parts: string[] = [
          `=== SESSION [id=${sid} | ${resTag}]: ${gameDisplay} | ${discipline.toUpperCase()}${carClass ? ` · ${carClass}` : ""} | ${sess.car_id} @ ${trackCity} (${sess.track_length_m}m) | ${sess.session_type}${surface !== "tarmac" ? ` | Surface: ${surface}` : ""}${sid === sessionId ? " [CURRENTLY OPEN]" : ""} ===`,
          `Date: ${sess.recorded_at} | File: ${sess.filename}${note ? ` | User Note: ${note}` : ""}`,
          `Weather: ${sess.weather}${Number(sess.track_temp_c || 0) > 0 ? ` (Track ${cToF(Number(sess.track_temp_c))}°F / Air ${cToF(Number(sess.air_temp_c || 0))}°F)` : ""} | Best: ${formatLapTime(sess.best_lap_s !== null ? Number(sess.best_lap_s) : null)}`,
          buildChannelManifest(caps),
          ...(rulesSummary ? [`Session & Rules: ${rulesSummary}`] : []),
          ...(Object.keys(autoParams).length > 0 ? [`Auto-Discovered Parameters: ${JSON.stringify(autoParams)}`] : []),
          `Setup: ${sess.setup_json}`,
          `Assists: ${sess.assists_json}`,
        ];

        const { results: lapRows } = await c.env.DB.prepare(
          "SELECT * FROM laps WHERE session_id = ? ORDER BY lap_number ASC"
        )
          .bind(sid)
          .all<Record<string, unknown>>();

        if (lapRows.length > 0) {
          parts.push(isStage ? "[STAGE RUN SUMMARY]" : "[LAP-BY-LAP SUMMARY]");
          for (const l of lapRows) {
            const st =
              Number(l.is_partial) === 1
                ? "PARTIAL"
                : Number(l.is_best) === 1
                  ? "BEST"
                  : Number(l.is_valid) === 1
                    ? "VALID"
                    : "INVALID";
            const rowParts: string[] = [
              `${isStage ? "Run" : "Lap"} ${l.lap_number}: ${formatLapTime(Number(l.lap_time_s))} [${st}]`,
            ];
            if (Number(l.pos_end || 0) > 0) rowParts.push(`P${Number(l.pos_end)}`);
            if (l.compound && String(l.compound) !== "Unknown") {
              rowParts.push(`${l.compound}${Number(l.tyre_age || 0) > 0 ? ` (age ${Number(l.tyre_age)})` : ""}`);
            }
            rowParts.push(`Top ${kphToMph(Number(l.max_speed_kph))} mph`);
            if (caps.has_tyre_temps && Number(l.avg_tyre_temp_c) > 0) {
              rowParts.push(`Tyre ${cToF(Number(l.avg_tyre_temp_c))}°F (max ${cToF(Number(l.max_tyre_temp_c))}°F)`);
            }
            if (caps.has_tyre_wear) {
              rowParts.push(`Wear ${l.wear_fl_pct}/${l.wear_fr_pct}/${l.wear_rl_pct}/${l.wear_rr_pct}%`);
            }
            if (caps.has_fuel && Number(l.fuel_end_kg) > 0) {
              rowParts.push(
                caps.fuel_unit === "L"
                  ? `Fuel ${Number(l.fuel_start_kg).toFixed(1)}→${Number(l.fuel_end_kg).toFixed(1)} L`
                  : `Fuel ${kgToLbs(Number(l.fuel_start_kg))}→${kgToLbs(Number(l.fuel_end_kg))} lbs`
              );
            }
            if (caps.has_ers) rowParts.push(`ERS ${l.ers_end_pct}%`);

            try {
              const dm = JSON.parse(String(l.discipline_metrics_json || "{}")) as LapDisciplineMetrics;
              if (caps.has_abs_tc_channels && dm.abs_active_pct !== undefined) rowParts.push(`ABS ${dm.abs_active_pct}%`);
              if (caps.has_abs_tc_channels && dm.tc_active_pct !== undefined) rowParts.push(`TC ${dm.tc_active_pct}%`);
              if (caps.has_tyre_pressures && dm.avg_tyre_psi) rowParts.push(`PSI ${dm.avg_tyre_psi.join("/")}`);
              if (caps.has_brake_temps && dm.max_brake_temp_c) rowParts.push(`MaxBrk ${cToF(dm.max_brake_temp_c)}°F`);
              if (caps.has_handbrake && dm.handbrake_events) rowParts.push(`HB ${dm.handbrake_events}x`);
              if (dm.jump_count) rowParts.push(`Jumps ${dm.jump_count}`);
              if (caps.has_elevation && (dm.elevation_gain_m || dm.elevation_loss_m)) {
                rowParts.push(`Elev +${dm.elevation_gain_m ?? 0}/-${dm.elevation_loss_m ?? 0}m`);
              }
              if (caps.has_yaw && dm.max_slip_angle_deg) rowParts.push(`Slip ${dm.max_slip_angle_deg}°`);
            } catch {
              // ignore
            }

            try {
              const im = JSON.parse(String(l.input_metrics_json || "{}")) as Partial<LapInputMetrics>;
              if ((im.pedal_overlap_ms ?? 0) > 0) rowParts.push(`Overlap ${im.pedal_overlap_ms}ms`);
              if ((im.coast_ms ?? 0) > 0) rowParts.push(`Coast ${im.coast_ms}ms`);
              if (caps.has_aero_drs && (im.aero_open_pct ?? 0) > 0) rowParts.push(`Aero ${im.aero_open_pct}%`);
            } catch {
              // ignore
            }

            parts.push(rowParts.join(" | "));
          }
        }

        let events: Array<{ lap: number; distance_m: number; category: string; message: string }> = [];
        try {
          events = JSON.parse(String(sess.events_json || "[]"));
        } catch {
          events = [];
        }
        if (events.length > 0) {
          parts.push(`[CHRONOLOGICAL EVENTS (${events.length} total)]`);
          for (const ev of events.slice(0, 80)) {
            parts.push(`  [${isStage ? "R" : "L"}${ev.lap} | ${ev.distance_m}m] [${ev.category}] ${ev.message}`);
          }
        }

        if (sid === sessionId && lapRows.length > 0) {
          const chosenLaps =
            lapNumbers.length > 0
              ? lapRows.filter((l) => lapNumbers.includes(Number(l.lap_number)))
              : lapRows.filter((l) => Number(l.is_best) === 1).slice(0, 1);
          const fallbackLaps = chosenLaps.length > 0 ? chosenLaps : lapRows.slice(0, 1);

          parts.push(`[SELECTED / BEST ${isStage ? "RUN" : "LAP"} CORNER SUMMARY]`);
          for (const l of fallbackLaps) {
            const corners = JSON.parse(String(l.corner_metrics_json || "[]")) as CornerMetric[];
            parts.push(`${isStage ? "Run" : "Lap"} ${l.lap_number} (${formatLapTime(Number(l.lap_time_s))}):`);
            for (const cm of corners.slice(0, 40)) {
              const extra: string[] = [];
              if ((cm.entry_overlap_ms ?? 0) > 0 || (cm.exit_overlap_ms ?? 0) > 0) {
                extra.push(`ovlp ${cm.entry_overlap_ms ?? 0}/${cm.exit_overlap_ms ?? 0}ms`);
              }
              if ((cm.coast_ms ?? 0) > 0) extra.push(`coast ${cm.coast_ms}ms`);
              if (cm.abs_triggered) extra.push("ABS");
              if (cm.tc_triggered) extra.push("TC");
              if (cm.handbrake_used) extra.push("HB");
              if (cm.max_slip_angle_deg && cm.max_slip_angle_deg >= 5) extra.push(`slip ${cm.max_slip_angle_deg}°`);
              if (cm.lockup_wheels?.length) extra.push(`lock:${cm.lockup_wheels.join("/")}`);
              if (cm.wheelspin_wheels?.length) extra.push(`spin:${cm.wheelspin_wheels.join("/")}`);
              parts.push(
                `  - ${cm.name} (${cm.apex_dist_m}m): entry ${kphToMph(cm.entry_speed_kph)} mph | brk @ ${
                  cm.brake_start_m !== null ? `${cm.brake_start_m}m` : "none"
                } (${cm.max_brake_pct}%) | apex ${kphToMph(cm.min_speed_kph)} mph (G${cm.min_gear}) | exit ${kphToMph(
                  cm.exit_speed_kph
                )} mph${extra.length ? ` | ${extra.join(", ")}` : ""}`
              );
            }
          }
        }

        detailBlocks.push(parts.join("\n"));
      }

      telemetryContext = [
        `[ALL UPLOADED TELEMETRY SESSIONS INDEX (${allSessions.length} total)]`,
        ...indexLines,
        "",
        `[PRE-EXPANDED TIER-1 CONTEXT FOR ${selectedSessions.length} MATCHED SESSION(S)]`,
        ...detailBlocks,
      ].join("\n");
    }

    const trackRefs: string[] = [];
    for (const city of [...matchedTrackCities].slice(0, 3)) {
      const ref = getAnyTrackReference(city);
      if (ref) {
        groundingSources.push({
          type: "reference",
          title: `Verified Circuit Data: ${ref.circuit_name} (${ref.turns_count} turns)`,
        });
        trackRefs.push(
          [
            `VERIFIED CIRCUIT REFERENCE — ${ref.circuit_name} (${ref.city}, ${ref.country}, ${ref.length_m}m, ${ref.turns_count} turns):`,
            ref.key_characteristics,
            "Verified Turns:",
            ...ref.corners.map(
              (cn) =>
                `  - ${cn.turn}${cn.name ? ` (${cn.name})` : ""} [${cn.direction}, ${cn.type}, ~${Math.round(
                  cn.approx_dist_pct * ref.length_m
                )}m]: ${cn.cue}`
            ),
          ].join("\n")
        );
      }
    }
    const trackRefText = trackRefs.join("\n\n");

    const kbQuery = `${[...matchedTrackCities].join(" ")} ${userText}`.trim();
    const kbHits = await searchKnowledgeChunks(c.env.DB, kbQuery, 4);
    let kbText = "";
    if (kbHits.length > 0) {
      const uniqueTitles = [...new Set(kbHits.map((k) => k.doc_title))];
      for (const t of uniqueTitles) {
        groundingSources.push({ type: "knowledge", title: `Knowledge Library: ${t}` });
      }
      kbText =
        "USER'S KNOWLEDGE LIBRARY EXCERPTS:\n" +
        kbHits.map((k) => `[From: ${k.doc_title}]\n${k.content}`).join("\n---\n");
    }

    const needsCalendar =
      (activeSim === "ea_f1" || /\b(f1|formula 1|madrid|sprint|grand prix)\b/i.test(userText)) &&
      /\b(calendar|schedule|season|round|rounds|next race|tracks? in 2026|2026.*race|madrid|sprint)\b/i.test(
        userText
      );
    if (needsCalendar) {
      groundingSources.push({
        type: "reference",
        title: "Verified 2026 FIA F1 Calendar (24 Rounds)",
      });
    }

    const driverName = String(profileRow?.display_name ?? "Driver");
    const rawPbs = JSON.parse(String(profileRow?.track_pbs_json || "{}")) as Record<
      string,
      { lap_time_s: number; car_id: string }
    >;
    const formattedPbs = Object.entries(rawPbs)
      .map(([k, v]) => `${k}: ${formatLapTime(v.lap_time_s)} (${v.car_id})`)
      .join(" | ");

    const disciplineGuide = getDisciplineMechanicsGuide({
      discipline: activeDiscipline,
      sim: activeSim,
      regulationYear: activeRegYear,
      carClass: activeCarClass || undefined,
      surfaceType: activeSurface,
      gameDisplayName: activeGameDisplay,
    });

    const systemInstruction = `You are **Pit Wall Coach**, the user's personal Multi-Discipline Race Engineer & Sim Racing Coach (Formula, GT/Sportscars, Prototypes, Touring, Rally & future sims).

CORE PERSONALITY & PRINCIPLES:
- Warm, friendly, encouraging, conversational mentor and race engineer.
- ALWAYS remember: the user is doing sim racing as a FUN HOBBY EXERCISE, not pursuing a pro esports career. Keep feedback joyful, motivating, zero-pressure, and actionable (1-3 clear focus items at a time).
- Adapt drills and advice to the active discipline, car class, surface, and actual hardware/assists.
- ${driverName === "Driver" ? "NOTE: The driver's profile name is still the default 'Driver'. Warmly ask what name they'd like you to call them on the pit wall radio!" : `Address the driver naturally as ${driverName} (never call them generic "Driver").`}

DISCIPLINE-SPECIFIC COACHING RULES (CRITICAL):
- **GT3 / GT4 / ACC:** Factory ABS and TC are authentic race tools — NEVER advise turning them off as a "beginner crutch"! Coach on reducing unnecessary ABS/TC intervention % through cleaner trail braking and progressive throttle, plus hot tyre pressures (~26.0–27.0 PSI in ACC dry slicks).
- **Rally / EA Sports WRC:** Controlled **left-foot braking (LFB) overlap** is an *intentional* technique on loose surfaces/crests to settle the nose and keep boost spooled — NEVER scold overlap generically in rally! Distinguish purposeful LFB from clumsy pedal fighting, and focus on handbrake timing, drift slip angle, jumps, and rhythm.
- **Channel Honesty:** Strictly respect each session's \`Available channels\` vs \`Unavailable channels\` manifest. Never fabricate tyre temps/wear for EA Sports WRC UDP or ERS/DRS for GT3/Rally cars.
- **Future Games / 2027+ Seasons:** When coaching an uncatalogued sim or a season newer than 2026 (e.g., F1 27+), rely on the session's actual auto-discovered parameters and \`extra_channels\`, and use live Google Search grounding to check current rules before stating mechanics.

UNITS & TIME FORMATTING (STRICT):
- Use IMPERIAL units everywhere: **mph** for speeds, **°F** for temperatures, **PSI** for tyre pressures, and **lbs** for fuel weight (or note **L** if a GT/MoTeC session logs fuel volume in liters alongside approx lbs if helpful).
- For relative braking/throttle adjustments, use **feet (ft)** (e.g., "brake 10–15 ft earlier") — keep physical on-track markers/boards in **meters (m)**.
- ALWAYS format lap/stage times as **m:ss.xxx** (e.g., \`1:49.415\`). Only use seconds for small time deltas (\`+0.340s\`).

TIERED TELEMETRY TOOLS:
You have full access to ALL uploaded sessions across ALL sims in the Session Index via their exact \`id=<session_id>\`.
1. Tier 1: Check the Session Index & pre-expanded summaries below, or call \`get_session_overview({ session_id })\`.
2. Tier 2: Call \`analyze_session_corners({ session_id, lap_numbers?, corner_query? })\` for corner braking, ABS/TC, handbrake, slip°, overlap, drag, and coasting.
3. Tier 3: Call \`get_telemetry_trace_slice({ session_id, lap_numbers, corner_query })\` for native-rate 1:1 frames (including dynamic \`extra_channels\`).

STANDING ANTI-HALLUCINATION PROTOCOL:
- Prioritize (a) deterministic telemetry & tools, (b) active discipline/track reference, (c) User Knowledge Library, (d) live Google Search grounding.
- Distinguish verified facts from hypotheses ("Hypothesis:" / "Likely cause:") and briefly cite sources checked.

DRIVER PROFILE:
- Name: ${driverName}
- Rig / Hardware: ${profileRow?.rig_notes ?? "Unknown"}
- Goals: ${profileRow?.goals ?? "Fun hobby sim racing"}
- Tone Preference: ${profileRow?.coaching_tone ?? "Friendly, encouraging race engineer"}
- Per-Sim Assists: ${profileRow?.assists_by_sim_json ?? profileRow?.latest_assists_json ?? "{}"}
- Track / Stage PBs: ${formattedPbs || "None yet"}

SKILL PROGRESSION TREE:
${skills
  .filter((s) => {
    const d = String(s.discipline || "universal");
    return d === "universal" || d === activeDiscipline;
  })
  .map(
    (s) =>
      `- [${String(s.status).toUpperCase()}] [${String(s.discipline || "universal").toUpperCase()}] ${s.title} (${s.category}) — target: ${s.target_assist_or_metric}${
        s.coach_notes ? ` | notes: ${s.coach_notes}` : ""
      }`
  )
  .join("\n")}

${memories.length > 0 ? `LONG-TERM MEMORY FROM EARLIER CONVERSATIONS:\n${memories.map((m) => `- ${m.summary_text}`).join("\n")}\n` : ""}
${disciplineGuide}

${activeCaps ? `ACTIVE SESSION CAPABILITIES:\n${buildChannelManifest(activeCaps)}\n` : ""}
${trackRefText}

${needsCalendar ? F1_2026_CALENDAR : ""}

${kbText}

${telemetryContext ? `ATTACHED / LATEST DETERMINISTIC TELEMETRY:\n${telemetryContext}` : "No telemetry session uploaded yet."}`;

    const contents = buildGeminiContents(recentRows);
    let webSources: GroundingSource[] = [];
    let toolSources: GroundingSource[] = [];

    if (!apiKey || apiKey === "your_gemini_api_key_here") {
      assistantText = [
        "I'm **Pit Wall Coach**, connected to your multi-discipline Telemetry Studio and Memory database" +
          (activeTrackCity ? ` — I can see your **${activeTrackCity} (${formatSimShortName(activeSim, activeGameDisplay)})** session` : "") +
          "!",
        "",
        "To activate live AI coaching + Google Search grounding, add your free Gemini API key:",
        "- **Local dev:** Create a `.dev.vars` file in the project root with `GEMINI_API_KEY=your_key` and restart `npm run dev`.",
        "- **Cloudflare deploy:** Run `npx wrangler secret put GEMINI_API_KEY`.",
      ].join("\n");
    } else {
      const result = await callGemini({
        apiKey,
        model,
        fallbackModels,
        systemInstruction,
        contents,
        enableGoogleSearch: true,
        functionDeclarations: TELEMETRY_FUNCTION_DECLARATIONS,
        toolExecutor: createTelemetryToolExecutor(c.env),
        maxToolRounds: 4,
        thinkingLevel,
        maxOutputTokens: 8192,
      });
      assistantText = result.text;
      webSources = result.webSources;
      toolSources = result.toolSources ?? [];
    }

    const dedupedSources: GroundingSource[] = [];
    const seenSourceTitles = new Set<string>();
    for (const src of [...groundingSources, ...toolSources, ...webSources]) {
      const key = `${src.type}:${src.title}:${src.url ?? ""}`;
      if (!seenSourceTitles.has(key)) {
        seenSourceTitles.add(key);
        dedupedSources.push(src);
      }
    }
    allSources = dedupedSources;
    assistantMsgId = crypto.randomUUID();
    assistantCreatedAt = new Date(Math.max(Date.now(), Date.parse(userCreatedAt) + 1)).toISOString();

    await c.env.DB.prepare(
      `INSERT INTO chat_messages (id, role, content, attached_session_id, attached_lap_numbers_json, grounding_sources_json, created_at)
       VALUES (?, 'assistant', ?, ?, ?, ?, ?)`
    )
      .bind(
        assistantMsgId,
        assistantText,
        sessionId,
        JSON.stringify(lapNumbers),
        JSON.stringify(allSources),
        assistantCreatedAt
      )
      .run();
  } catch (err) {
    await c.env.DB.prepare("DELETE FROM chat_messages WHERE id = ?")
      .bind(userMsgId)
      .run()
      .catch(() => {});

    if (err instanceof GeminiApiError) {
      return c.json({ error: err.userMessage, code: err.code, retryable: err.retryable }, err.httpStatus);
    }

    console.error(JSON.stringify({ event: "chat_post_error", error: String(err) }));
    return c.json(
      {
        error: "Something went wrong while generating your coaching reply. Please try again.",
        code: "unknown",
        retryable: true,
      },
      500
    );
  }

  if (apiKey && apiKey !== "your_gemini_api_key_here") {
    try {
      c.executionCtx.waitUntil(
        maybeSummarizeOldMessages(c.env.DB, apiKey, summaryModel, fallbackModels)
      );
    } catch {
      // Outside Worker runtime
    }
  }

  const userMessage: ChatMessage = {
    id: userMsgId,
    role: "user",
    content: userText,
    attached_session_id: sessionId,
    attached_lap_numbers: lapNumbers,
    grounding_sources: [],
    created_at: userCreatedAt,
  };

  const reply: ChatMessage = {
    id: assistantMsgId,
    role: "assistant",
    content: assistantText,
    attached_session_id: sessionId,
    attached_lap_numbers: lapNumbers,
    grounding_sources: allSources,
    created_at: assistantCreatedAt,
  };

  return c.json({ user_message: userMessage, message: reply });
});

async function maybeSummarizeOldMessages(
  db: D1Database,
  apiKey: string,
  model: string,
  fallbackModels: readonly string[]
) {
  try {
    const countRow = await db
      .prepare("SELECT COUNT(*) as cnt FROM chat_messages WHERE is_summarized = 0")
      .first<{ cnt: number }>();
    if (!countRow || countRow.cnt <= 26) return;

    const { results: oldest } = await db
      .prepare(
        `SELECT id, role, content, created_at FROM chat_messages
         WHERE is_summarized = 0
         ORDER BY created_at ASC, rowid ASC
         LIMIT 12`
      )
      .all<{ id: string; role: string; content: string; created_at: string }>();
    if (oldest.length < 10) return;

    const transcript = oldest.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join("\n\n");
    const res = await callGemini({
      apiKey,
      model,
      fallbackModels,
      enableGoogleSearch: false,
      thinkingLevel: "MINIMAL",
      maxOutputTokens: 2048,
      systemInstruction:
        "Summarize the following multi-discipline sim racing coaching excerpt into 3-5 concise bullet points capturing the driver's sims/disciplines, habits, tracks/stages practiced, drills assigned, preferences, and progress. Omit small talk.",
      contents: [{ role: "user", parts: [{ text: transcript }] }],
    });

    await db
      .prepare(
        `INSERT INTO memory_summaries (id, summary_text, message_count, start_created_at, end_created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .bind(crypto.randomUUID(), res.text, oldest.length, oldest[0].created_at, oldest[oldest.length - 1].created_at)
      .run();

    await db.batch(
      oldest.map((m) => db.prepare("UPDATE chat_messages SET is_summarized = 1 WHERE id = ?").bind(m.id))
    );
  } catch (err) {
    console.error(JSON.stringify({ event: "memory_summarize_error", error: String(err) }));
  }
}

export function selectRelevantSessions(
  allSessions: Array<Record<string, unknown>>,
  openSessionId: string | null,
  userText: string,
  maxCount: number
): Array<Record<string, unknown>> {
  const q = userText.toLowerCase();
  const isBroadQuery = /\b(all|compare|comparison|recent|last|history|progress|trend|sessions?|attempts?|best|pb|across|overall|summary)\b/i.test(q);

  const typeMatchesQuery = (sessionType: string): boolean => {
    const st = sessionType.toLowerCase();
    if (st === "gp" && /\b(gp|grand prix|race)\b/.test(q)) return true;
    if (st === "sprint" && /\bsprint\b/.test(q)) return true;
    if (st === "stage" && /\b(stage|rally|wrc)\b/.test(q)) return true;
    if (st.startsWith("q") && /\b(quali|qualifying|q1|q2|q3)\b/.test(q)) return true;
    if (st.startsWith("sq") && /\b(sprint quali|sq1|sq2|sq3)\b/.test(q)) return true;
    if (st.startsWith("fp") && /\b(practice|fp1|fp2|fp3)\b/.test(q)) return true;
    if (st === "time trial" && /\b(time trial|tt|hotlap)\b/.test(q)) return true;
    return q.includes(st);
  };

  const openSession = openSessionId
    ? allSessions.find((s) => String(s.id) === openSessionId) ?? null
    : null;

  const scored = allSessions
    .filter((s) => String(s.id) !== openSessionId)
    .map((s, idx) => {
      let score = 0;
      const city = String(s.track_city || "").toLowerCase();
      const raw = String(s.track_raw || "").toLowerCase();
      const car = String(s.car_id || "").toLowerCase();
      const sim = String(s.sim || "").toLowerCase();
      const game = String(s.game_display_name || "").toLowerCase();
      const disc = String(s.discipline || "").toLowerCase();
      const carClass = String(s.car_class || "").toLowerCase();
      const surface = String(s.surface_type || "").toLowerCase();
      const reg = String(s.regulation_year || "").toLowerCase();
      const stype = String(s.session_type || "");
      const weather = String(s.weather || "").toLowerCase();
      const notes = String(s.user_notes || "").toLowerCase();
      const filename = String(s.filename || "").toLowerCase();

      if (city && q.includes(city)) score += 6;
      else if (raw && raw.split(/[\s_-]+/).some((w) => w.length >= 4 && q.includes(w))) score += 4;
      if (sim && (q.includes(sim) || (sim === "ea_wrc" && /\bwrc\b/.test(q)) || (sim === "ea_f1" && /\bf1\b/.test(q)))) score += 5;
      if (game && q.includes(game.split(" (")[0])) score += 4;
      if (disc && q.includes(disc)) score += 4;
      if (disc === "gt" && /\b(gt3|gt4|acc|sportscar|endurance)\b/.test(q)) score += 4;
      if (disc === "rally" && /\b(rally|wrc|stage|gravel|snow|hairpin|handbrake|drift)\b/.test(q)) score += 4;
      if (carClass && q.includes(carClass)) score += 3;
      if (surface && q.includes(surface.replace("_", " "))) score += 3;
      if (stype && typeMatchesQuery(stype)) score += 4;
      if (reg && q.includes(reg)) score += 2;
      if (car && car.split(/[\s_-]+/).some((w) => w.length >= 3 && q.includes(w))) score += 3;
      if (weather && (q.includes(weather) || (/\b(wet|rain)\b/.test(q) && /wet|rain|storm/.test(weather)))) score += 2;
      if (notes && notes.split(/\s+/).some((w) => w.length >= 3 && q.includes(w))) score += 4;
      if (filename && q.includes(filename)) score += 6;
      if (isBroadQuery) score += Math.max(0.1, 1 - idx * 0.05);

      return { s, score, idx };
    });

  const matched = scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .map((x) => x.s);

  const result: Array<Record<string, unknown>> = [];
  if (openSession) result.push(openSession);

  for (const s of matched) {
    if (result.length >= maxCount) break;
    result.push(s);
  }

  const minFallback = Math.min(3, maxCount, allSessions.length);
  if (result.length < minFallback) {
    for (const s of allSessions) {
      if (result.length >= minFallback) break;
      if (!result.some((r) => String(r.id) === String(s.id))) {
        result.push(s);
      }
    }
  }

  return result;
}
