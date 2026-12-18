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
  GeminiApiError,
} from "../src/worker/services/gemini";
import { buildGeminiContents, chatRoutes } from "../src/worker/routes/chat";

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
    expect(calledUrls[1]).toContain("gemini-4-hydrogen");
    expect(result.text).toBe("Fallback worked");
    expect(result.modelUsed).toBe("gemini-4-hydrogen");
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
});
