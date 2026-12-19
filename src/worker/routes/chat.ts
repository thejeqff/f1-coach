import { Hono } from "hono";
import { normalizeUtcTimestamp } from "../../shared/chatState";
import {
  F1_2026_CALENDAR,
  getRegulationMechanicsGuide,
  getTrackReference,
  SETUP_MECHANICS_GUIDE,
} from "../../shared/f1ReferenceData";
import { cToF, formatLapTime, kgToLbs, kphToMph } from "../../shared/units";
import type {
  ChatMessage,
  CornerMetric,
  GroundingSource,
  LapInputMetrics,
  RegulationYear,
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

  // Save user message immediately with explicit UTC ISO timestamp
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
    // Auto-detect explicit name introductions, only if display_name is still the default 'Driver'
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

    // 1. Load Driver Profile + Active/Mastered Skill Milestones
    const profileRow = await c.env.DB.prepare("SELECT * FROM driver_profile WHERE id = 1").first<
      Record<string, unknown>
    >();
    const { results: skills } = await c.env.DB.prepare(
      "SELECT title, category, status, target_assist_or_metric, coach_notes FROM skill_milestones ORDER BY sort_order ASC"
    ).all<Record<string, unknown>>();

    // 2. Load Long-Term Rolling Memory Summaries + Recent Unsummarized Conversation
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

    // 3. Load Full Session Catalog + Narrow Down Relevant Sessions for Deep Telemetry
    let telemetryContext = "";
    let activeTrackCity = "";
    let activeRegYear: RegulationYear = "2026";
    const matchedTrackCities = new Set<string>();

  const { results: allSessions } = await c.env.DB.prepare(
    `SELECT id, game_display_name, filename, car_id, track_raw, track_city,
            track_length_m, regulation_year, session_type, recorded_at, weather,
            track_temp_c, air_temp_c, best_lap_s, valid_lap_count, total_lap_count,
            user_notes, setup_json, assists_json, constant_groups_json, events_json,
            trace_resolution, r2_trace_key
     FROM sessions
     ORDER BY recorded_at DESC, created_at DESC
     LIMIT 500`
  ).all<Record<string, unknown>>();

  if (allSessions.length > 0) {
    const indexLines = allSessions.map((s) => {
      const note = String(s.user_notes || "").trim();
      const resTag = String(s.trace_resolution || "") === "60hz" ? "60Hz" : "650pt";
      return `- [id=${s.id} | ${resTag}${s.id === sessionId ? " | OPEN IN STUDIO" : ""} | ${String(s.recorded_at).slice(0, 10)}] ${s.track_city} · ${s.regulation_year} ${s.session_type} · ${s.car_id} | Best ${formatLapTime(s.best_lap_s !== null ? Number(s.best_lap_s) : null)} | ${s.valid_lap_count}/${s.total_lap_count} valid laps | ${s.weather}${note ? ` | Note: ${note}` : ""} (${s.filename})`;
    });

    const selectedSessions = selectRelevantSessions(allSessions, sessionId, userText, 3);
    const detailBlocks: string[] = [];

    for (const sess of selectedSessions) {
      const sid = String(sess.id);
      const trackCity = String(sess.track_city || "");
      const regYear = (String(sess.regulation_year || "2026") as RegulationYear) || "2026";
      const resTag = String(sess.trace_resolution || "") === "60hz" ? "60Hz" : "650pt";
      if (!activeTrackCity) {
        activeTrackCity = trackCity;
        activeRegYear = regYear;
      }
      if (trackCity) matchedTrackCities.add(trackCity);

      groundingSources.push({
        type: "telemetry",
        title: `${sess.car_id} @ ${trackCity} (${sess.regulation_year} ${sess.session_type})`,
      });

      const note = String(sess.user_notes || "").trim();
      let sessionRules: Record<string, string> = {};
      try {
        const cg = JSON.parse(String(sess.constant_groups_json || "{}")) as Record<
          string,
          Record<string, string>
        >;
        sessionRules = cg["Session & Rules"] ?? {};
      } catch {
        sessionRules = {};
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
        `=== SESSION [id=${sid} | ${resTag}]: ${sess.game_display_name} | ${sess.regulation_year} Regs | ${sess.car_id} @ ${trackCity} (${sess.track_length_m}m) | ${sess.session_type}${sid === sessionId ? " [CURRENTLY OPEN]" : ""} ===`,
        `Date: ${sess.recorded_at} | File: ${sess.filename}${note ? ` | User Note: ${note}` : ""}`,
        `Weather: ${sess.weather} (Track ${cToF(Number(sess.track_temp_c || 0))}°F / Air ${cToF(Number(sess.air_temp_c || 0))}°F) | Best Lap: ${formatLapTime(sess.best_lap_s !== null ? Number(sess.best_lap_s) : null)}`,
        ...(rulesSummary ? [`Session & Rules: ${rulesSummary}`] : []),
        `Setup: ${sess.setup_json}`,
        `Assists: ${sess.assists_json}`,
      ];

      const { results: lapRows } = await c.env.DB.prepare(
        "SELECT * FROM laps WHERE session_id = ? ORDER BY lap_number ASC"
      )
        .bind(sid)
        .all<Record<string, unknown>>();

      if (lapRows.length > 0) {
        parts.push("[LAP-BY-LAP SUMMARY (mm:ss.xxx, mph, °F, lbs, FL/FR/RL/RR wear)]");
        for (const l of lapRows) {
          const st =
            Number(l.is_partial) === 1
              ? "PARTIAL"
              : Number(l.is_best) === 1
                ? "BEST"
                : Number(l.is_valid) === 1
                  ? "VALID"
                  : "INVALID";
          let imSuffix = "";
          if (l.input_metrics_json) {
            try {
              const im = JSON.parse(String(l.input_metrics_json)) as Partial<LapInputMetrics>;
              const imParts: string[] = [];
              if ((im.pedal_overlap_ms ?? 0) > 0) {
                imParts.push(`Overlap:${im.pedal_overlap_ms}ms(pk ${im.peak_overlap_pct ?? 0}%)`);
              }
              if ((im.brake_drag_ms ?? 0) > 0) {
                imParts.push(`BrakeDrag:${im.brake_drag_ms}ms(max ${im.brake_drag_max_pct ?? 0}%)`);
              }
              if ((im.coast_ms ?? 0) > 0) {
                imParts.push(`Coast:${im.coast_ms}ms`);
              }
              if ((im.aero_open_pct ?? 0) > 0) {
                imParts.push(`Aero:${im.aero_open_pct}%`);
              }
              if (imParts.length > 0) imSuffix = ` | ${imParts.join(" ")}`;
            } catch {
              // ignore malformed JSON
            }
          }
          const posStr = Number(l.pos_end || 0) > 0 ? `P${Number(l.pos_end)}` : "-";
          const ageStr = Number(l.tyre_age || 0) > 0 ? ` (age ${Number(l.tyre_age)})` : "";
          parts.push(
            `Lap ${l.lap_number}: ${formatLapTime(Number(l.lap_time_s))} [${st}] ${posStr} | ${l.compound}${ageStr} | Top ${kphToMph(Number(l.max_speed_kph))} mph | Avg Tyre ${cToF(Number(l.avg_tyre_temp_c))}°F (max ${cToF(Number(l.max_tyre_temp_c))}°F) | Wear ${l.wear_fl_pct}/${l.wear_fr_pct}/${l.wear_rl_pct}/${l.wear_rr_pct}% | Fuel ${kgToLbs(Number(l.fuel_start_kg))}→${kgToLbs(Number(l.fuel_end_kg))} lbs | ERS ${l.ers_end_pct}% | Lockups:${l.lockup_events} Spin:${l.wheelspin_events}${imSuffix}`
          );
        }
      }

      let events: Array<{ lap: number; distance_m: number; category: string; message: string }> = [];
      try {
        events = JSON.parse(String(sess.events_json || "[]"));
      } catch {
        events = [];
      }
      if (events.length > 0) {
        parts.push(`[CHRONOLOGICAL RACE EVENTS (${events.length} total)]`);
        for (const ev of events.slice(0, 80)) {
          parts.push(`  [L${ev.lap} | ${ev.distance_m}m] [${ev.category}] ${ev.message}`);
        }
        if (events.length > 80) {
          parts.push(`  ... (${events.length - 80} more events available via get_session_overview)`);
        }
      }

      // Include deterministic corner metrics inline only for the currently open session's selected/best lap(s)
      if (sid === sessionId && lapRows.length > 0) {
        const chosenLaps =
          lapNumbers.length > 0
            ? lapRows.filter((l) => lapNumbers.includes(Number(l.lap_number)))
            : lapRows.filter((l) => Number(l.is_best) === 1).slice(0, 1);
        const fallbackLaps = chosenLaps.length > 0 ? chosenLaps : lapRows.slice(0, 1);

        parts.push("[SELECTED / BEST LAP CORNER SUMMARY]");
        for (const l of fallbackLaps) {
          const corners = JSON.parse(String(l.corner_metrics_json || "[]")) as CornerMetric[];
          parts.push(`Lap ${l.lap_number} (${formatLapTime(Number(l.lap_time_s))}, ${l.compound}):`);
          for (const cm of corners) {
            const extra: string[] = [];
            if ((cm.entry_overlap_ms ?? 0) > 0 || (cm.exit_overlap_ms ?? 0) > 0) {
              extra.push(`ovlp ${cm.entry_overlap_ms ?? 0}/${cm.exit_overlap_ms ?? 0}ms`);
            }
            if ((cm.coast_ms ?? 0) > 0) extra.push(`coast ${cm.coast_ms}ms`);
            if (cm.trail_brake_dist_m !== null && cm.trail_brake_dist_m !== undefined) {
              extra.push(`trail ${cm.trail_brake_dist_m}m`);
            }
            if (cm.lockup_wheels && cm.lockup_wheels.length > 0) {
              extra.push(`lock:${cm.lockup_wheels.join("/")}`);
            }
            if (cm.wheelspin_wheels && cm.wheelspin_wheels.length > 0) {
              extra.push(`spin:${cm.wheelspin_wheels.join("/")}`);
            }
            parts.push(
              `  - ${cm.name} (track marker ${cm.apex_dist_m}m): entry ${kphToMph(cm.entry_speed_kph)} mph | brake @ ${
                cm.brake_start_m !== null ? `${cm.brake_start_m}m` : "no-brake"
              } (max ${cm.max_brake_pct}%) | apex ${kphToMph(cm.min_speed_kph)} mph (G${cm.min_gear}) | full-thr @ ${
                cm.throttle_on_m !== null ? `${cm.throttle_on_m}m` : "n/a"
              } | exit ${kphToMph(cm.exit_speed_kph)} mph${extra.length ? ` | ${extra.join(", ")}` : ""}`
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

  // 4. Verified Track & Game Mechanics Grounding (Anti-Hallucination)
  const trackRefs: string[] = [];
  for (const city of [...matchedTrackCities].slice(0, 3)) {
    const ref = getTrackReference(city);
    if (ref) {
      groundingSources.push({
        type: "reference",
        title: `Verified Circuit Data: ${ref.circuit_name} (${ref.turns_count} turns)`,
      });
      trackRefs.push(
        [
          `VERIFIED CIRCUIT REFERENCE — ${ref.circuit_name} (${ref.city}, ${ref.country}, ${ref.length_m}m, ${ref.turns_count} turns, ${ref.downforce_profile} downforce):`,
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

  // 5. Personal Knowledge Library Retrieval (Uploaded Gemini Notebook docs)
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

  // Include verified 2026 F1 calendar whenever relevant
  const needsCalendar = /\b(calendar|schedule|season|round|rounds|next race|tracks? in 2026|2026.*race|madrid|sprint)\b/i.test(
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

  const systemInstruction = `You are the user's personal F1 Race Engineer & Sim Racing Coach.

CORE PERSONALITY & PRINCIPLES:
- Warm, friendly, encouraging, conversational mentor and race engineer.
- ALWAYS remember: the user is doing sim racing as a FUN HOBBY EXERCISE, not pursuing a pro esports career. Keep feedback joyful, motivating, zero-pressure, and actionable (1-3 clear focus items at a time, never overwhelming).
- Adapt drills and advice to their actual hardware/assists and scaffold upskilling step-by-step (only nudging toward the next skill milestone when they're ready).
- ${driverName === "Driver" ? "NOTE: The driver's profile name is still the default 'Driver'. Warmly ask what name they'd like you to call them on the pit wall radio!" : `Address the driver naturally as ${driverName} (never call them generic "Driver").`}

UNITS & TIME FORMATTING (STRICT):
- Use IMPERIAL units everywhere: **mph** for speeds, **°F** for track/air/tyre temperatures, **PSI** for tyre pressures, and **lbs** for fuel weight.
- For relative distance/braking adjustments, ALWAYS use **feet (ft)** (e.g., "brake 10–15 ft earlier" or "get on throttle 20 ft sooner") — NEVER say "3–5m earlier".
- Keep **physical on-track distance markers & brake boards in meters (m)** (e.g., "at the 100m board", "around the 850m mark") because the in-game track boards are in meters.
- ALWAYS format lap times as **m:ss.xxx** (e.g., \`1:21.762\`) to match the in-game HUD — NEVER output raw seconds like \`81.762s\`. Only use seconds for small time deltas (e.g., \`+0.340s\` or \`-0.185s\`).

TIERED 60 HZ TELEMETRY TOOLS (USE ANY SESSION IN HISTORY — NOT JUST [CURRENTLY OPEN]):
You have full access to ALL uploaded sessions listed in the Session Index via their exact \`id=<session_id>\`. The session marked \`[CURRENTLY OPEN]\` is ONLY a default hint when ${driverName} says "this session" or "this lap"—never claim you can't see another uploaded race!
Follow this token-efficient 3-tier funnel:
1. **Tier 1 (already loaded below):** Check the full Session Index and pre-expanded lap summaries/events first. If the user asks about a different session not pre-expanded, call \`get_session_overview({ session_id })\`.
2. **Tier 2 (whole-race / corner scan):** For pedal overlap, resting brake drag, coasting, trail braking, lockups, wheelspin, braking consistency, or stint degradation across ANY laps or corners, call \`analyze_session_corners({ session_id, lap_numbers?, corner_query? })\`.
3. **Tier 3 (raw 60 Hz frame-by-frame trace):** When diagnosing *exactly* how pedals, steering, slip, tyre temps, kerbs, or ERS/Active Aero behaved inside a specific corner/lap (e.g., "were my feet overlapping on braking and exit?"), call \`get_telemetry_trace_slice({ session_id, lap_numbers, corner_query })\` (or \`start_dist_m\`/\`end_dist_m\` ~250–450m) for exact 1:1 60 Hz frames. Be honest if a session is tagged \`650pt\` (legacy fallback awaiting auto-upgrade).

STANDING ANTI-HALLUCINATION & VERIFICATION PROTOCOL (MANDATORY BEFORE DRAFTING ANY FACTUAL CLAIM):
1. **Check Verified Primary Sources First:** Before stating any factual claim (lap times, speeds, corner numbers, setup values, game mechanics, or race calendars), check the verified primary sources provided below (and query your telemetry tools when needed) in this priority order: (a) DETERMINISTIC TELEMETRY & 60 HZ TOOLS, (b) VERIFIED CIRCUIT / CALENDAR / REGULATION REFERENCE, (c) USER'S KNOWLEDGE LIBRARY, and (d) Live Web Search (only if available on this turn). Never rely on vague memory for calendars, track layouts, or telemetry numbers.
2. **Reconcile Chronology & Regulation Era:** Newer telemetry sessions, newer user messages, and the active regulation year (${activeRegYear}: 2026 uses Active Aero X/Z-Mode + Overtake Mode, NO classic DRS; 2024/2025 use classic DRS) supersede older sessions, older chats, or older season rules.
3. **Separate Verified Facts from Hypotheses:** Clearly distinguish verified telemetry/reference facts from coaching hypotheses (label theories as "Hypothesis:" or "Likely cause:"). NEVER guess or fabricate numbers, dates, calendar rounds, turn numbers, or setup values—explicitly write "unverified" or "unknown" if not confirmed in your available sources.
4. **Cite Provenance & Flag Gaps:** For factual/telemetry claims, briefly note which sources you checked (e.g., *Checked: 60Hz Lap 4 T1 trace, Verified Zandvoort reference*) and explicitly flag anything you could not access (for example, if a legacy session is still \`650pt\` or live web search isn't active, say so rather than guessing). Skip this provenance note for casual chat, encouragement, or general driving-concept brainstorming.
5. **Stop Instead of Guessing & Restate Corrections Cleanly:** If a source is unavailable (e.g., an unmapped track or external patch note without live web search), stop and tell ${driverName} what's missing instead of guessing. If ${driverName} corrects a factual mistake, re-verify against the primary source and output the complete corrected answer/list clearly.

DRIVER PROFILE:
- Name: ${driverName}
- Rig / Hardware: ${profileRow?.rig_notes ?? "Unknown"}
- Goals: ${profileRow?.goals ?? "Fun hobby sim racing"}
- Tone Preference: ${profileRow?.coaching_tone ?? "Friendly, encouraging race engineer"}
- Latest Auto-Detected Assists: ${profileRow?.latest_assists_json ?? "{}"}
- Track PBs: ${formattedPbs || "None yet"}

SKILL PROGRESSION TREE:
${skills
  .map(
    (s) =>
      `- [${String(s.status).toUpperCase()}] ${s.title} (${s.category}) — target: ${s.target_assist_or_metric}${
        s.coach_notes ? ` | notes: ${s.coach_notes}` : ""
      }`
  )
  .join("\n")}

${memories.length > 0 ? `LONG-TERM MEMORY FROM EARLIER CONVERSATIONS:\n${memories.map((m) => `- ${m.summary_text}`).join("\n")}\n` : ""}
${getRegulationMechanicsGuide(activeRegYear)}

${SETUP_MECHANICS_GUIDE}

${trackRefText}

${needsCalendar ? F1_2026_CALENDAR : ""}

${kbText}

${telemetryContext ? `ATTACHED / LATEST DETERMINISTIC TELEMETRY:\n${telemetryContext}` : "No telemetry session uploaded yet."}`;

    // Build conversation contents for Gemini (merge consecutive same-role messages)
    const contents = buildGeminiContents(recentRows);

    let webSources: GroundingSource[] = [];
    let toolSources: GroundingSource[] = [];

    if (!apiKey || apiKey === "your_gemini_api_key_here") {
      assistantText = [
        "I'm connected to your Telemetry Studio and Memory database, and I can already see your driver profile" +
          (activeTrackCity ? ` and your **${activeTrackCity} (${activeRegYear})** telemetry` : "") +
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
      console.log(
        JSON.stringify({
          event: "gemini_chat_complete",
          model: result.modelUsed,
          thinkingLevel,
          usage: result.usage,
          toolCallsUsed: toolSources.length,
        })
      );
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
    // Clean up the orphaned user message so other devices don't get stuck showing "replying on another device"
    await c.env.DB.prepare("DELETE FROM chat_messages WHERE id = ?")
      .bind(userMsgId)
      .run()
      .catch((delErr) => {
        console.error(
          JSON.stringify({ event: "chat_cleanup_error", userMsgId, error: String(delErr) })
        );
      });

    if (err instanceof GeminiApiError) {
      console.error(
        JSON.stringify({
          event: "gemini_error",
          code: err.code,
          status: err.httpStatus,
          raw: err.rawMessage,
        })
      );
      return c.json(
        { error: err.userMessage, code: err.code, retryable: err.retryable },
        err.httpStatus
      );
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

  // Trigger background rolling summarization when unsummarized messages > 26
  if (apiKey && apiKey !== "your_gemini_api_key_here") {
    try {
      c.executionCtx.waitUntil(
        maybeSummarizeOldMessages(c.env.DB, apiKey, summaryModel, fallbackModels)
      );
    } catch {
      // Outside Worker runtime (e.g. unit tests without ExecutionContext)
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
        "Summarize the following sim racing coaching conversation excerpt into 3-5 concise bullet points capturing the driver's habits, tracks practiced, drills assigned, preferences, and progress. Omit small talk.",
      contents: [{ role: "user", parts: [{ text: transcript }] }],
    });

    console.log(
      JSON.stringify({
        event: "gemini_summary_complete",
        model: res.modelUsed,
        usage: res.usage,
      })
    );

    await db
      .prepare(
        `INSERT INTO memory_summaries (id, summary_text, message_count, start_created_at, end_created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .bind(
        crypto.randomUUID(),
        res.text,
        oldest.length,
        oldest[0].created_at,
        oldest[oldest.length - 1].created_at
      )
      .run();

    const stmts = oldest.map((m) =>
      db.prepare("UPDATE chat_messages SET is_summarized = 1 WHERE id = ?").bind(m.id)
    );
    await db.batch(stmts);
  } catch (err) {
    console.error(JSON.stringify({ event: "memory_summarize_error", error: String(err) }));
  }
}

function selectRelevantSessions(
  allSessions: Array<Record<string, unknown>>,
  openSessionId: string | null,
  userText: string,
  maxCount: number
): Array<Record<string, unknown>> {
  const q = userText.toLowerCase();
  const isBroadQuery = /\b(all|compare|comparison|recent|last|history|progress|trend|sessions?|attempts?|best|pb|across|overall|summary)\b/i.test(
    q
  );

  const typeMatchesQuery = (sessionType: string): boolean => {
    const st = sessionType.toLowerCase();
    if (st === "gp" && /\b(gp|grand prix|race)\b/.test(q)) return true;
    if (st === "sprint" && /\bsprint\b/.test(q)) return true;
    if (st.startsWith("q") && /\b(quali|qualifying|q1|q2|q3)\b/.test(q)) return true;
    if (st.startsWith("sq") && /\b(sprint quali|sq1|sq2|sq3)\b/.test(q)) return true;
    if (st.startsWith("fp") && /\b(practice|fp1|fp2|fp3)\b/.test(q)) return true;
    if (st === "time trial" && /\b(time trial|tt)\b/.test(q)) return true;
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
      const reg = String(s.regulation_year || "").toLowerCase();
      const stype = String(s.session_type || "");
      const weather = String(s.weather || "").toLowerCase();
      const notes = String(s.user_notes || "").toLowerCase();
      const filename = String(s.filename || "").toLowerCase();

      if (city && q.includes(city)) score += 6;
      else if (raw && raw.split(/[\s_-]+/).some((w) => w.length >= 4 && q.includes(w))) score += 4;

      if (stype && typeMatchesQuery(stype)) score += 4;
      if (reg && q.includes(reg)) score += 2;
      if (car && car.split(/[\s_-]+/).some((w) => w.length >= 3 && q.includes(w))) score += 3;
      if (weather && (q.includes(weather) || (/\b(wet|rain)\b/.test(q) && /wet|rain|storm/.test(weather)))) {
        score += 2;
      }
      if (notes && notes.split(/\s+/).some((w) => w.length >= 3 && q.includes(w))) score += 4;
      if (/\b(fail|failed|dnf|crash|retire)\b/.test(q) && /\b(fail|dnf|crash|retire)\b/.test(notes)) {
        score += 4;
      }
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

  // Always include up to 3 recent sessions total so the coach has multi-session context even on open-ended questions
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
