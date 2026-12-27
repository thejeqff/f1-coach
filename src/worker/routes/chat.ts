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
  KNOWLEDGE_CATEGORIES,
  type ChatCursor,
  type ChatMessage,
  type ChatPageResponse,
  type ChatSendResponse,
  type CornerMetric,
  type GroundingSource,
  type KnowledgeDoc,
  type KnowledgeSourceUrl,
  type LapDisciplineMetrics,
  type LapInputMetrics,
  type PendingCoachAction,
  type RacingDiscipline,
  type SaveKnowledgeActionPayload,
  type SessionCapabilities,
  type SurfaceType,
  type WebSearchActionPayload,
} from "../../shared/types";
import { isRaceSessionType } from "../../telemetry/analysisCore";
import {
  COACH_FUNCTION_DECLARATIONS,
  createCoachToolExecutor,
  MAX_WEB_SEARCHES_PER_TURN,
  runApprovedWebSearch,
  type CoachToolContext,
} from "../services/coachTools";
import {
  callGemini,
  DEFAULT_GEMINI_MODEL,
  GeminiApiError,
  type GeminiFunctionCall,
  type GeminiFunctionResponse,
  type GeminiMessage,
  type GeminiPart,
  type GeminiToolExecutionResult,
  normalizeThinkingLevel,
  parseFallbackModels,
} from "../services/gemini";
import { TELEMETRY_FUNCTION_DECLARATIONS } from "../services/telemetryTools";
import { detectExplicitWebSearchIntent } from "../services/webSearch";
import {
  createKnowledgeDoc,
  getKnowledgeDocDetail,
  listKnowledgeDocs,
  searchKnowledgeChunks,
  updateKnowledgeDoc,
} from "./knowledge";

export const chatRoutes = new Hono<{ Bindings: Env }>();

const DEFAULT_CHAT_PAGE_LIMIT = 30;
const MAX_CHAT_PAGE_LIMIT = 120;
const MAX_COACH_TOOL_ROUNDS = 6;
const PENDING_ACTION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const ACTION_CLEANUP_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface PendingActionRow {
  id: string;
  user_message_id: string;
  action_type: "web_search" | "save_knowledge";
  status: string;
  payload_json: string;
  continuation_json: string;
  created_at: string;
  updated_at: string;
}

interface PendingContinuationState {
  session_id: string | null;
  lap_numbers: number[];
  system_instruction: string;
  grounding_sources: GroundingSource[];
  collected_web_sources: KnowledgeSourceUrl[];
  search_approved_for_turn: boolean;
  allowed_urls: string[];
  searches_executed: number;
  knowledge_changed: boolean;
  working_contents: GeminiMessage[];
  model_parts: GeminiPart[];
  pending_call: GeminiFunctionCall;
  remaining_calls: GeminiFunctionCall[];
  completed_responses: GeminiFunctionResponse[];
  rounds_used: number;
}

const ALL_COACH_FUNCTIONS = [
  ...TELEMETRY_FUNCTION_DECLARATIONS,
  ...COACH_FUNCTION_DECLARATIONS,
];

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

function dedupeSources(sources: readonly GroundingSource[]): GroundingSource[] {
  const deduped: GroundingSource[] = [];
  const seen = new Set<string>();
  for (const src of sources) {
    const key = `${src.type}:${src.title}:${src.url ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(src);
    }
  }
  return deduped;
}

function rowToPendingAction(row: PendingActionRow): PendingCoachAction {
  if (row.action_type === "web_search") {
    return {
      id: String(row.id),
      user_message_id: String(row.user_message_id),
      action_type: "web_search",
      payload: JSON.parse(String(row.payload_json || "{}")) as WebSearchActionPayload,
      created_at: normalizeUtcTimestamp(String(row.created_at)),
    };
  }
  return {
    id: String(row.id),
    user_message_id: String(row.user_message_id),
    action_type: "save_knowledge",
    payload: JSON.parse(String(row.payload_json || "{}")) as SaveKnowledgeActionPayload,
    created_at: normalizeUtcTimestamp(String(row.created_at)),
  };
}

async function getActivePendingActionRow(db: D1Database): Promise<PendingActionRow | null> {
  const row = await db
    .prepare(
      `SELECT id, user_message_id, action_type, status, payload_json, continuation_json, created_at, updated_at
       FROM pending_coach_actions
       WHERE status = 'pending'
       ORDER BY created_at DESC
       LIMIT 1`
    )
    .first<PendingActionRow>();

  if (!row || !row.id || !row.action_type || !row.payload_json) return null;

  const createdMs = Date.parse(normalizeUtcTimestamp(String(row.created_at || "")));
  if (Number.isFinite(createdMs) && Date.now() - createdMs > PENDING_ACTION_MAX_AGE_MS) {
    await db
      .prepare("UPDATE pending_coach_actions SET status = 'expired', updated_at = ? WHERE id = ?")
      .bind(new Date().toISOString(), row.id)
      .run()
      .catch(() => {});
    return null;
  }
  return row;
}

async function buildSyncToken(
  db: D1Database,
  activePending: PendingActionRow | null
): Promise<{ syncToken: string; summaryCount: number }> {
  const [latestMsg, summaryRow] = await Promise.all([
    db
      .prepare("SELECT id, created_at FROM chat_messages ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .first<{ id?: string; created_at?: string }>(),
    db
      .prepare("SELECT COUNT(*) as cnt FROM memory_summaries")
      .first<{ cnt?: number }>(),
  ]);

  const msgId = String(latestMsg?.id ?? "");
  const msgCreatedAt = latestMsg?.created_at ? normalizeUtcTimestamp(String(latestMsg.created_at)) : "";
  const summaryCount = Number(summaryRow?.cnt ?? 0);
  const pendingId = String(activePending?.id ?? "");
  const pendingUpdatedAt = activePending?.updated_at
    ? normalizeUtcTimestamp(String(activePending.updated_at))
    : "";

  return {
    syncToken: `${msgId}|${msgCreatedAt}|${summaryCount}|${pendingId}|${pendingUpdatedAt}`,
    summaryCount,
  };
}

async function persistPendingAction(
  db: D1Database,
  opts: {
    userMessageId: string;
    actionType: "web_search" | "save_knowledge";
    payload: unknown;
    continuation: PendingContinuationState;
  }
): Promise<PendingCoachAction> {
  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const payloadJson = JSON.stringify(opts.payload);
  const continuationJson = JSON.stringify(opts.continuation);

  await db
    .prepare(
      `INSERT INTO pending_coach_actions (
         id, user_message_id, action_type, status, payload_json, continuation_json, created_at, updated_at
       ) VALUES (?, ?, ?, 'pending', ?, ?, ?, ?)`
    )
    .bind(
      id,
      opts.userMessageId,
      opts.actionType,
      payloadJson,
      continuationJson,
      nowIso,
      nowIso
    )
    .run();

  return rowToPendingAction({
    id,
    user_message_id: opts.userMessageId,
    action_type: opts.actionType,
    status: "pending",
    payload_json: payloadJson,
    continuation_json: continuationJson,
    created_at: nowIso,
    updated_at: nowIso,
  });
}

function buildKnowledgeLibraryIndex(docs: readonly KnowledgeDoc[]): string {
  if (docs.length === 0) return "";
  const lines = docs.slice(0, 60).map((d) => {
    const tag = d.source_type === "coach" ? "COACH" : "USER";
    const updated = String(d.updated_at || d.created_at || "").slice(0, 10);
    return `- [id=${d.id} | ${tag} | ${d.category} | updated ${updated} | ${d.chunk_count} chunks] ${d.title}`;
  });
  return `[KNOWLEDGE LIBRARY INDEX (${docs.length} document${docs.length === 1 ? "" : "s"})]\n${lines.join("\n")}`;
}

function summarizeResolvedActionForFallback(
  responses: readonly GeminiFunctionResponse[]
): string {
  const lines: string[] = [
    "Resolved tool outputs from the user's approval step (use these verified results directly and do NOT guess missing details):",
  ];
  for (const r of responses) {
    lines.push(`- Tool ${r.name}: ${JSON.stringify(r.response)}`);
  }
  return lines.join("\n");
}

function mapChatRow(r: Record<string, unknown>): ChatMessage {
  return {
    id: String(r.id),
    role: r.role === "assistant" ? "assistant" : "user",
    content: String(r.content),
    attached_session_id: r.attached_session_id ? String(r.attached_session_id) : null,
    attached_lap_numbers: JSON.parse(String(r.attached_lap_numbers_json || "[]")),
    grounding_sources: JSON.parse(String(r.grounding_sources_json || "[]")),
    created_at: normalizeUtcTimestamp(String(r.created_at)),
  };
}

async function cleanupOldResolvedActions(db: D1Database): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - ACTION_CLEANUP_AGE_MS).toISOString();
    await db
      .prepare("DELETE FROM pending_coach_actions WHERE status != 'pending' AND updated_at < ?")
      .bind(cutoff)
      .run();
  } catch (err) {
    console.error(JSON.stringify({ event: "pending_action_cleanup_error", error: String(err) }));
  }
}

chatRoutes.get("/", async (c) => {
  const rawLimit = Number(c.req.query("limit"));
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(MAX_CHAT_PAGE_LIMIT, Math.max(1, Math.round(rawLimit)))
      : DEFAULT_CHAT_PAGE_LIMIT;
  const beforeCreatedAt = c.req.query("before_created_at")?.trim() || "";
  const beforeId = c.req.query("before_id")?.trim() || "";
  const clientSyncToken = c.req.query("sync_token")?.trim() || "";
  const isPaginationRequest = Boolean(beforeCreatedAt && beforeId);

  const activePendingRow = await getActivePendingActionRow(c.env.DB);
  const { syncToken, summaryCount } = await buildSyncToken(c.env.DB, activePendingRow);

  if (clientSyncToken && !isPaginationRequest && clientSyncToken === syncToken) {
    return c.json({
      unchanged: true as const,
      sync_token: syncToken,
      server_time: new Date().toISOString(),
    });
  }

  let results: Array<Record<string, unknown>> = [];
  if (isPaginationRequest) {
    const res = await c.env.DB.prepare(
      `SELECT id, role, content, attached_session_id, attached_lap_numbers_json,
              grounding_sources_json, created_at
       FROM chat_messages
       WHERE (created_at < ?) OR (created_at = ? AND id < ?)
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
      .bind(beforeCreatedAt, beforeCreatedAt, beforeId, limit + 1)
      .all<Record<string, unknown>>();
    results = res.results ?? [];
  } else {
    const res = await c.env.DB.prepare(
      `SELECT id, role, content, attached_session_id, attached_lap_numbers_json,
              grounding_sources_json, created_at
       FROM chat_messages
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
      .bind(limit + 1)
      .all<Record<string, unknown>>();
    results = res.results ?? [];
  }

  const hasMore = results.length > limit;
  const pageRows = hasMore ? results.slice(0, limit) : results.slice();
  pageRows.reverse();

  const messages = pageRows.map(mapChatRow);
  const oldestCursor: ChatCursor | null =
    messages.length > 0
      ? { created_at: messages[0].created_at, id: messages[0].id }
      : null;

  const payload: ChatPageResponse = {
    messages,
    has_more: hasMore,
    oldest_cursor: oldestCursor,
    memory_summary_count: summaryCount,
    pending_action: activePendingRow ? rowToPendingAction(activePendingRow) : null,
    sync_token: syncToken,
    server_time: new Date().toISOString(),
  };

  return c.json(payload);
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
  await c.env.DB.prepare(
    "UPDATE pending_coach_actions SET status = 'expired', updated_at = ? WHERE user_message_id = ? AND status = 'pending'"
  )
    .bind(new Date().toISOString(), id)
    .run();
  return c.json({ deleted: true });
});

chatRoutes.post("/", async (c) => {
  const body = (await c.req.json()) as {
    message: string;
    session_id?: string | null;
    lap_numbers?: number[];
    allow_web_search?: boolean;
  };

  const userText = body.message?.trim();
  if (!userText) {
    return c.json({ error: "Message is required" }, 400);
  }

  const sessionId = body.session_id || null;
  const lapNumbers = Array.isArray(body.lap_numbers) ? body.lap_numbers.slice(0, 3) : [];
  const userMsgId = crypto.randomUUID();
  const userCreatedAt = new Date().toISOString();

  // Expire any abandoned approval modals before starting a new user turn
  await c.env.DB.prepare(
    "UPDATE pending_coach_actions SET status = 'expired', updated_at = ? WHERE status = 'pending'"
  )
    .bind(userCreatedAt)
    .run();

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

  const searchIntent = detectExplicitWebSearchIntent(userText);
  const searchApprovedForTurn = Boolean(body.allow_web_search) || searchIntent.isExplicitSearch;

  const userMessage: ChatMessage = {
    id: userMsgId,
    role: "user",
    content: userText,
    attached_session_id: sessionId,
    attached_lap_numbers: lapNumbers,
    grounding_sources: [],
    created_at: userCreatedAt,
  };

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
              session_confidence, session_reason,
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

        const ruleEntries: string[] = [];
        const priorityKeys = new Set([
          "Completion Status",
          "Start Grid Position",
          "Session Length",
          "Starting Compound",
          "ERS Lap Harvest Limit",
        ]);
        if (sessionRules["Completion Status"]) ruleEntries.push(`Completion Status: ${sessionRules["Completion Status"]}`);
        if (sessionRules["Start Grid Position"]) ruleEntries.push(`Grid ${sessionRules["Start Grid Position"]}`);
        if (sessionRules["Session Length"]) ruleEntries.push(`Length ${sessionRules["Session Length"]}`);
        if (sessionRules["Starting Compound"]) ruleEntries.push(`Start Tyre ${sessionRules["Starting Compound"]}`);
        if (sessionRules["ERS Lap Harvest Limit"]) ruleEntries.push(`ERS Harvest Limit ${sessionRules["ERS Lap Harvest Limit"]}`);
        for (const [k, v] of Object.entries(sessionRules)) {
          if (!priorityKeys.has(k) && v) ruleEntries.push(`${k}: ${v}`);
        }
        const rulesSummary = ruleEntries.join(" | ");
        const isRace = isRaceSessionType(String(sess.session_type || ""));
        const sessConf = String(sess.session_confidence || "").trim();
        const sessReason = String(sess.session_reason || "").trim();

        const parts: string[] = [
          `=== SESSION [id=${sid} | ${resTag}]: ${gameDisplay} | ${discipline.toUpperCase()}${carClass ? ` · ${carClass}` : ""} | ${sess.car_id} @ ${trackCity} (${sess.track_length_m}m) | ${sess.session_type}${surface !== "tarmac" ? ` | Surface: ${surface}` : ""}${sid === sessionId ? " [CURRENTLY OPEN]" : ""} ===`,
          `Date: ${sess.recorded_at} | File: ${sess.filename}${note ? ` | User Note: ${note}` : ""}`,
          ...(sessConf || sessReason
            ? [`Classification: ${sess.session_type}${sessConf ? ` (${sessConf} confidence)` : ""}${sessReason ? ` — ${sessReason}` : ""}`]
            : []),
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
                ? "INCOMPLETE"
                : Number(l.is_best) === 1
                  ? "BEST"
                  : Number(l.is_valid) === 1
                    ? "VALID"
                    : "INVALID";
            const rowParts: string[] = [
              `${isStage ? "Run" : "Lap"} ${l.lap_number}: ${formatLapTime(Number(l.lap_time_s))} [${st}]`,
            ];
            if (Number(l.pos_end || 0) > 0) rowParts.push(isRace ? `P${Number(l.pos_end)}` : `Timing P${Number(l.pos_end)}`);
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

    const kbDocs = await listKnowledgeDocs(c.env.DB);
    const kbIndexText = buildKnowledgeLibraryIndex(kbDocs);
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
- **GT3 / GT4 / ACC:** Factory ABS and TC are authentic race tools — NEVER advise turning them off as a "beginner crutch"! Coach on reducing unnecessary ABS/TC intervention % through cleaner trail braking and progressive throttle, plus hot tyre pressures (~26.0–27.0 PSI in ACC dry slicks). Understand ACC's time-based races (Sprint Cup centered pit window + mandatory tyre/driver swap + NO refueling; Endurance driver stint limits + refueling + tyres; rolling starts, 50 kph pit limiter, DT/SG/DSQ penalties).
- **Rally / EA Sports WRC:** Controlled **left-foot braking (LFB) overlap** is an *intentional* technique on loose surfaces/crests to settle the nose and keep boost spooled — NEVER scold overlap generically in rally! Distinguish purposeful LFB from clumsy pedal fighting, and focus on handbrake timing, drift slip angle, jumps, and rhythm.
- **Channel Honesty:** Strictly respect each session's \`Available channels\` vs \`Unavailable channels\` manifest. Never fabricate tyre temps/wear for EA Sports WRC UDP or ERS/DRS for GT3/Rally cars.
- **Future Games / 2027+ Seasons:** When coaching an uncatalogued sim or a season newer than 2026 (e.g., F1 27+), rely on the session's actual auto-discovered parameters and \`extra_channels\`, and use \`web_search\` to check current rules before stating mechanics.

UNITS & TIME FORMATTING (STRICT):
- Use IMPERIAL units everywhere: **mph** for speeds, **°F** for temperatures, **PSI** for tyre pressures, and **lbs** for fuel weight (or note **L** if a GT/MoTeC session logs fuel volume in liters alongside approx lbs if helpful).
- For relative braking/throttle adjustments, use **feet (ft)** (e.g., "brake 10–15 ft earlier") — keep physical on-track markers/boards in **meters (m)**.
- ALWAYS format lap/stage times as **m:ss.xxx** (e.g., \`1:49.415\`). Only use seconds for small time deltas (\`+0.340s\`).

TIERED TELEMETRY TOOLS:
You have full access to ALL uploaded sessions across ALL sims in the Session Index via their exact \`id=<session_id>\`.
1. Tier 1: Check the Session Index & pre-expanded summaries below, or call \`get_session_overview({ session_id })\`.
2. Tier 2: Call \`analyze_session_corners({ session_id, lap_numbers?, corner_query? })\` for corner braking, ABS/TC, handbrake, slip°, overlap, drag, and coasting.
3. Tier 3: Call \`get_telemetry_trace_slice({ session_id, lap_numbers, corner_query })\` for native-rate 1:1 frames (including dynamic \`extra_channels\`).

WEB SEARCH & URL CONTEXT PROTOCOL (CRITICAL):
- You DO have targeted live web search & URL reading via the \`web_search\` tool — NEVER claim you cannot look things up online!
- If the user did not explicitly authorize a search this turn, calling \`web_search\` automatically pauses and shows them a permission modal card with your exact query & reason — so call it directly instead of asking in plain text first.
- Prioritize high-quality, official/primary sources (FIA, Formula1.com, EA Sports / Codemasters official docs & patch notes, Kunos / ACC official notes, iRacing, Steam announcements) and trusted sim-racing outlets/wikis (Coach Dave Academy, Traxion.gg, OverTake, Autosport, Motorsport.com).
- Ignore clickbait, AI farms, and unverified rumors.
- NEVER guess when results are ambiguous, game-version-dependent, conflicting, or missing — explicitly separate verified facts from unverified gaps.
- Max ${MAX_WEB_SEARCHES_PER_TURN} \`web_search\` calls per turn (1 initial + up to 1 refined follow-up if ambiguous).
- If the user declines a search, answer transparently using only verified local data/references/Knowledge Library and state what couldn't be verified.
${searchIntent.pastedUrls.length > 0 ? `- Pasted URL(s) in this message you may read directly with \`web_search({ queries: [], urls: [...], reason: ... })\`: ${searchIntent.pastedUrls.join(", ")}` : ""}

KNOWLEDGE LIBRARY MANAGEMENT PROTOCOL:
- Check the Knowledge Library Index below; use \`search_knowledge_library\` and \`read_knowledge_doc\` to read BOTH \`[USER]\` uploads (e.g., Driver Development Manual) and \`[COACH]\` resources equally.
- When saving useful persistent references (F1 game calendars, ACC career event orders, track/sim guides, verified rule sheets), call \`save_knowledge_resource\` with clean Markdown and verified \`source_urls\`. The app pauses to show the user a preview/edit approval modal (with diff on updates) right before your final reply.
- Categories: ${KNOWLEDGE_CATEGORIES.join(", ")}.
- NEVER attempt to modify \`[USER]\` documents — only use \`mode: "update"\` on \`[COACH]\` documents. To supplement a user upload, create a separate \`mode: "create"\` resource.

STANDING ANTI-HALLUCINATION PROTOCOL:
- Prioritize (a) deterministic telemetry & tools, (b) active discipline/track reference, (c) User & Coach Knowledge Library, (d) verified \`web_search\` grounding.
- Distinguish verified facts from hypotheses ("Hypothesis:" / "Likely cause:") and briefly cite sources checked.
- **SESSION TYPE & RACE COMPLETION HONESTY (CRITICAL):**
  - **NEVER** claim, assume, or congratulate the driver on "finishing a race" or "finishing P#" unless (1) \`session_type\` is actually a race (\`RACE\`, \`SPRINT\`, or \`GP\`) **AND** (2) \`Session & Rules -> Completion Status\` explicitly confirms a classified checkered-flag finish (no DSQ / unserved mandatory pit), OR the driver / \`User Note\` explicitly confirms they finished.
  - **NEVER** treat \`PRACTICE\`, \`QUALIFYING\`, \`SUPERPOLE\`, \`HOTLAP\`, \`HOTSTINT\`, \`TIME ATTACK\`, \`TIME TRIAL\`, or a short test stint as a race. \`Timing P#\` in non-race sessions is fastest-lap leaderboard rank ONLY, never a race result.
  - **SRT Incomplete-Lap Rule:** Sim Racing Telemetry (\`.csv\`) discards out-laps and incomplete final laps — a \`[VALID]\` last recorded lap does **NOT** prove the driver finished the race! If \`Completion Status\` says Unconfirmed, Incomplete, No Checkered Flag, DSQ, or unserved mandatory pit stops, report what telemetry shows honestly and ask the driver instead of inventing a finish.
  - If a session has \`low\` classification confidence (e.g., ambiguous ACC Practice vs Qualifying), briefly note that the CSV lacked an explicit session-type column and they can change it via Edit Session if needed.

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

${kbIndexText}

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
        "To activate live AI coaching + permission-gated web search, add your free Gemini API key:",
        "- **Local dev:** Create a `.dev.vars` file in the project root with `GEMINI_API_KEY=your_key` and restart `npm run dev`.",
        "- **Cloudflare deploy:** Run `npx wrangler secret put GEMINI_API_KEY`.",
      ].join("\n");
    } else {
      const toolCtx: CoachToolContext = {
        env: c.env,
        apiKey,
        model,
        fallbackModels,
        thinkingLevel,
        searchApprovedForTurn,
        allowedUrls: searchIntent.pastedUrls,
        searchesExecuted: 0,
        collectedWebSources: [],
      };

      const result = await callGemini({
        apiKey,
        model,
        fallbackModels,
        systemInstruction,
        contents,
        enableGoogleSearch: false,
        enableUrlContext: false,
        functionDeclarations: ALL_COACH_FUNCTIONS,
        toolExecutor: createCoachToolExecutor(toolCtx),
        maxToolRounds: MAX_COACH_TOOL_ROUNDS,
        thinkingLevel,
        maxOutputTokens: 8192,
      });

      if (result.suspended) {
        const suspended = result.suspended;
        const baseSources = dedupeSources([
          ...groundingSources,
          ...(result.toolSources ?? []),
          ...result.webSources,
        ]);
        const pendingAction = await persistPendingAction(c.env.DB, {
          userMessageId: userMsgId,
          actionType: suspended.actionType,
          payload: suspended.payload,
          continuation: {
            session_id: sessionId,
            lap_numbers: lapNumbers,
            system_instruction: systemInstruction,
            grounding_sources: baseSources,
            collected_web_sources: toolCtx.collectedWebSources,
            search_approved_for_turn: toolCtx.searchApprovedForTurn,
            allowed_urls: toolCtx.allowedUrls,
            searches_executed: toolCtx.searchesExecuted,
            knowledge_changed: false,
            working_contents: suspended.workingContents,
            model_parts: suspended.modelParts,
            pending_call: suspended.pendingCall,
            remaining_calls: suspended.remainingCalls,
            completed_responses: suspended.completedResponses,
            rounds_used: suspended.roundsUsed,
          },
        });
        const pendingRow = await getActivePendingActionRow(c.env.DB);
        const { syncToken } = await buildSyncToken(c.env.DB, pendingRow);
        const responsePayload: ChatSendResponse = {
          user_message: userMessage,
          message: null,
          pending_action: pendingAction,
          knowledge_changed: false,
          sync_token: syncToken,
        };
        return c.json(responsePayload);
      }

      assistantText = result.text;
      webSources = result.webSources;
      toolSources = result.toolSources ?? [];
    }

    allSources = dedupeSources([...groundingSources, ...toolSources, ...webSources]);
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

  const reply: ChatMessage = {
    id: assistantMsgId,
    role: "assistant",
    content: assistantText,
    attached_session_id: sessionId,
    attached_lap_numbers: lapNumbers,
    grounding_sources: allSources,
    created_at: assistantCreatedAt,
  };

  const { syncToken } = await buildSyncToken(c.env.DB, null);
  const responsePayload: ChatSendResponse = {
    user_message: userMessage,
    message: reply,
    pending_action: null,
    knowledge_changed: false,
    sync_token: syncToken,
  };

  return c.json(responsePayload);
});

chatRoutes.post("/actions/:id", async (c) => {
  const actionId = c.req.param("id");
  const body = (await c.req.json()) as {
    decision: "approve" | "decline";
    edited_web_search?: {
      queries?: string[];
      urls?: string[];
      note?: string;
    };
    edited_knowledge?: {
      title?: string;
      category?: string;
      content?: string;
    };
  };

  if (body.decision !== "approve" && body.decision !== "decline") {
    return c.json({ error: "decision must be 'approve' or 'decline'" }, 400);
  }

  const actionRow = await c.env.DB.prepare(
    `SELECT id, user_message_id, action_type, status, payload_json, continuation_json, created_at, updated_at
     FROM pending_coach_actions
     WHERE id = ? AND status = 'pending'`
  )
    .bind(actionId)
    .first<PendingActionRow>();

  if (!actionRow || !actionRow.id) {
    return c.json({ error: "Pending action not found or already resolved" }, 404);
  }

  const nowIso = new Date().toISOString();
  const statusToSet = body.decision === "approve" ? "approved" : "declined";
  await c.env.DB.prepare(
    "UPDATE pending_coach_actions SET status = ?, updated_at = ? WHERE id = ?"
  )
    .bind(statusToSet, nowIso, actionId)
    .run();

  const apiKey = c.env.GEMINI_API_KEY ?? "";
  const model = c.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const summaryModel = c.env.GEMINI_SUMMARY_MODEL?.trim() || model;
  const thinkingLevel = normalizeThinkingLevel(c.env.GEMINI_THINKING_LEVEL, "MEDIUM");
  const fallbackModels = parseFallbackModels(c.env.GEMINI_FALLBACK_MODELS);

  const cont = JSON.parse(String(actionRow.continuation_json || "{}")) as PendingContinuationState;
  const toolCtx: CoachToolContext = {
    env: c.env,
    apiKey,
    model,
    fallbackModels,
    thinkingLevel,
    searchApprovedForTurn: Boolean(cont.search_approved_for_turn),
    allowedUrls: Array.isArray(cont.allowed_urls) ? [...cont.allowed_urls] : [],
    searchesExecuted: Number(cont.searches_executed ?? 0),
    collectedWebSources: Array.isArray(cont.collected_web_sources)
      ? [...cont.collected_web_sources]
      : [],
  };

  let knowledgeChanged = Boolean(cont.knowledge_changed);
  let allSources: GroundingSource[] = [...(cont.grounding_sources ?? [])];
  const completedResponses: GeminiFunctionResponse[] = [...(cont.completed_responses ?? [])];

  try {
    let resolvedExec: GeminiToolExecutionResult;

    if (actionRow.action_type === "web_search") {
      const payload = JSON.parse(String(actionRow.payload_json || "{}")) as WebSearchActionPayload;
      if (body.decision === "approve") {
        toolCtx.searchApprovedForTurn = true;
        const editedQueries = Array.isArray(body.edited_web_search?.queries)
          ? body.edited_web_search.queries.map((q) => String(q).trim()).filter(Boolean).slice(0, 3)
          : undefined;
        const editedUrls = Array.isArray(body.edited_web_search?.urls)
          ? body.edited_web_search.urls.map((u) => String(u).trim()).filter(Boolean).slice(0, 5)
          : undefined;

        const hasEditedQueries = editedQueries && editedQueries.length > 0;
        const hasEditedUrls = editedUrls && editedUrls.length > 0;
        const mergedPayload: WebSearchActionPayload = {
          ...payload,
          queries:
            hasEditedQueries || hasEditedUrls
              ? editedQueries ?? []
              : payload.queries,
          ...(editedUrls !== undefined
            ? { urls: editedUrls }
            : payload.urls
              ? { urls: payload.urls }
              : {}),
        };

        resolvedExec = await runApprovedWebSearch(
          toolCtx,
          mergedPayload,
          body.edited_web_search?.note
        );
      } else {
        resolvedExec = {
          response: {
            approved: false,
            declined_by_user: true,
            instruction:
              "The user declined the web search. Answer honestly using only verified local data, track references, and the Knowledge Library, and clearly note what couldn't be verified online. Do NOT guess.",
          },
        };
      }
    } else {
      const payload = JSON.parse(String(actionRow.payload_json || "{}")) as SaveKnowledgeActionPayload;
      if (body.decision === "approve") {
        const title = body.edited_knowledge?.title?.trim() || payload.title;
        const category = body.edited_knowledge?.category?.trim() || payload.category;
        const content = body.edited_knowledge?.content?.trim() || payload.content;

        if (!title || !content) {
          await c.env.DB.prepare(
            "UPDATE pending_coach_actions SET status = 'pending', updated_at = ? WHERE id = ?"
          )
            .bind(new Date().toISOString(), actionId)
            .run();
          return c.json({ error: "Title and content are required to save a resource." }, 400);
        }

        if (payload.mode === "update") {
          const targetId = payload.doc_id || "";
          const existing = targetId ? await getKnowledgeDocDetail(c.env.DB, targetId) : null;
          if (!existing || existing.source_type !== "coach") {
            resolvedExec = {
              response: {
                saved: false,
                error:
                  "Cannot edit a user-uploaded document or missing target. Offer to create a separate Coach-added resource instead.",
              },
            };
          } else {
            const updated = await updateKnowledgeDoc(c.env.DB, existing.id, {
              title,
              category,
              content,
              source_urls: payload.source_urls,
            });
            if (!updated) {
              resolvedExec = {
                response: { saved: false, error: "Target document was removed before saving." },
              };
            } else {
              knowledgeChanged = true;
              allSources.push({
                type: "knowledge",
                title: `Knowledge Library: ${updated.doc.title}`,
              });
              resolvedExec = {
                response: {
                  saved: true,
                  mode: "update",
                  doc_id: updated.id,
                  title: updated.doc.title,
                  category: updated.doc.category,
                  chunk_count: updated.chunk_count,
                },
              };
            }
          }
        } else {
          const created = await createKnowledgeDoc(c.env.DB, {
            title,
            category,
            content,
            source_type: "coach",
            source_urls: payload.source_urls,
          });
          knowledgeChanged = true;
          allSources.push({
            type: "knowledge",
            title: `Knowledge Library: ${created.doc.title}`,
          });
          resolvedExec = {
            response: {
              saved: true,
              mode: "create",
              doc_id: created.id,
              title: created.doc.title,
              category: created.doc.category,
              chunk_count: created.chunk_count,
            },
          };
        }
      } else {
        resolvedExec = {
          response: {
            saved: false,
            declined_by_user: true,
            instruction:
              "The user declined saving this resource to the Knowledge Library. Proceed with answering their question without saving it.",
          },
        };
      }
    }

    if (resolvedExec.sources) {
      allSources.push(...resolvedExec.sources);
    }

    completedResponses.push({
      ...(cont.pending_call.id ? { id: cont.pending_call.id } : {}),
      name: cont.pending_call.name,
      response: resolvedExec.response,
    });

    // Execute any remaining tool calls from the same model turn before calling Gemini again
    const executor = createCoachToolExecutor(toolCtx);
    const remainingCalls = Array.isArray(cont.remaining_calls) ? cont.remaining_calls : [];
    for (let i = 0; i < remainingCalls.length; i++) {
      const nextCall = remainingCalls[i];
      let nextExec: GeminiToolExecutionResult;
      try {
        nextExec = await executor(nextCall);
      } catch (toolErr) {
        nextExec = {
          response: {
            error: toolErr instanceof Error ? toolErr.message : String(toolErr),
          },
        };
      }

      if (nextExec.sources) {
        allSources.push(...nextExec.sources);
      }

      if (nextExec.suspend) {
        const nextAction = await persistPendingAction(c.env.DB, {
          userMessageId: actionRow.user_message_id,
          actionType: nextExec.suspend.actionType,
          payload: nextExec.suspend.payload,
          continuation: {
            ...cont,
            grounding_sources: dedupeSources(allSources),
            collected_web_sources: toolCtx.collectedWebSources,
            search_approved_for_turn: toolCtx.searchApprovedForTurn,
            allowed_urls: toolCtx.allowedUrls,
            searches_executed: toolCtx.searchesExecuted,
            knowledge_changed: knowledgeChanged,
            pending_call: nextCall,
            remaining_calls: remainingCalls.slice(i + 1),
            completed_responses: completedResponses,
          },
        });
        const pendingRow = await getActivePendingActionRow(c.env.DB);
        const { syncToken } = await buildSyncToken(c.env.DB, pendingRow);
        const responsePayload: ChatSendResponse = {
          message: null,
          pending_action: nextAction,
          knowledge_changed: knowledgeChanged,
          sync_token: syncToken,
        };
        return c.json(responsePayload);
      }

      completedResponses.push({
        ...(nextCall.id ? { id: nextCall.id } : {}),
        name: nextCall.name,
        response: nextExec.response,
      });
    }

    const resumedContents: GeminiMessage[] = [
      ...cont.working_contents,
      { role: "model", parts: cont.model_parts },
      {
        role: "user",
        parts: completedResponses.map((functionResponse) => ({ functionResponse })),
      },
    ];

    const remainingRounds = Math.max(1, MAX_COACH_TOOL_ROUNDS - Number(cont.rounds_used ?? 1));
    let result;
    try {
      result = await callGemini({
        apiKey,
        model,
        fallbackModels,
        systemInstruction: cont.system_instruction,
        contents: resumedContents,
        enableGoogleSearch: false,
        enableUrlContext: false,
        functionDeclarations: ALL_COACH_FUNCTIONS,
        toolExecutor: executor,
        maxToolRounds: remainingRounds,
        thinkingLevel,
        maxOutputTokens: 8192,
      });
    } catch (resumeErr) {
      // Fallback if replaying modelParts fails (e.g., thoughtSignature rejected after model switch)
      if (resumeErr instanceof GeminiApiError && resumeErr.code === "bad_request") {
        const fallbackContents: GeminiMessage[] = [
          ...cont.working_contents,
          {
            role: "user",
            parts: [{ text: summarizeResolvedActionForFallback(completedResponses) }],
          },
        ];
        result = await callGemini({
          apiKey,
          model,
          fallbackModels,
          systemInstruction: cont.system_instruction,
          contents: fallbackContents,
          enableGoogleSearch: false,
          enableUrlContext: false,
          functionDeclarations: ALL_COACH_FUNCTIONS,
          toolExecutor: executor,
          maxToolRounds: remainingRounds,
          thinkingLevel,
          maxOutputTokens: 8192,
        });
      } else {
        throw resumeErr;
      }
    }

    allSources = dedupeSources([
      ...allSources,
      ...(result.toolSources ?? []),
      ...result.webSources,
    ]);

    if (result.suspended) {
      const suspended = result.suspended;
      const nextAction = await persistPendingAction(c.env.DB, {
        userMessageId: actionRow.user_message_id,
        actionType: suspended.actionType,
        payload: suspended.payload,
        continuation: {
          session_id: cont.session_id,
          lap_numbers: cont.lap_numbers,
          system_instruction: cont.system_instruction,
          grounding_sources: allSources,
          collected_web_sources: toolCtx.collectedWebSources,
          search_approved_for_turn: toolCtx.searchApprovedForTurn,
          allowed_urls: toolCtx.allowedUrls,
          searches_executed: toolCtx.searchesExecuted,
          knowledge_changed: knowledgeChanged,
          working_contents: suspended.workingContents,
          model_parts: suspended.modelParts,
          pending_call: suspended.pendingCall,
          remaining_calls: suspended.remainingCalls,
          completed_responses: suspended.completedResponses,
          rounds_used: Number(cont.rounds_used ?? 1) + suspended.roundsUsed,
        },
      });
      const pendingRow = await getActivePendingActionRow(c.env.DB);
      const { syncToken } = await buildSyncToken(c.env.DB, pendingRow);
      const responsePayload: ChatSendResponse = {
        message: null,
        pending_action: nextAction,
        knowledge_changed: knowledgeChanged,
        sync_token: syncToken,
      };
      return c.json(responsePayload);
    }

    const assistantMsgId = crypto.randomUUID();
    const assistantCreatedAt = new Date().toISOString();
    await c.env.DB.prepare(
      `INSERT INTO chat_messages (id, role, content, attached_session_id, attached_lap_numbers_json, grounding_sources_json, created_at)
       VALUES (?, 'assistant', ?, ?, ?, ?, ?)`
    )
      .bind(
        assistantMsgId,
        result.text,
        cont.session_id,
        JSON.stringify(cont.lap_numbers ?? []),
        JSON.stringify(allSources),
        assistantCreatedAt
      )
      .run();

    if (apiKey && apiKey !== "your_gemini_api_key_here") {
      try {
        c.executionCtx.waitUntil(
          Promise.all([
            maybeSummarizeOldMessages(c.env.DB, apiKey, summaryModel, fallbackModels),
            cleanupOldResolvedActions(c.env.DB),
          ])
        );
      } catch {
        // Outside Worker runtime
      }
    }

    const reply: ChatMessage = {
      id: assistantMsgId,
      role: "assistant",
      content: result.text,
      attached_session_id: cont.session_id,
      attached_lap_numbers: cont.lap_numbers ?? [],
      grounding_sources: allSources,
      created_at: assistantCreatedAt,
    };

    const { syncToken } = await buildSyncToken(c.env.DB, null);
    const responsePayload: ChatSendResponse = {
      message: reply,
      pending_action: null,
      knowledge_changed: knowledgeChanged,
      sync_token: syncToken,
    };
    return c.json(responsePayload);
  } catch (err) {
    // Allow retry if upstream Gemini call hit a retryable error before any knowledge doc mutation
    if (err instanceof GeminiApiError && err.retryable && !knowledgeChanged) {
      await c.env.DB.prepare(
        "UPDATE pending_coach_actions SET status = 'pending', updated_at = ? WHERE id = ?"
      )
        .bind(new Date().toISOString(), actionId)
        .run()
        .catch(() => {});
    }

    if (err instanceof GeminiApiError) {
      return c.json({ error: err.userMessage, code: err.code, retryable: err.retryable }, err.httpStatus);
    }

    console.error(JSON.stringify({ event: "chat_action_error", error: String(err) }));
    return c.json(
      {
        error: "Something went wrong while completing that action. Please try again.",
        code: "unknown",
        retryable: true,
      },
      500
    );
  }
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

  const typeMatchScore = (sessionType: string): number => {
    const st = sessionType.toLowerCase();
    if ((st === "gp" || st === "race") && /\b(gp|grand prix|race|endurance|feature)\b/.test(q)) return 5;
    if (st === "sprint" && /\bsprint\b/.test(q)) return 5;
    if (st === "sprint" && /\brace\b/.test(q)) return 2;
    if (st === "stage" && /\b(stage|rally|wrc)\b/.test(q)) return 4;
    if ((st.startsWith("q") || st === "superpole") && /\b(quali|qualifying|superpole|q1|q2|q3)\b/.test(q)) return 4;
    if (st.startsWith("sq") && /\b(sprint quali|sq1|sq2|sq3)\b/.test(q)) return 4;
    if ((st.startsWith("fp") || st === "practice") && /\b(practice|fp1|fp2|fp3)\b/.test(q)) return 4;
    if (
      (st === "time trial" || st === "hotlap" || st === "hotstint" || st === "time attack") &&
      /\b(time trial|tt|hotlap|hotstint|time attack)\b/.test(q)
    ) {
      return 4;
    }
    return q.includes(st) ? 4 : 0;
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
      if (stype) score += typeMatchScore(stype);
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
