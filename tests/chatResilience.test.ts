import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getPendingReplyStatus,
  normalizeUtcTimestamp,
  parseUtcTimestampMs,
  PENDING_REPLY_STALE_MS,
} from "../src/shared/chatState";
import { friendlyHttpError } from "../src/client/api";
import {
  callGemini,
  classifyGeminiError,
  DEFAULT_FALLBACK_MODELS,
  DEFAULT_GEMINI_MODEL,
  GeminiApiError,
  normalizeThinkingLevel,
  parseFallbackModels,
  resolveThinkingLevelForModel,
} from "../src/worker/services/gemini";
import { buildGeminiContents, chatRoutes } from "../src/worker/routes/chat";
import { putRawGzippedFullLapTrace, putTraceBundle } from "../src/worker/services/traceStorage";
import type { FullLapTrace60Hz, GroundingSource } from "../src/shared/types";

interface ChatRow {
  rowid: number;
  id: string;
  role: "user" | "assistant";
  content: string;
  attached_session_id: string | null;
  attached_lap_numbers_json: string;
  grounding_sources_json: string;
  is_summarized: number;
  created_at: string;
}

function createMockChatD1(initialRows: Array<Partial<ChatRow>> = []) {
  let nextRowId = 1;
  const rows: ChatRow[] = initialRows.map((r) => ({
    rowid: nextRowId++,
    id: r.id ?? crypto.randomUUID(),
    role: r.role ?? "user",
    content: r.content ?? "",
    attached_session_id: r.attached_session_id ?? null,
    attached_lap_numbers_json: r.attached_lap_numbers_json ?? "[]",
    grounding_sources_json: r.grounding_sources_json ?? "[]",
    is_summarized: r.is_summarized ?? 0,
    created_at: r.created_at ?? new Date().toISOString(),
  }));

  const sortDesc = (list: ChatRow[]) =>
    [...list].sort((a, b) => {
      if (a.created_at !== b.created_at) {
        return a.created_at < b.created_at ? 1 : -1;
      }
      return b.rowid - a.rowid;
    });

  const db = {
    rows,
    prepare(sql: string) {
      let params: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          params = args;
          return stmt;
        },
        async first<T = Record<string, unknown>>() {
          if (sql.includes("FROM chat_messages") && sql.includes("LIMIT 1")) {
            const top = sortDesc(rows)[0] ?? null;
            return (top ? { id: top.id, role: top.role } : null) as T | null;
          }
          if (sql.includes("FROM driver_profile")) {
            return {
              id: 1,
              display_name: "Jeff",
              rig_notes: "Direct drive wheel",
              goals: "Fun hobby sim racing",
              coaching_tone: "Friendly",
              latest_assists_json: "{}",
              track_pbs_json: "{}",
            } as T;
          }
          if (sql.includes("COUNT(*) as cnt FROM chat_messages")) {
            return { cnt: rows.filter((r) => r.is_summarized === 0).length } as T;
          }
          return null;
        },
        async all<T = Record<string, unknown>>() {
          if (sql.includes("FROM chat_messages") && sql.includes("WHERE is_summarized = 0")) {
            const unsummarized = sortDesc(rows.filter((r) => r.is_summarized === 0)).slice(0, 20);
            return {
              results: unsummarized.map((r) => ({ role: r.role, content: r.content })) as T[],
            };
          }
          if (sql.includes("FROM chat_messages")) {
            const ordered = sortDesc(rows).slice(0, 120);
            return { results: ordered as unknown as T[] };
          }
          return { results: [] as T[] };
        },
        async run() {
          if (sql.startsWith("INSERT INTO chat_messages") && sql.includes("'user'")) {
            const [id, content, attachedSessionId, lapNumbersJson, createdAt] = params as [
              string,
              string,
              string | null,
              string,
              string,
            ];
            rows.push({
              rowid: nextRowId++,
              id,
              role: "user",
              content,
              attached_session_id: attachedSessionId,
              attached_lap_numbers_json: lapNumbersJson,
              grounding_sources_json: "[]",
              is_summarized: 0,
              created_at: createdAt,
            });
          } else if (sql.startsWith("INSERT INTO chat_messages") && sql.includes("'assistant'")) {
            const [id, content, attachedSessionId, lapNumbersJson, sourcesJson, createdAt] =
              params as [string, string, string | null, string, string, string];
            rows.push({
              rowid: nextRowId++,
              id,
              role: "assistant",
              content,
              attached_session_id: attachedSessionId,
              attached_lap_numbers_json: lapNumbersJson,
              grounding_sources_json: sourcesJson,
              is_summarized: 0,
              created_at: createdAt,
            });
          } else if (sql.startsWith("DELETE FROM chat_messages WHERE id = ?")) {
            const [id] = params as [string];
            const idx = rows.findIndex((r) => r.id === id);
            if (idx >= 0) rows.splice(idx, 1);
          }
          return { success: true };
        },
      };
      return stmt;
    },
  };

  return db as unknown as D1Database & { rows: ChatRow[] };
}

function createMockExecutionCtx(): ExecutionContext {
  return {
    waitUntil: () => {},
    passThroughOnException: () => {},
  } as unknown as ExecutionContext;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("classifyGeminiError", () => {
  it("classifies 429 monthly spend cap into user-friendly non-retryable spend_cap", () => {
    const err = classifyGeminiError(
      429,
      JSON.stringify({
        error: {
          code: 429,
          message: "You have exceeded your monthly spending cap on this project.",
          status: "RESOURCE_EXHAUSTED",
          details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "SPEND_CAP_EXCEEDED" }],
        },
      })
    );

    expect(err).toBeInstanceOf(GeminiApiError);
    expect(err.code).toBe("spend_cap");
    expect(err.httpStatus).toBe(429);
    expect(err.retryable).toBe(false);
    expect(err.userMessage).toContain("spend cap");
    expect(err.userMessage).not.toContain("{");
  });

  it("classifies 403 spend/billing cap before auth_error", () => {
    const err = classifyGeminiError(
      403,
      JSON.stringify({
        error: {
          code: 403,
          message: "Billing account disabled or budget limit reached.",
          status: "PERMISSION_DENIED",
        },
      })
    );

    expect(err.code).toBe("spend_cap");
    expect(err.httpStatus).toBe(429);
    expect(err.retryable).toBe(false);
  });

  it("classifies generic quota exhaustion (plan and billing / limit: 0)", () => {
    const err = classifyGeminiError(
      429,
      JSON.stringify({
        error: {
          code: 429,
          message:
            "You exceeded your current quota, please check your plan and billing details. Quota limit: 0",
          status: "RESOURCE_EXHAUSTED",
        },
      })
    );

    expect(err.code).toBe("quota_exceeded");
    expect(err.httpStatus).toBe(429);
    expect(err.retryable).toBe(false);
    expect(err.userMessage).toContain("quota has been reached");
  });

  it("classifies burst rate limits with RetryInfo retryDelay", () => {
    const err = classifyGeminiError(
      429,
      JSON.stringify({
        error: {
          code: 429,
          message: "Resource has been exhausted (e.g. check quota).",
          status: "RESOURCE_EXHAUSTED",
          details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "12.4s" }],
        },
      })
    );
    // Note: "check quota" matches quota_exceeded unless message is pure rate limit; test pure rate limit:
    expect(err.httpStatus).toBe(429);

    const rateErr = classifyGeminiError(
      429,
      JSON.stringify({
        error: {
          code: 429,
          message: "Too many requests per minute.",
          status: "RESOURCE_EXHAUSTED",
          details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "12.4s" }],
        },
      })
    );

    expect(rateErr.code).toBe("rate_limited");
    expect(rateErr.httpStatus).toBe(429);
    expect(rateErr.retryable).toBe(true);
    expect(rateErr.userMessage).toContain("13 seconds");
  });

  it("classifies Google HTTP 400 API_KEY_INVALID and 401/403 as auth_error", () => {
    const err400 = classifyGeminiError(
      400,
      JSON.stringify({
        error: {
          code: 400,
          message: "API key not valid. Please pass a valid API key.",
          status: "INVALID_ARGUMENT",
          details: [{ reason: "API_KEY_INVALID" }],
        },
      })
    );
    expect(err400.code).toBe("auth_error");
    expect(err400.httpStatus).toBe(502);
    expect(err400.retryable).toBe(false);

    const err401 = classifyGeminiError(401, "Unauthorized");
    expect(err401.code).toBe("auth_error");
    expect(err401.httpStatus).toBe(502);
    expect(err401.retryable).toBe(false);
  });

  it("classifies 503 overloaded, 504 timeout, 400 context too large, 400 generic, and unknown", () => {
    const overloaded = classifyGeminiError(
      503,
      JSON.stringify({ error: { code: 503, message: "The model is overloaded.", status: "UNAVAILABLE" } })
    );
    expect(overloaded.code).toBe("overloaded");
    expect(overloaded.httpStatus).toBe(503);
    expect(overloaded.retryable).toBe(true);

    const timeout = classifyGeminiError(504, "Request timed out");
    expect(timeout.code).toBe("timeout");
    expect(timeout.httpStatus).toBe(504);
    expect(timeout.retryable).toBe(true);

    const tooLarge = classifyGeminiError(
      400,
      JSON.stringify({ error: { code: 400, message: "Input token count exceeds max context length" } })
    );
    expect(tooLarge.code).toBe("request_too_large");
    expect(tooLarge.httpStatus).toBe(400);
    expect(tooLarge.retryable).toBe(false);

    const badReq = classifyGeminiError(
      400,
      JSON.stringify({ error: { code: 400, message: "Invalid contents field", status: "INVALID_ARGUMENT" } })
    );
    expect(badReq.code).toBe("bad_request");
    expect(badReq.httpStatus).toBe(400);
    expect(badReq.retryable).toBe(false);

    const unknown = classifyGeminiError(418, "<html><body>Weird proxy failure</body></html>");
    expect(unknown.code).toBe("unknown");
    expect(unknown.httpStatus).toBe(502);
    expect(unknown.retryable).toBe(true);
    expect(unknown.userMessage).not.toContain("<html>");
  });
});

describe("callGemini resilience", () => {
  it("fails fast in 1 fetch call on spend_cap without trying fallback models", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 429,
            message: "Monthly spending cap reached.",
            status: "RESOURCE_EXHAUSTED",
          },
        }),
        { status: 429, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      callGemini({
        apiKey: "test-key",
        model: "gemini-4-neon",
        systemInstruction: "coach",
        contents: [{ role: "user", parts: [{ text: "hello" }] }],
      })
    ).rejects.toMatchObject({
      name: "GeminiApiError",
      code: "spend_cap",
      httpStatus: 429,
      retryable: false,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails fast in 1 fetch call on auth_error", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 400,
            message: "API key not valid.",
            status: "INVALID_ARGUMENT",
            details: [{ reason: "API_KEY_INVALID" }],
          },
        }),
        { status: 400 }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      callGemini({
        apiKey: "bad-key",
        model: "gemini-4-neon",
        systemInstruction: "coach",
        contents: [{ role: "user", parts: [{ text: "hello" }] }],
      })
    ).rejects.toMatchObject({
      name: "GeminiApiError",
      code: "auth_error",
      httpStatus: 502,
      retryable: false,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries same model without google_search when search grounding hits 429", async () => {
    let callCount = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      callCount++;
      const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: unknown[] };
      if (callCount === 1) {
        expect(body.tools).toBeDefined();
        return new Response(
          JSON.stringify({
            error: {
              code: 429,
              message: "Rate limit exceeded for google_search tool",
              status: "RESOURCE_EXHAUSTED",
            },
          }),
          { status: 429 }
        );
      }
      expect(body.tools).toBeUndefined();
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Solid lap!" }] } }],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await callGemini({
      apiKey: "test-key",
      model: "gemini-4-neon",
      systemInstruction: "coach",
      contents: [{ role: "user", parts: [{ text: "analyze lap" }] }],
      enableGoogleSearch: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.text).toBe("Solid lap!");
    expect(result.modelUsed).toBe("gemini-4-neon");
  });

  it("falls back directly to next model when primary model returns 503", async () => {
    const calledUrls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      calledUrls.push(url);
      if (calledUrls.length === 1) {
        return new Response(
          JSON.stringify({ error: { code: 503, message: "Model overloaded", status: "UNAVAILABLE" } }),
          { status: 503 }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Fallback worked" }] } }],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await callGemini({
      apiKey: "test-key",
      model: "gemini-4-neon",
      systemInstruction: "coach",
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(calledUrls[0]).toContain("gemini-4-neon");
    expect(calledUrls[1]).toContain("gemini-helium");
    expect(result.text).toBe("Fallback worked");
    expect(result.modelUsed).toBe("gemini-helium");
  });

  it("rejects with GeminiApiError code timeout when attemptTimeoutMs expires", async () => {
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("The operation timed out");
            err.name = "TimeoutError";
            reject(err);
          });
        })
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      callGemini({
        apiKey: "test-key",
        model: "gemini-4-neon",
        systemInstruction: "coach",
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        attemptTimeoutMs: 25,
        totalBudgetMs: 40,
      })
    ).rejects.toMatchObject({
      name: "GeminiApiError",
      code: "timeout",
      httpStatus: 504,
      retryable: true,
    });
  });
});

describe("shared chatState helpers", () => {
  it("normalizes legacy SQLite UTC timestamps without timezone to ISO Z", () => {
    expect(normalizeUtcTimestamp("2026-12-18 06:37:00")).toBe("2026-12-18T06:37:00Z");
    expect(normalizeUtcTimestamp("2026-12-18 06:37:00.123")).toBe("2026-12-18T06:37:00.123Z");
    expect(normalizeUtcTimestamp("2026-12-18T06:37:00")).toBe("2026-12-18T06:37:00Z");
    expect(normalizeUtcTimestamp("2026-12-18T06:37:00Z")).toBe("2026-12-18T06:37:00Z");
    expect(normalizeUtcTimestamp("  ")).toBe("  ");
    expect(parseUtcTimestampMs("2026-12-18 06:37:00")).toBe(Date.UTC(2026, 11, 18, 6, 37, 0));
  });

  it("computes pending reply status accurately across fresh, stalled, and non-pending states", () => {
    const now = Date.UTC(2026, 11, 18, 6, 40, 0);

    expect(getPendingReplyStatus([], false, now)).toBe("none");
    expect(
      getPendingReplyStatus([{ role: "user", created_at: "2026-12-18T06:39:50Z" }], true, now)
    ).toBe("none");
    expect(
      getPendingReplyStatus([{ role: "assistant", created_at: "2026-12-18T06:30:00Z" }], false, now)
    ).toBe("none");

    // 10s old (and minor -2s clock skew) -> replying_other_device
    expect(
      getPendingReplyStatus([{ role: "user", created_at: "2026-12-18 06:39:50" }], false, now)
    ).toBe("replying_other_device");
    expect(
      getPendingReplyStatus([{ role: "user", created_at: "2026-12-18T06:40:02Z" }], false, now)
    ).toBe("replying_other_device");

    // Exactly at stale threshold or older or invalid -> stalled
    const atThreshold = new Date(now - PENDING_REPLY_STALE_MS).toISOString();
    expect(getPendingReplyStatus([{ role: "user", created_at: atThreshold }], false, now)).toBe(
      "stalled"
    );
    expect(
      getPendingReplyStatus([{ role: "user", created_at: "2026-12-18 06:37:00" }], false, now)
    ).toBe("stalled");
    expect(
      getPendingReplyStatus([{ role: "user", created_at: "not-a-timestamp" }], false, now)
    ).toBe("stalled");
  });
});

describe("buildGeminiContents", () => {
  it("merges consecutive user messages into a single Gemini turn", () => {
    const contents = buildGeminiContents([
      { role: "user", content: "First question" },
      { role: "user", content: "Second question" },
      { role: "assistant", content: "Coach reply" },
      { role: "user", content: "Follow up" },
    ]);

    expect(contents).toEqual([
      { role: "user", parts: [{ text: "First question\n\nSecond question" }] },
      { role: "model", parts: [{ text: "Coach reply" }] },
      { role: "user", parts: [{ text: "Follow up" }] },
    ]);
  });
});

describe("friendlyHttpError", () => {
  it("preserves clean server JSON messages and replaces raw HTML or empty bodies", () => {
    expect(friendlyHttpError(429, "Your Gemini API spend cap has been reached.", false)).toEqual({
      message: "Your Gemini API spend cap has been reached.",
      retryable: false,
    });

    expect(friendlyHttpError(502, "<html><body>Bad Gateway</body></html>").message).toContain(
      "temporarily unavailable"
    );
    expect(friendlyHttpError(401).message).toContain("session has expired");
    expect(friendlyHttpError(429).message).toContain("quota/spend cap");
    expect(friendlyHttpError(504).message).toContain("too long");
    expect(friendlyHttpError(524).message).toContain("too long");
    expect(friendlyHttpError(503).message).toContain("temporarily unavailable");
  });
});

describe("chatRoutes integration", () => {
  it("deletes inserted user message and returns 429 friendly error on Gemini spend cap", async () => {
    const db = createMockChatD1();
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 429,
            message: "Monthly spending cap reached.",
            status: "RESOURCE_EXHAUSTED",
          },
        }),
        { status: 429 }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await chatRoutes.request(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "How were my braking points?" }),
      },
      {
        DB: db,
        GEMINI_API_KEY: "real-key",
        GEMINI_MODEL: "gemini-4-neon",
      } as unknown as Env,
      createMockExecutionCtx()
    );

    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: string; code: string; retryable: boolean };
    expect(body.code).toBe("spend_cap");
    expect(body.retryable).toBe(false);
    expect(body.error).toContain("spend cap");
    expect(db.rows).toHaveLength(0);
  });

  it("persists user and assistant rows with ordered UTC ISO timestamps on success", async () => {
    const db = createMockChatD1();
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Brake slightly earlier at T1." }] } }],
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await chatRoutes.request(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Review Turn 1" }),
      },
      {
        DB: db,
        GEMINI_API_KEY: "real-key",
        GEMINI_MODEL: "gemini-4-neon",
      } as unknown as Env,
      createMockExecutionCtx()
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      user_message: { role: string; created_at: string };
      message: { role: string; content: string; created_at: string };
    };
    expect(body.user_message.created_at).toMatch(/Z$/);
    expect(body.message.created_at).toMatch(/Z$/);
    expect(Date.parse(body.message.created_at)).toBeGreaterThan(
      Date.parse(body.user_message.created_at)
    );
    expect(db.rows).toHaveLength(2);
    expect(db.rows[0].role).toBe("user");
    expect(db.rows[1].role).toBe("assistant");
  });

  it("normalizes legacy SQLite timestamps and includes server_time on GET /", async () => {
    const db = createMockChatD1([
      {
        id: "m1",
        role: "user",
        content: "Stuck question",
        created_at: "2026-12-18 05:00:00",
      },
    ]);

    const res = await chatRoutes.request(
      "/",
      { method: "GET" },
      { DB: db } as unknown as Env,
      createMockExecutionCtx()
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      messages: Array<{ id: string; created_at: string }>;
      server_time: string;
    };
    expect(body.messages[0].created_at).toBe("2026-12-18T05:00:00Z");
    expect(body.server_time).toMatch(/Z$/);
  });

  it("DELETE /:id deletes only when target is the latest unanswered user message", async () => {
    const db = createMockChatD1([
      { id: "u1", role: "user", content: "Old", created_at: "2026-12-18T05:00:00Z" },
      { id: "a1", role: "assistant", content: "Reply", created_at: "2026-12-18T05:00:05Z" },
      { id: "u2", role: "user", content: "Dangling", created_at: "2026-12-18T05:01:00Z" },
    ]);

    // Trying to delete an older/non-latest or assistant message returns deleted: false
    const nonLatestRes = await chatRoutes.request(
      "/u1",
      { method: "DELETE" },
      { DB: db } as unknown as Env,
      createMockExecutionCtx()
    );
    expect(await nonLatestRes.json()).toEqual({ deleted: false });
    expect(db.rows).toHaveLength(3);

    // Deleting the latest dangling user message succeeds
    const latestRes = await chatRoutes.request(
      "/u2",
      { method: "DELETE" },
      { DB: db } as unknown as Env,
      createMockExecutionCtx()
    );
    expect(await latestRes.json()).toEqual({ deleted: true });
    expect(db.rows.map((r) => r.id)).toEqual(["u1", "a1"]);

    // Now the latest message is assistant 'a1', so deleting it returns deleted: false
    const assistantRes = await chatRoutes.request(
      "/a1",
      { method: "DELETE" },
      { DB: db } as unknown as Env,
      createMockExecutionCtx()
    );
    expect(await assistantRes.json()).toEqual({ deleted: false });
    expect(db.rows).toHaveLength(2);
  });

  it("defaults to gemini-helium when GEMINI_MODEL is unset, honors GEMINI_THINKING_LEVEL, and omits temperature", async () => {
    const db = createMockChatD1();
    let capturedUrl = "";
    let capturedBody: {
      generationConfig?: {
        temperature?: number;
        maxOutputTokens?: number;
        thinkingConfig?: { thinkingLevel?: string };
      };
    } = {};

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Try trailing the brake longer." }] } }],
          usageMetadata: {
            promptTokenCount: 1200,
            candidatesTokenCount: 80,
            thoughtsTokenCount: 40,
            totalTokenCount: 1320,
          },
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await chatRoutes.request(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Any tips for Turn 3?" }),
      },
      {
        DB: db,
        GEMINI_API_KEY: "real-key",
        GEMINI_THINKING_LEVEL: " high ",
      } as unknown as Env,
      createMockExecutionCtx()
    );

    expect(res.status).toBe(200);
    expect(capturedUrl).toContain("models/gemini-helium:generateContent");
    expect(capturedBody.generationConfig?.thinkingConfig).toEqual({ thinkingLevel: "HIGH" });
    expect(capturedBody.generationConfig?.temperature).toBeUndefined();
    expect(capturedBody.generationConfig?.maxOutputTokens).toBe(8192);
  });
});

describe("Gemini Helium & future-proofing safeguards", () => {
  it("defaults to gemini-helium and lists gemini-helium first in DEFAULT_FALLBACK_MODELS", () => {
    expect(DEFAULT_GEMINI_MODEL).toBe("gemini-helium");
    expect(DEFAULT_FALLBACK_MODELS[0]).toBe("gemini-helium");
    expect(DEFAULT_FALLBACK_MODELS).not.toContain("gemini-3.5-flash");
  });

  it("sends thinkingConfig and omits temperature on gemini-helium for MEDIUM and MINIMAL", async () => {
    const bodies: Array<{ generationConfig?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "ok" }] } }],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    await callGemini({
      apiKey: "test-key",
      model: "gemini-helium",
      systemInstruction: "coach",
      contents: [{ role: "user", parts: [{ text: "hello" }] }],
      thinkingLevel: "MEDIUM",
      temperature: 0.65,
    });

    await callGemini({
      apiKey: "test-key",
      model: "gemini-helium",
      systemInstruction: "summarizer",
      contents: [{ role: "user", parts: [{ text: "summarize" }] }],
      thinkingLevel: "MINIMAL",
      temperature: 0.2,
    });

    expect(bodies[0].generationConfig?.thinkingConfig).toEqual({ thinkingLevel: "MEDIUM" });
    expect("temperature" in (bodies[0].generationConfig ?? {})).toBe(false);
    expect(bodies[1].generationConfig?.thinkingConfig).toEqual({ thinkingLevel: "MINIMAL" });
    expect("temperature" in (bodies[1].generationConfig ?? {})).toBe(false);
  });

  it("sends thinkingConfig and omits temperature for unknown future models", async () => {
    const bodies: Array<{ generationConfig?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "future ok" }] } }],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    await callGemini({
      apiKey: "test-key",
      model: "gemini-lithium",
      systemInstruction: "coach",
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
      thinkingLevel: "MEDIUM",
      temperature: 0.5,
    });

    await callGemini({
      apiKey: "test-key",
      model: "gemini-5-flash",
      systemInstruction: "coach",
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
      thinkingLevel: "HIGH",
      temperature: 0.5,
    });

    expect(bodies[0].generationConfig?.thinkingConfig).toEqual({ thinkingLevel: "MEDIUM" });
    expect("temperature" in (bodies[0].generationConfig ?? {})).toBe(false);
    expect(bodies[1].generationConfig?.thinkingConfig).toEqual({ thinkingLevel: "HIGH" });
    expect("temperature" in (bodies[1].generationConfig ?? {})).toBe(false);
  });

  it("omits thinkingConfig and forwards temperature for legacy gemini-2.5 models", async () => {
    let capturedBody: { generationConfig?: Record<string, unknown> } = {};
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "legacy ok" }] } }],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    await callGemini({
      apiKey: "test-key",
      model: "gemini-2.5-flash",
      systemInstruction: "coach",
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
      thinkingLevel: "MEDIUM",
      temperature: 0.25,
    });

    expect(capturedBody.generationConfig?.thinkingConfig).toBeUndefined();
    expect(capturedBody.generationConfig?.temperature).toBe(0.25);
  });

  it("clamps MINIMAL and XHIGH thinking levels across fallback models", async () => {
    expect(resolveThinkingLevelForModel("gemini-helium", "MINIMAL")).toBe("MINIMAL");
    expect(resolveThinkingLevelForModel("gemini-4-hydrogen", "MINIMAL")).toBe("LOW");
    expect(resolveThinkingLevelForModel("gemini-4-neon", "MINIMAL")).toBe("LOW");
    expect(resolveThinkingLevelForModel("gemini-3.8-flash", "MINIMAL")).toBe("LOW");
    expect(resolveThinkingLevelForModel("gemini-3.8-flash", "XHIGH")).toBe("HIGH");
    expect(resolveThinkingLevelForModel("gemini-4-carbon", "XHIGH")).toBe("HIGH");
    expect(resolveThinkingLevelForModel("gemini-2.5-flash", "MEDIUM")).toBeUndefined();

    const calls: Array<{ url: string; thinkingLevel?: string }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        generationConfig?: { thinkingConfig?: { thinkingLevel?: string } };
      };
      calls.push({
        url,
        thinkingLevel: body.generationConfig?.thinkingConfig?.thinkingLevel,
      });
      if (calls.length < 4) {
        return new Response(
          JSON.stringify({ error: { code: 503, message: "Overloaded", status: "UNAVAILABLE" } }),
          { status: 503 }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "recovered" }] } }],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await callGemini({
      apiKey: "test-key",
      model: "gemini-helium",
      fallbackModels: ["gemini-4-hydrogen", "gemini-4-neon", "gemini-3.8-flash"],
      systemInstruction: "summarizer",
      contents: [{ role: "user", parts: [{ text: "summarize" }] }],
      thinkingLevel: "MINIMAL",
      enableGoogleSearch: false,
    });

    expect(calls.map((c) => c.thinkingLevel)).toEqual(["MINIMAL", "LOW", "LOW", "LOW"]);
    expect(result.modelUsed).toBe("gemini-3.8-flash");
  });

  it("self-heals HTTP 400 on thinkingConfig/thinkingLevel (even mentioning thinking tokens) while failing fast on unrelated 400", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bodies: Array<{ generationConfig?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({
            error: {
              code: 400,
              message: "Invalid thinkingConfig.thinkingLevel: thinking tokens unsupported on this model",
              status: "INVALID_ARGUMENT",
            },
          }),
          { status: 400 }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "healed thinking" }] } }],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await callGemini({
      apiKey: "test-key",
      model: "gemini-future",
      systemInstruction: "coach",
      contents: [{ role: "user", parts: [{ text: "hello" }] }],
      thinkingLevel: "HIGH",
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodies[0].generationConfig?.thinkingConfig).toEqual({ thinkingLevel: "HIGH" });
    expect(bodies[1].generationConfig?.thinkingConfig).toBeUndefined();
    expect(result.text).toBe("healed thinking");
    expect(warnSpy).toHaveBeenCalledTimes(1);

    const badReqMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 400,
            message: "Invalid contents field",
            status: "INVALID_ARGUMENT",
          },
        }),
        { status: 400 }
      )
    );
    vi.stubGlobal("fetch", badReqMock);

    await expect(
      callGemini({
        apiKey: "test-key",
        model: "gemini-future",
        systemInstruction: "coach",
        contents: [{ role: "user", parts: [{ text: "bad" }] }],
      })
    ).rejects.toMatchObject({
      code: "bad_request",
      httpStatus: 400,
    });
    expect(badReqMock).toHaveBeenCalledTimes(1);
  });

  it("self-heals HTTP 400 on unsupported google_search tool once per model", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bodies: Array<{ tools?: unknown[] }> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({
            error: {
              code: 400,
              message: "Tool google_search is not supported for this model.",
              status: "INVALID_ARGUMENT",
            },
          }),
          { status: 400 }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "healed search" }] } }],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await callGemini({
      apiKey: "test-key",
      model: "gemini-future",
      systemInstruction: "coach",
      contents: [{ role: "user", parts: [{ text: "hello" }] }],
      enableGoogleSearch: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodies[0].tools).toBeDefined();
    expect(bodies[1].tools).toBeUndefined();
    expect(result.text).toBe("healed search");
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("parses usageMetadata into result.usage when present and omits it when absent", async () => {
    const fetchWithUsage = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "with usage" }] } }],
          usageMetadata: {
            promptTokenCount: 500,
            candidatesTokenCount: 150,
            thoughtsTokenCount: 60,
            cachedContentTokenCount: 400,
            totalTokenCount: 710,
          },
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", fetchWithUsage);

    const resWith = await callGemini({
      apiKey: "test-key",
      model: "gemini-helium",
      systemInstruction: "coach",
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
    });
    expect(resWith.usage).toEqual({
      promptTokenCount: 500,
      candidatesTokenCount: 150,
      thoughtsTokenCount: 60,
      cachedContentTokenCount: 400,
      totalTokenCount: 710,
    });

    const fetchWithoutUsage = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "without usage" }] } }],
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", fetchWithoutUsage);

    const resWithout = await callGemini({
      apiKey: "test-key",
      model: "gemini-helium",
      systemInstruction: "coach",
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
    });
    expect(resWithout.usage).toBeUndefined();
  });

  it("normalizes thinking level and parses fallback model lists cleanly", () => {
    expect(normalizeThinkingLevel(" minimal ")).toBe("MINIMAL");
    expect(normalizeThinkingLevel("Low")).toBe("LOW");
    expect(normalizeThinkingLevel("XHIGH")).toBe("XHIGH");
    expect(normalizeThinkingLevel("ultra", "HIGH")).toBe("HIGH");
    expect(normalizeThinkingLevel(undefined)).toBe("MEDIUM");
    expect(normalizeThinkingLevel("   ")).toBe("MEDIUM");

    expect(parseFallbackModels(" gemini-helium , gemini-4-neon, , gemini-helium ")).toEqual([
      "gemini-helium",
      "gemini-4-neon",
    ]);
    expect(parseFallbackModels("")).toEqual([...DEFAULT_FALLBACK_MODELS]);
    expect(parseFallbackModels(" , , ")).toEqual([...DEFAULT_FALLBACK_MODELS]);
    expect(parseFallbackModels(undefined)).toEqual([...DEFAULT_FALLBACK_MODELS]);
  });
});

function createMockToolBucket() {
  const store = new Map<
    string,
    { body: ArrayBuffer; httpMetadata?: { contentType?: string; contentEncoding?: string } }
  >();
  return {
    bucket: {
      async put(
        key: string,
        value: ArrayBuffer | string,
        opts?: { httpMetadata?: { contentType?: string; contentEncoding?: string } }
      ) {
        const body =
          typeof value === "string" ? new TextEncoder().encode(value).buffer : value;
        store.set(key, { body, httpMetadata: opts?.httpMetadata });
      },
      async get(key: string) {
        const entry = store.get(key);
        if (!entry) return null;
        return {
          httpMetadata: entry.httpMetadata,
          async arrayBuffer() {
            return entry.body;
          },
        };
      },
    } as unknown as R2Bucket,
  };
}

async function gzipJsonBuf(obj: unknown): Promise<ArrayBuffer> {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

describe("Gemini multi-turn Function Calling & 60Hz telemetry tools", () => {
  it("preserves thought, thoughtSignature, and functionCall.id across tool rounds and aggregates usage", async () => {
    const capturedBodies: Array<{
      contents?: Array<{ role: string; parts: Array<Record<string, unknown>> }>;
      tools?: Array<Record<string, unknown>>;
    }> = [];

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? "{}")));
      if (capturedBodies.length === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { text: "Checking lap 4 T1...", thought: true, thoughtSignature: "sig_thought_1" },
                    {
                      functionCall: {
                        id: "fc-123",
                        name: "get_telemetry_trace_slice",
                        args: { session_id: "gp-60", lap_numbers: [4], corner_query: "T1" },
                      },
                      thoughtSignature: "sig_fc_123",
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 40, thoughtsTokenCount: 25, totalTokenCount: 1065 },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: "Your feet overlapped for 180ms into T1." }],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 1400, candidatesTokenCount: 60, thoughtsTokenCount: 15, totalTokenCount: 1475 },
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await callGemini({
      apiKey: "test-key",
      model: "gemini-helium",
      systemInstruction: "coach",
      contents: [{ role: "user", parts: [{ text: "Check my pedal overlap" }] }],
      enableGoogleSearch: true,
      functionDeclarations: [
        {
          name: "get_telemetry_trace_slice",
          description: "Get 60Hz slice",
          parameters: { type: "object", properties: { session_id: { type: "string" } }, required: ["session_id"] },
        },
      ],
      toolExecutor: async (call) => ({
        response: { ok: true, calledWith: call.args },
        sources: [{ type: "telemetry", title: "60Hz Trace: Zandvoort GP · L4 (T1)" }],
      }),
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(capturedBodies[0].tools).toHaveLength(2);
    expect(capturedBodies[1].contents![1]).toEqual({
      role: "model",
      parts: [
        { text: "Checking lap 4 T1...", thought: true, thoughtSignature: "sig_thought_1" },
        {
          functionCall: {
            id: "fc-123",
            name: "get_telemetry_trace_slice",
            args: { session_id: "gp-60", lap_numbers: [4], corner_query: "T1" },
          },
          thoughtSignature: "sig_fc_123",
        },
      ],
    });
    expect(capturedBodies[1].contents![2]).toEqual({
      role: "user",
      parts: [
        {
          functionResponse: {
            id: "fc-123",
            name: "get_telemetry_trace_slice",
            response: { ok: true, calledWith: { session_id: "gp-60", lap_numbers: [4], corner_query: "T1" } },
          },
        },
      ],
    });
    expect(result.usage).toEqual({
      promptTokenCount: 2400,
      candidatesTokenCount: 100,
      thoughtsTokenCount: 40,
      totalTokenCount: 2540,
    });
    expect(result.toolSources).toEqual([
      { type: "telemetry", title: "60Hz Trace: Zandvoort GP · L4 (T1)" },
    ]);
    expect(result.text).toBe("Your feet overlapped for 180ms into T1.");
  });

  it("drops google_search while keeping functionDeclarations if model rejects multi-tool search with HTTP 400", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bodies: Array<{ tools?: Array<Record<string, unknown>> }> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({
            error: {
              code: 400,
              message: "Multiple tools combining google_search with function declarations are not supported.",
              status: "INVALID_ARGUMENT",
            },
          }),
          { status: 400 }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Tools still work!" }] } }],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await callGemini({
      apiKey: "test-key",
      model: "gemini-future",
      systemInstruction: "coach",
      contents: [{ role: "user", parts: [{ text: "Check T1" }] }],
      enableGoogleSearch: true,
      functionDeclarations: [
        {
          name: "analyze_session_corners",
          description: "Scan corners",
          parameters: { type: "object", properties: { session_id: { type: "string" } }, required: ["session_id"] },
        },
      ],
      toolExecutor: async () => ({ response: { ok: true } }),
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodies[0].tools).toHaveLength(2);
    expect(bodies[1].tools).toEqual([
      {
        functionDeclarations: [
          {
            name: "analyze_session_corners",
            description: "Scan corners",
            parameters: { type: "object", properties: { session_id: { type: "string" } }, required: ["session_id"] },
          },
        ],
      },
    ]);
    expect(result.text).toBe("Tools still work!");
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("lets chatRoutes query a non-highlighted 60Hz GP session, guard wide trace slices, fall back to legacy 650pt, and attach provenance chips", async () => {
    const { bucket } = createMockToolBucket();

    const gpTraceFull: FullLapTrace60Hz = {
      version: 1,
      lap_number: 4,
      sample_count: 420,
      d: Array.from({ length: 420 }, (_, i) => i * 2),
      t: Array.from({ length: 420 }, (_, i) => i * 0.016),
      spd: Array.from({ length: 420 }, (_, i) => (i > 150 && i < 200 ? 95 : 260)),
      thr: Array.from({ length: 420 }, (_, i) => (i >= 140 && i <= 155 ? 20.5 : i > 200 ? 95 : 0)),
      brk: Array.from({ length: 420 }, (_, i) => (i >= 135 && i <= 170 ? 82.3 : 0)),
      str: Array.from({ length: 420 }, (_, i) => (i >= 150 && i <= 210 ? 0.3 : 0)),
      g: Array.from({ length: 420 }, () => 4),
      rpm: Array.from({ length: 420 }, () => 11000),
      ers: Array.from({ length: 420 }, () => 75),
      ers_mode: Array.from({ length: 420 }, () => 1),
      aero: Array.from({ length: 420 }, () => 0),
      ot: Array.from({ length: 420 }, () => 0),
      gx: Array.from({ length: 420 }, () => -1.2),
      gy: Array.from({ length: 420 }, () => 2.1),
      x: Array.from({ length: 420 }, (_, i) => i * 2),
      y: Array.from({ length: 420 }, () => 0),
      slip: [
        Array.from({ length: 420 }, (_, i) => (i === 148 ? -0.25 : 0)),
        Array.from({ length: 420 }, () => 0),
        Array.from({ length: 420 }, () => 0),
        Array.from({ length: 420 }, () => 0),
      ],
      tyre_t: [
        Array.from({ length: 420 }, () => 99),
        Array.from({ length: 420 }, () => 96),
        Array.from({ length: 420 }, () => 101),
        Array.from({ length: 420 }, () => 97),
      ],
      terrain: [
        Array.from({ length: 420 }, (_, i) => (i === 160 ? 1 : 0)),
        Array.from({ length: 420 }, () => 0),
        Array.from({ length: 420 }, () => 0),
        Array.from({ length: 420 }, () => 0),
      ],
    };
    await putRawGzippedFullLapTrace(bucket, "gp-60", 4, await gzipJsonBuf(gpTraceFull));

    await putTraceBundle(bucket, "traces/leg-650.json", [
      {
        lap_number: 1,
        points: [
          { d: 100, t: 1.5, spd: 280, thr: 100, brk: 0, str: 0, g: 7, rpm: 11500, ers: 90, aero: 1, ot: 0, gx: 0.3, gy: 0, x: 0, y: 0, hi: 0 },
          { d: 200, t: 3.1, spd: 120, thr: 10, brk: 80, str: 0.2, g: 3, rpm: 9800, ers: 88, aero: 0, ot: 0, gx: -3.2, gy: 1.9, x: 50, y: 10, hi: 1 },
        ],
      },
    ]);

    const sessions = [
      {
        id: "tt-1",
        game_display_name: "EA Sports F1 25",
        filename: "tt.csv",
        car_id: "Haas '26",
        track_raw: "melbourne",
        track_city: "Melbourne",
        track_length_m: 5278,
        regulation_year: "2026",
        session_type: "TIME TRIAL",
        recorded_at: "2026-12-19T12:00:00Z",
        weather: "Clear",
        track_temp_c: 30,
        air_temp_c: 20,
        best_lap_s: 78.2,
        valid_lap_count: 1,
        total_lap_count: 1,
        user_notes: "",
        setup_json: "{}",
        assists_json: "{}",
        constant_groups_json: JSON.stringify({ "Session & Rules": { "Start Grid Position": "P1" } }),
        events_json: "[]",
        trace_resolution: "60hz",
        r2_trace_key: "traces/tt-1.json",
      },
      {
        id: "gp-60",
        game_display_name: "EA Sports F1 25",
        filename: "gp.csv",
        car_id: "Haas '26",
        track_raw: "zandvoort",
        track_city: "Zandvoort",
        track_length_m: 4259,
        regulation_year: "2026",
        session_type: "GP",
        recorded_at: "2026-12-18T12:00:00Z",
        weather: "Clear",
        track_temp_c: 33,
        air_temp_c: 22,
        best_lap_s: 72.1,
        valid_lap_count: 1,
        total_lap_count: 1,
        user_notes: "",
        setup_json: "{}",
        assists_json: "{}",
        constant_groups_json: JSON.stringify({ "Session & Rules": { "Start Grid Position": "P12", "Session Length": "Medium (25%)" } }),
        events_json: JSON.stringify([{ lap: 4, distance_m: 310, category: "PIT", message: "Entered pit lane" }]),
        trace_resolution: "60hz",
        r2_trace_key: "traces/gp-60.json",
      },
      {
        id: "leg-650",
        game_display_name: "EA Sports F1 25",
        filename: "legacy.csv",
        car_id: "Aston Martin '25",
        track_raw: "monza",
        track_city: "Monza",
        track_length_m: 5793,
        regulation_year: "2025",
        session_type: "FP",
        recorded_at: "2026-12-10T12:00:00Z",
        weather: "Clear",
        track_temp_c: 28,
        air_temp_c: 21,
        best_lap_s: 81.4,
        valid_lap_count: 1,
        total_lap_count: 1,
        user_notes: "",
        setup_json: "{}",
        assists_json: "{}",
        constant_groups_json: "{}",
        events_json: "[]",
        trace_resolution: "adaptive_650",
        r2_trace_key: "traces/leg-650.json",
      },
    ];

    const gpLap = {
      id: "l-gp-4",
      session_id: "gp-60",
      lap_number: 4,
      lap_time_s: 72.1,
      is_valid: 1,
      is_partial: 0,
      is_best: 1,
      coverage_pct: 100,
      compound: "C5 (Soft)",
      tyre_age: 4,
      fuel_start_kg: 18,
      fuel_end_kg: 16.2,
      wear_fl_pct: 12,
      wear_fr_pct: 9,
      wear_rl_pct: 10,
      wear_rr_pct: 8,
      max_speed_kph: 318,
      avg_tyre_temp_c: 99,
      max_tyre_temp_c: 106,
      ers_end_pct: 45,
      pos_end: 6,
      lockup_events: 1,
      wheelspin_events: 0,
      corner_metrics_json: JSON.stringify([
        {
          corner_index: 1,
          name: "T1 (Tarzanbocht)",
          start_dist_m: 260,
          apex_dist_m: 340,
          exit_dist_m: 440,
          entry_speed_kph: 260,
          min_speed_kph: 95,
          exit_speed_kph: 210,
          brake_start_m: 265,
          max_brake_pct: 92,
          min_gear: 3,
          throttle_on_m: 410,
          entry_overlap_ms: 210,
          exit_overlap_ms: 90,
          peak_overlap_pct: 20.5,
          coast_ms: 120,
          coast_m: 5,
          trail_brake_dist_m: 38,
          lockup_wheels: ["FL"],
          wheelspin_wheels: [],
          kerb_used: true,
        },
      ]),
      input_metrics_json: JSON.stringify({
        pedal_overlap_ms: 300,
        pedal_overlap_m: 15,
        pedal_overlap_events: 1,
        peak_overlap_pct: 20.5,
        brake_drag_ms: 0,
        brake_drag_max_pct: 0,
        coast_ms: 120,
        coast_m: 5,
        aero_open_pct: 32,
        overtake_used_ms: 500,
      }),
    };

    const msgRows: Array<Record<string, unknown>> = [];
    const customDb = {
      prepare(sql: string) {
        let params: unknown[] = [];
        const stmt = {
          bind(...args: unknown[]) {
            params = args;
            return stmt;
          },
          async first<T = Record<string, unknown>>() {
            if (sql.includes("FROM driver_profile")) {
              return { id: 1, display_name: "Jeff", rig_notes: "Wheel", goals: "Fun", coaching_tone: "Friendly", latest_assists_json: "{}", track_pbs_json: "{}" } as T;
            }
            if (sql.includes("FROM sessions WHERE id = ?")) {
              return (sessions.find((s) => s.id === params[0]) ?? null) as T | null;
            }
            return null;
          },
          async all<T = Record<string, unknown>>() {
            if (sql.includes("FROM sessions")) return { results: sessions as T[] };
            if (sql.includes("FROM laps WHERE session_id = ?")) {
              if (params[0] === "gp-60") return { results: [gpLap] as T[] };
              return { results: [] as T[] };
            }
            if (sql.includes("FROM chat_messages") && sql.includes("WHERE is_summarized = 0")) {
              return { results: msgRows.map((m) => ({ role: m.role, content: m.content })) as T[] };
            }
            return { results: [] as T[] };
          },
          async run() {
            if (sql.startsWith("INSERT INTO chat_messages") && sql.includes("'user'")) {
              msgRows.push({ role: "user", content: params[1] });
            } else if (sql.startsWith("INSERT INTO chat_messages") && sql.includes("'assistant'")) {
              msgRows.push({ role: "assistant", content: params[1], sources: params[4] });
            }
            return { success: true };
          },
        };
        return stmt;
      },
    } as unknown as D1Database;

    const roundBodies: Array<{ system_instruction?: { parts: Array<{ text: string }> }; contents?: Array<{ role: string; parts: Array<Record<string, unknown>> }> }> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}"));
      roundBodies.push(parsed);
      if (roundBodies.length === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { functionCall: { id: "c1", name: "get_session_overview", args: { session_id: "gp-60" } } },
                    { functionCall: { id: "c2", name: "analyze_session_corners", args: { session_id: "gp-60" } } },
                    { functionCall: { id: "c3", name: "get_telemetry_trace_slice", args: { session_id: "gp-60", lap_numbers: [4], corner_query: "T1" } } },
                    { functionCall: { id: "c4", name: "get_telemetry_trace_slice", args: { session_id: "gp-60", lap_numbers: [4], start_dist_m: 0, end_dist_m: 840 } } },
                    { functionCall: { id: "c5", name: "get_telemetry_trace_slice", args: { session_id: "leg-650", lap_numbers: [1], start_dist_m: 0, end_dist_m: 300 } } },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: "At Zandvoort T1 on Lap 4 you had 210ms entry overlap and FL lockup." }],
              },
            },
          ],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    // Highlight tt-1 (NOT gp-60!) and ask about Zandvoort GP pedal overlap
    const res = await chatRoutes.request(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Were my feet overlapping at Zandvoort GP?",
          session_id: "tt-1",
          lap_numbers: [1],
        }),
      },
      {
        DB: customDb,
        TELEMETRY_BUCKET: bucket,
        GEMINI_API_KEY: "real-key",
        GEMINI_MODEL: "gemini-helium",
      } as unknown as Env,
      createMockExecutionCtx()
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      message: { content: string; grounding_sources: GroundingSource[] };
    };

    // Tier-1 system prompt exposes session IDs, resolution tags, rules, wear split, pos, and events
    const sysText = roundBodies[0].system_instruction?.parts[0]?.text ?? "";
    expect(sysText).toContain("id=gp-60 | 60Hz");
    expect(sysText).toContain("Grid P12");
    expect(sysText).toContain("Entered pit lane");
    expect(sysText).toContain("12/9/10/8%");

    // Verify tool responses sent back in round 2
    const toolResParts = roundBodies[1].contents![2].parts.map(
      (p) => p.functionResponse as { id: string; name: string; response: Record<string, unknown> }
    );
    expect(toolResParts[0].response.session_id).toBe("gp-60");
    expect((toolResParts[1].response.corners as string[])[0]).toContain("T1 (Tarzanbocht)");
    // Raw 60Hz slice for T1 (~200-500m -> 151 frames, un-strided!)
    const t1Slice = (toolResParts[2].response.slices as Array<Record<string, unknown>>)[0];
    expect(t1Slice.source_resolution).toBe("60hz");
    expect(t1Slice.was_strided).toBe(false);
    expect(String(t1Slice.csv)).toContain("20.5,82.3");
    // Wide window guardrail (>320 frames -> strided with overlap/zoom hint!)
    const wideSlice = (toolResParts[3].response.slices as Array<Record<string, unknown>>)[0];
    expect(wideSlice.was_strided).toBe(true);
    expect(wideSlice.frames_returned).toBe(320);
    expect(String(wideSlice.zoom_hint)).toContain("start_dist_m");
    // Legacy 650pt fallback
    const legacySlice = (toolResParts[4].response.slices as Array<Record<string, unknown>>)[0];
    expect(legacySlice.source_resolution).toBe("adaptive_650");

    // Provenance chips surfaced cleanly
    const titles = body.message.grounding_sources.map((s) => s.title);
    expect(titles.some((t) => t.startsWith("60Hz Corner & Pedal Scan: Zandvoort GP"))).toBe(true);
    expect(titles.some((t) => t.startsWith("60Hz Trace: Zandvoort GP · L4 (T1)"))).toBe(true);
    expect(titles.some((t) => t.startsWith("Trace (650pt fallback): Monza FP"))).toBe(true);
  });
});

import { detectExplicitWebSearchIntent } from "../src/worker/services/webSearch";
import type { ChatPageResponse, ChatSendResponse, ChatSyncResponse } from "../src/shared/types";

interface FullMockPendingRow {
  id: string;
  user_message_id: string;
  action_type: "web_search" | "save_knowledge";
  status: "pending" | "approved" | "declined" | "expired";
  payload_json: string;
  continuation_json: string;
  created_at: string;
  updated_at: string;
}

interface FullMockDocRow {
  id: string;
  title: string;
  category: string;
  source_filename: string;
  content_preview: string;
  chunk_count: number;
  source_type: "user" | "coach";
  full_content: string;
  source_urls_json: string;
  created_at: string;
  updated_at: string;
}

function createFullMockCoachD1(initial?: {
  messages?: Array<Partial<ChatRow>>;
  docs?: FullMockDocRow[];
  memoryCount?: number;
}) {
  let nextRowId = 1;
  const messages: ChatRow[] = (initial?.messages ?? []).map((r) => ({
    rowid: nextRowId++,
    id: r.id ?? crypto.randomUUID(),
    role: r.role ?? "user",
    content: r.content ?? "",
    attached_session_id: r.attached_session_id ?? null,
    attached_lap_numbers_json: r.attached_lap_numbers_json ?? "[]",
    grounding_sources_json: r.grounding_sources_json ?? "[]",
    is_summarized: r.is_summarized ?? 0,
    created_at: r.created_at ?? new Date().toISOString(),
  }));
  const pendingActions: FullMockPendingRow[] = [];
  const docs: FullMockDocRow[] = [...(initial?.docs ?? [])];
  const chunks: Array<{
    id: string;
    doc_id: string;
    doc_title: string;
    chunk_index: number;
    content: string;
  }> = [];
  const memoryCount = initial?.memoryCount ?? 0;

  const sortDesc = (list: ChatRow[]) =>
    [...list].sort((a, b) => {
      if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
      return b.rowid - a.rowid;
    });

  const makeStmt = (sql: string) => {
    let params: unknown[] = [];
    const stmt = {
      bind(...args: unknown[]) {
        params = args;
        return stmt;
      },
      async first<T = Record<string, unknown>>() {
        if (sql.includes("FROM pending_coach_actions") && sql.includes("WHERE id = ?")) {
          return (
            pendingActions.find((p) => p.id === params[0] && p.status === "pending") ?? null
          ) as T | null;
        }
        if (sql.includes("FROM pending_coach_actions") && sql.includes("WHERE status = 'pending'")) {
          const active = pendingActions
            .filter((p) => p.status === "pending")
            .sort((a, b) => b.created_at.localeCompare(a.created_at));
          return (active[0] ?? null) as T | null;
        }
        if (sql.includes("SELECT id, created_at FROM chat_messages")) {
          const top = sortDesc(messages)[0] ?? null;
          return (top ? { id: top.id, created_at: top.created_at } : null) as T | null;
        }
        if (sql.includes("SELECT id, role FROM chat_messages")) {
          const top = sortDesc(messages)[0] ?? null;
          return (top ? { id: top.id, role: top.role } : null) as T | null;
        }
        if (sql.includes("COUNT(*) as cnt FROM memory_summaries")) {
          return { cnt: memoryCount } as T;
        }
        if (sql.includes("COUNT(*) as cnt FROM chat_messages")) {
          return { cnt: messages.filter((m) => m.is_summarized === 0).length } as T;
        }
        if (sql.includes("FROM driver_profile")) {
          return {
            id: 1,
            display_name: "Jeff",
            rig_notes: "Wheel",
            goals: "Fun hobby sim racing",
            coaching_tone: "Friendly",
            latest_assists_json: "{}",
            track_pbs_json: "{}",
          } as T;
        }
        if (sql.includes("FROM knowledge_docs") && sql.includes("WHERE id = ?")) {
          return (docs.find((d) => d.id === params[0]) ?? null) as T | null;
        }
        if (sql.includes("FROM knowledge_docs") && sql.includes("LOWER(title) = LOWER(?)")) {
          const needle = String(params[0] ?? "").toLowerCase();
          return (docs.find((d) => d.title.toLowerCase() === needle) ?? null) as T | null;
        }
        return null;
      },
      async all<T = Record<string, unknown>>() {
        if (sql.includes("FROM chat_messages") && sql.includes("(created_at < ?)")) {
          const [beforeCreatedAt, , beforeId, limitPlus] = params as [string, string, string, number];
          const filtered = sortDesc(messages).filter(
            (m) =>
              m.created_at < beforeCreatedAt ||
              (m.created_at === beforeCreatedAt && m.id < beforeId)
          );
          return { results: filtered.slice(0, limitPlus) as unknown as T[] };
        }
        if (sql.includes("FROM chat_messages") && sql.includes("WHERE is_summarized = 0")) {
          const unsummarized = sortDesc(messages.filter((m) => m.is_summarized === 0)).slice(0, 20);
          return {
            results: unsummarized.map((m) => ({ role: m.role, content: m.content })) as T[],
          };
        }
        if (sql.includes("FROM chat_messages")) {
          const limitPlus = typeof params[0] === "number" ? params[0] : 31;
          return { results: sortDesc(messages).slice(0, limitPlus) as unknown as T[] };
        }
        if (sql.includes("FROM knowledge_docs")) {
          return { results: [...docs] as unknown as T[] };
        }
        if (sql.includes("FROM knowledge_chunks") && sql.includes("WHERE doc_id = ?")) {
          return {
            results: chunks
              .filter((c) => c.doc_id === params[0])
              .sort((a, b) => a.chunk_index - b.chunk_index) as unknown as T[],
          };
        }
        return { results: [] as T[] };
      },
      async run() {
        if (sql.startsWith("INSERT INTO chat_messages") && sql.includes("'user'")) {
          const [id, content, attachedSessionId, lapNumbersJson, createdAt] = params as [
            string,
            string,
            string | null,
            string,
            string,
          ];
          messages.push({
            rowid: nextRowId++,
            id,
            role: "user",
            content,
            attached_session_id: attachedSessionId,
            attached_lap_numbers_json: lapNumbersJson,
            grounding_sources_json: "[]",
            is_summarized: 0,
            created_at: createdAt,
          });
        } else if (sql.startsWith("INSERT INTO chat_messages") && sql.includes("'assistant'")) {
          const [id, content, attachedSessionId, lapNumbersJson, sourcesJson, createdAt] =
            params as [string, string, string | null, string, string, string];
          messages.push({
            rowid: nextRowId++,
            id,
            role: "assistant",
            content,
            attached_session_id: attachedSessionId,
            attached_lap_numbers_json: lapNumbersJson,
            grounding_sources_json: sourcesJson,
            is_summarized: 0,
            created_at: createdAt,
          });
        } else if (sql.startsWith("DELETE FROM chat_messages WHERE id = ?")) {
          const idx = messages.findIndex((m) => m.id === params[0]);
          if (idx >= 0) messages.splice(idx, 1);
        } else if (sql.startsWith("INSERT INTO pending_coach_actions")) {
          const [id, user_message_id, action_type, payload_json, continuation_json, created_at, updated_at] =
            params as [string, string, "web_search" | "save_knowledge", string, string, string, string];
          pendingActions.push({
            id,
            user_message_id,
            action_type,
            status: "pending",
            payload_json,
            continuation_json,
            created_at,
            updated_at,
          });
        } else if (sql.startsWith("UPDATE pending_coach_actions SET status = 'expired'") && sql.includes("user_message_id")) {
          const [updatedAt, userMsgId] = params as [string, string];
          for (const p of pendingActions) {
            if (p.user_message_id === userMsgId && p.status === "pending") {
              p.status = "expired";
              p.updated_at = updatedAt;
            }
          }
        } else if (sql.startsWith("UPDATE pending_coach_actions SET status = 'expired'")) {
          const [updatedAt] = params as [string];
          for (const p of pendingActions) {
            if (p.status === "pending") {
              p.status = "expired";
              p.updated_at = updatedAt;
            }
          }
        } else if (sql.startsWith("UPDATE pending_coach_actions SET status = 'pending'")) {
          const [updatedAt, id] = params as [string, string];
          const p = pendingActions.find((x) => x.id === id);
          if (p) {
            p.status = "pending";
            p.updated_at = updatedAt;
          }
        } else if (sql.startsWith("UPDATE pending_coach_actions SET status = ?")) {
          const [status, updatedAt, id] = params as ["approved" | "declined", string, string];
          const p = pendingActions.find((x) => x.id === id);
          if (p) {
            p.status = status;
            p.updated_at = updatedAt;
          }
        } else if (sql.startsWith("INSERT INTO knowledge_docs")) {
          const [
            id,
            title,
            category,
            source_filename,
            content_preview,
            chunk_count,
            source_type,
            full_content,
            source_urls_json,
            created_at,
            updated_at,
          ] = params as [
            string,
            string,
            string,
            string,
            string,
            number,
            "user" | "coach",
            string,
            string,
            string,
            string,
          ];
          docs.push({
            id,
            title,
            category,
            source_filename,
            content_preview,
            chunk_count,
            source_type,
            full_content,
            source_urls_json,
            created_at,
            updated_at,
          });
        } else if (sql.startsWith("UPDATE knowledge_docs")) {
          const [
            title,
            category,
            content_preview,
            chunk_count,
            full_content,
            source_urls_json,
            updated_at,
            id,
          ] = params as [string, string, string, number, string, string, string, string];
          const target = docs.find((d) => d.id === id);
          if (target) {
            target.title = title;
            target.category = category;
            target.content_preview = content_preview;
            target.chunk_count = chunk_count;
            target.full_content = full_content;
            target.source_urls_json = source_urls_json;
            target.updated_at = updatedAt;
          }
        } else if (sql.startsWith("INSERT INTO knowledge_chunks")) {
          const [id, doc_id, doc_title, chunk_index, content] = params as [
            string,
            string,
            string,
            number,
            string,
          ];
          chunks.push({ id, doc_id, doc_title, chunk_index, content });
        } else if (sql.startsWith("DELETE FROM knowledge_chunks WHERE doc_id = ?")) {
          for (let i = chunks.length - 1; i >= 0; i--) {
            if (chunks[i].doc_id === params[0]) chunks.splice(i, 1);
          }
        }
        return { success: true };
      },
    };
    return stmt;
  };

  return {
    messages,
    pendingActions,
    docs,
    chunks,
    prepare: makeStmt,
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database & {
    messages: ChatRow[];
    pendingActions: FullMockPendingRow[];
    docs: FullMockDocRow[];
  };
}

describe("Web search intent detection & Gemini URL Context", () => {
  it("detects explicit search phrases, extracts sanitized URLs, and skips plain factual questions", () => {
    expect(detectExplicitWebSearchIntent("Can you look up the F1 25 calendar?").isExplicitSearch).toBe(true);
    expect(detectExplicitWebSearchIntent("Please google ACC career event order").isExplicitSearch).toBe(true);
    expect(detectExplicitWebSearchIntent("Check online for the latest patch notes").isExplicitSearch).toBe(true);
    expect(detectExplicitWebSearchIntent("What is the F1 25 calendar?").isExplicitSearch).toBe(false);

    const urlRes = detectExplicitWebSearchIntent(
      "Check https://www.formula1.com/en/racing/2026.html, and https://example.com/patch)."
    );
    expect(urlRes.pastedUrls).toEqual([
      "https://www.formula1.com/en/racing/2026.html",
      "https://example.com/patch",
    ]);
  });

  it("enables urlContext tool, extracts valid urlContextMetadata sources, and self-heals on HTTP 400", async () => {
    const bodies: Array<{ tools?: Array<Record<string, unknown>> }> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: { parts: [{ text: "Verified patch notes." }] },
                urlContextMetadata: {
                  urlMetadata: [
                    { retrievedUrl: "https://example.com/good", urlRetrievalStatus: "URL_RETRIEVAL_STATUS_SUCCESS" },
                    { retrievedUrl: "https://example.com/bad", urlRetrievalStatus: "URL_RETRIEVAL_STATUS_FAILED" },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (bodies.length === 2) {
        return new Response(
          JSON.stringify({
            error: { code: 400, message: "urlContext tool is not supported on this model", status: "INVALID_ARGUMENT" },
          }),
          { status: 400 }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Recovered without urlContext." }] } }],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const okRes = await callGemini({
      apiKey: "test-key",
      model: "gemini-helium",
      systemInstruction: "research",
      contents: [{ role: "user", parts: [{ text: "check url" }] }],
      enableGoogleSearch: true,
      enableUrlContext: true,
    });
    expect(bodies[0].tools).toEqual([{ google_search: {} }, { urlContext: {} }]);
    expect(okRes.webSources).toEqual([
      { type: "web", title: "https://example.com/good", url: "https://example.com/good" },
    ]);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fallbackRes = await callGemini({
      apiKey: "test-key",
      model: "gemini-future",
      systemInstruction: "research",
      contents: [{ role: "user", parts: [{ text: "check url" }] }],
      enableGoogleSearch: true,
      enableUrlContext: true,
    });
    expect(fallbackRes.text).toBe("Recovered without urlContext.");
    expect(bodies[2].tools).toEqual([{ google_search: {} }]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});

describe("Permission-gated web search, chained save resource, pagination & quiet sync", () => {
  it("pauses on Coach-initiated web_search, approves isolated grounded search, chains save_knowledge_resource, and suppresses stalled status", async () => {
    const db = createFullMockCoachD1();
    const env = {
      DB: db,
      GEMINI_API_KEY: "real-key",
      GEMINI_MODEL: "gemini-helium",
    } as unknown as Env;

    const capturedBodies: Array<{ tools?: Array<Record<string, unknown>>; contents?: unknown[] }> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      capturedBodies.push(body);
      const callNum = capturedBodies.length;

      if (callNum === 1) {
        // Initial Coach turn calls web_search -> should suspend!
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      functionCall: {
                        id: "ws-1",
                        name: "web_search",
                        args: {
                          queries: ["ACC career event order official"],
                          reason: "Verify exact ACC career mode track order",
                        },
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (callNum === 2) {
        // Isolated grounded search call MUST NOT include functionDeclarations
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: "**Verified Facts**\n- Round 1: Monza\n- Round 2: Zolder\n\nVERIFICATION_STATUS: verified",
                    },
                  ],
                },
                groundingMetadata: {
                  groundingChunks: [
                    { web: { uri: "https://assettocorsa.gg/career", title: "ACC Official" } },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (callNum === 3) {
        // Resumed Coach turn gets search results, proposes saving to Knowledge Library -> chains modal!
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      functionCall: {
                        id: "sk-1",
                        name: "save_knowledge_resource",
                        args: {
                          mode: "create",
                          title: "ACC Career Event Order",
                          category: "Calendar & Career",
                          content: "1. Monza\n2. Zolder",
                          reason: "Keep this verified career order handy for future debriefs",
                        },
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      // Final reply after save approval
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: "Saved **ACC Career Event Order** to your Knowledge Library!" }],
              },
            },
          ],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    // 1. User sends non-explicit message
    const postRes = await chatRoutes.request(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "What is the ACC career event order?" }),
      },
      env,
      createMockExecutionCtx()
    );
    expect(postRes.status).toBe(200);
    const postBody = (await postRes.json()) as ChatSendResponse;
    expect(postBody.message).toBeNull();
    expect(postBody.pending_action?.action_type).toBe("web_search");

    // Stalled status must be suppressed while approval modal is pending
    expect(
      getPendingReplyStatus([postBody.user_message!], false, Date.now() + 999_999, 90_000, true)
    ).toBe("none");

    // 2. Approve web search with edited query
    const wsActionId = postBody.pending_action!.id;
    const approveWsRes = await chatRoutes.request(
      `/actions/${wsActionId}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "approve",
          edited_web_search: { queries: ["ACC career event list 2026"] },
        }),
      },
      env,
      createMockExecutionCtx()
    );
    expect(approveWsRes.status).toBe(200);
    const wsBody = (await approveWsRes.json()) as ChatSendResponse;

    // Verify isolated search call had ONLY google_search (no functionDeclarations)
    expect(capturedBodies[1].tools).toEqual([{ google_search: {} }]);
    expect(wsBody.pending_action?.action_type).toBe("save_knowledge");

    // 3. Approve saving Knowledge Library resource
    const skActionId = wsBody.pending_action!.id;
    const approveSkRes = await chatRoutes.request(
      `/actions/${skActionId}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "approve",
          edited_knowledge: {
            title: "ACC Career Event Order (Edited)",
            category: "Calendar & Career",
            content: "1. Monza\n2. Zolder\n3. Brands Hatch",
          },
        }),
      },
      env,
      createMockExecutionCtx()
    );
    expect(approveSkRes.status).toBe(200);
    const finalBody = (await approveSkRes.json()) as ChatSendResponse;
    expect(finalBody.knowledge_changed).toBe(true);
    expect(finalBody.pending_action).toBeNull();
    expect(finalBody.message?.content).toContain("Saved **ACC Career Event Order**");
    expect(db.docs).toHaveLength(1);
    expect(db.docs[0].source_type).toBe("coach");
    expect(db.docs[0].title).toBe("ACC Career Event Order (Edited)");
  });

  it("blocks Coach updates to user-uploaded docs and enforces the 2-search-per-turn cap", async () => {
    const db = createFullMockCoachD1({
      docs: [
        {
          id: "user-manual-1",
          title: "F1 Driver Development Manual",
          category: "Driving Technique",
          source_filename: "manual.pdf",
          content_preview: "User upload",
          chunk_count: 1,
          source_type: "user",
          full_content: "Original uploaded manual",
          source_urls_json: "[]",
          created_at: "2026-10-01T00:00:00.000Z",
          updated_at: "2026-10-01T00:00:00.000Z",
        },
      ],
    });
    const env = {
      DB: db,
      GEMINI_API_KEY: "real-key",
      GEMINI_MODEL: "gemini-helium",
    } as unknown as Env;

    let step = 0;
    const toolResponsesSeen: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}"));
      step++;
      if (step === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      functionCall: {
                        id: "bad-edit",
                        name: "save_knowledge_resource",
                        args: {
                          mode: "update",
                          doc_id: "user-manual-1",
                          title: "Hacked",
                          category: "Driving Technique",
                          content: "Overwritten",
                          reason: "Try editing upload",
                        },
                      },
                    },
                    { functionCall: { id: "s1", name: "web_search", args: { queries: ["q1"], reason: "r1" } } },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (step === 2 || step === 4) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "Verified.\nVERIFICATION_STATUS: partial" }] } }],
          }),
          { status: 200 }
        );
      }
      if (step === 3) {
        const lastUser = parsed.contents[parsed.contents.length - 1];
        for (const p of lastUser.parts) {
          if (p.functionResponse) toolResponsesSeen.push(p.functionResponse.response);
        }
        // Request a 2nd refinement search (allowed) and a 3rd search (must be blocked by cap!)
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { functionCall: { id: "s2", name: "web_search", args: { queries: ["q2"], reason: "r2" } } },
                    { functionCall: { id: "s3", name: "web_search", args: { queries: ["q3"], reason: "r3" } } },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      const lastUser = parsed.contents[parsed.contents.length - 1];
      for (const p of lastUser.parts) {
        if (p.functionResponse) toolResponsesSeen.push(p.functionResponse.response);
      }
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: "Done without guessing." }] } }] }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    // Explicit search auto-runs s1 without suspending
    const res = await chatRoutes.request(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Please look up the 2026 F1 rules",
          allow_web_search: true,
        }),
      },
      env,
      createMockExecutionCtx()
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as ChatSendResponse;
    expect(body.pending_action).toBeNull();
    expect(db.docs[0].full_content).toBe("Original uploaded manual");
    expect(toolResponsesSeen.some((r) => String(r.error ?? "").includes("Cannot edit user-uploaded document"))).toBe(true);
    expect(toolResponsesSeen.some((r) => String(r.error ?? "").includes("Search limit reached"))).toBe(true);
  });

  it("paginates GET /api/chat and returns { unchanged: true } when sync_token matches", async () => {
    const msgs = Array.from({ length: 35 }, (_, i) => ({
      id: `m-${String(i + 1).padStart(2, "0")}`,
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `Message ${i + 1}`,
      created_at: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
    }));
    const db = createFullMockCoachD1({ messages: msgs, memoryCount: 2 });
    const env = { DB: db } as unknown as Env;

    const firstRes = await chatRoutes.request("/?limit=30", { method: "GET" }, env);
    expect(firstRes.status).toBe(200);
    const page1 = (await firstRes.json()) as ChatPageResponse;
    expect(page1.messages).toHaveLength(30);
    expect(page1.has_more).toBe(true);
    expect(page1.messages[0].id).toBe("m-06");
    expect(page1.messages[29].id).toBe("m-35");
    expect(page1.memory_summary_count).toBe(2);

    // Quiet sync check with matching token returns unchanged: true and zero messages
    const syncRes = await chatRoutes.request(
      `/?limit=30&sync_token=${encodeURIComponent(page1.sync_token)}`,
      { method: "GET" },
      env
    );
    const syncBody = (await syncRes.json()) as ChatSyncResponse;
    expect(syncBody.unchanged).toBe(true);

    // Page back for older 5 messages using cursor
    const olderRes = await chatRoutes.request(
      `/?limit=30&before_created_at=${encodeURIComponent(page1.oldest_cursor!.created_at)}&before_id=${encodeURIComponent(page1.oldest_cursor!.id)}`,
      { method: "GET" },
      env
    );
    const page2 = (await olderRes.json()) as ChatPageResponse;
    expect(page2.messages).toHaveLength(5);
    expect(page2.has_more).toBe(false);
    expect(page2.messages[0].id).toBe("m-01");
    expect(page2.messages[4].id).toBe("m-05");
  });
});
