import type { GroundingSource } from "../../shared/types";

export const DEFAULT_GEMINI_MODEL = "gemini-4-neon";

export type ThinkingLevel = "LOW" | "MEDIUM" | "HIGH" | "XHIGH";

export type GeminiErrorCode =
  | "spend_cap"
  | "quota_exceeded"
  | "rate_limited"
  | "auth_error"
  | "overloaded"
  | "timeout"
  | "model_not_found"
  | "request_too_large"
  | "bad_request"
  | "unknown";

export type GeminiErrorHttpStatus = 400 | 429 | 502 | 503 | 504;

export class GeminiApiError extends Error {
  readonly code: GeminiErrorCode;
  readonly httpStatus: GeminiErrorHttpStatus;
  readonly userMessage: string;
  readonly rawMessage: string;
  readonly retryable: boolean;

  constructor(opts: {
    code: GeminiErrorCode;
    httpStatus: GeminiErrorHttpStatus;
    userMessage: string;
    rawMessage: string;
    retryable: boolean;
  }) {
    super(opts.userMessage);
    this.name = "GeminiApiError";
    this.code = opts.code;
    this.httpStatus = opts.httpStatus;
    this.userMessage = opts.userMessage;
    this.rawMessage = opts.rawMessage;
    this.retryable = opts.retryable;
  }
}

interface GoogleApiErrorPayload {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: Array<{
      "@type"?: string;
      reason?: string;
      retryDelay?: string;
      violations?: Array<{
        quotaMetric?: string;
        quotaId?: string;
        description?: string;
      }>;
    }>;
  };
}

export function classifyGeminiError(status: number, errText: string): GeminiApiError {
  let parsed: GoogleApiErrorPayload | null = null;
  try {
    parsed = JSON.parse(errText) as GoogleApiErrorPayload;
  } catch {
    parsed = null;
  }

  const rawMessage =
    (typeof parsed?.error?.message === "string" ? parsed.error.message.trim() : "") ||
    errText.trim().slice(0, 500);
  const apiStatus = typeof parsed?.error?.status === "string" ? parsed.error.status : "";
  const details = Array.isArray(parsed?.error?.details) ? parsed.error.details : [];

  const reasons: string[] = [];
  const quotaInfo: string[] = [];
  let retryDelaySeconds: number | null = null;

  for (const d of details) {
    if (typeof d?.reason === "string" && d.reason) {
      reasons.push(d.reason);
    }
    if (typeof d?.retryDelay === "string") {
      const m = d.retryDelay.match(/^(\d+(?:\.\d+)?)s$/);
      if (m) {
        const val = Math.ceil(Number(m[1]));
        if (Number.isFinite(val) && val > 0) {
          retryDelaySeconds = val;
        }
      }
    }
    if (Array.isArray(d?.violations)) {
      for (const v of d.violations) {
        if (typeof v?.description === "string" && v.description) quotaInfo.push(v.description);
        if (typeof v?.quotaMetric === "string" && v.quotaMetric) quotaInfo.push(v.quotaMetric);
        if (typeof v?.quotaId === "string" && v.quotaId) quotaInfo.push(v.quotaId);
      }
    }
  }

  const combined = [rawMessage, apiStatus, ...reasons, ...quotaInfo].filter(Boolean).join(" ");

  // 1. Monthly spend cap / billing limit (checked BEFORE generic 429/403)
  if (
    reasons.some((r) => /spend|budget|billing/i.test(r)) ||
    /spend(ing)?\s*(cap|limit)|budget\s*(cap|limit|exceeded)|monthly\s*(spend|budget|limit)|billing\s*(account|disabled|not\s*enabled|limit|cap)|credit(s)?\s*(exhausted|expired|limit)/i.test(
      combined
    )
  ) {
    return new GeminiApiError({
      code: "spend_cap",
      httpStatus: 429,
      userMessage:
        "Your Gemini API spend cap or billing limit has been reached. Raise or reset your budget in Google AI Studio or Google Cloud Billing, then try again.",
      rawMessage,
      retryable: false,
    });
  }

  // 2. Timeouts
  if (
    status === 408 ||
    status === 504 ||
    apiStatus === "DEADLINE_EXCEEDED" ||
    /timed?\s*out|deadline_exceeded/i.test(combined)
  ) {
    return new GeminiApiError({
      code: "timeout",
      httpStatus: 504,
      userMessage: "The coach took too long to respond. Please try sending your message again.",
      rawMessage,
      retryable: true,
    });
  }

  // 3. Auth / API key rejection (checked BEFORE generic 400 so Google's HTTP 400 API_KEY_INVALID maps here)
  if (
    status === 401 ||
    status === 403 ||
    apiStatus === "UNAUTHENTICATED" ||
    apiStatus === "PERMISSION_DENIED" ||
    reasons.some((r) => /api_key|auth|permission/i.test(r)) ||
    /api[_\s-]?key.*(invalid|expired|missing|not valid|blocked)|unauthenticated/i.test(combined)
  ) {
    return new GeminiApiError({
      code: "auth_error",
      httpStatus: 502,
      userMessage:
        "Your Gemini API key was rejected or doesn't have access to this model. Check GEMINI_API_KEY in your Cloudflare Worker settings.",
      rawMessage,
      retryable: false,
    });
  }

  // 4. Quota exhaustion vs transient burst rate limit
  if (
    status === 429 ||
    apiStatus === "RESOURCE_EXHAUSTED" ||
    /quota|rate\s*limit|too many requests|resource_exhausted/i.test(combined)
  ) {
    if (
      /plan and billing|billing details|per\s*day|daily|free\s*tier|limit:\s*0|check your quota/i.test(
        combined
      )
    ) {
      return new GeminiApiError({
        code: "quota_exceeded",
        httpStatus: 429,
        userMessage:
          "Your Gemini API quota has been reached (this can happen if you hit a monthly spend cap, daily limit, or free-tier cap). Check your usage and billing limits in Google AI Studio, then try again.",
        rawMessage,
        retryable: false,
      });
    }

    return new GeminiApiError({
      code: "rate_limited",
      httpStatus: 429,
      userMessage:
        retryDelaySeconds !== null && Number.isFinite(retryDelaySeconds) && retryDelaySeconds > 0
          ? `The Gemini API is temporarily rate-limiting requests. Try again in about ${retryDelaySeconds} second${
              retryDelaySeconds === 1 ? "" : "s"
            }.`
          : "The Gemini API is temporarily rate-limiting requests. Wait a moment and try again.",
      rawMessage,
      retryable: true,
    });
  }

  // 5. Service overloaded / transient upstream failures
  if (
    status === 503 ||
    status === 502 ||
    status === 500 ||
    apiStatus === "UNAVAILABLE" ||
    apiStatus === "INTERNAL" ||
    /overloaded|high demand|temporarily unavailable|service unavailable/i.test(combined)
  ) {
    return new GeminiApiError({
      code: "overloaded",
      httpStatus: 503,
      userMessage:
        "Google's Gemini service is temporarily overloaded right now. Please try again in a minute.",
      rawMessage,
      retryable: true,
    });
  }

  // 6. Model not found
  if (status === 404 || apiStatus === "NOT_FOUND") {
    return new GeminiApiError({
      code: "model_not_found",
      httpStatus: 502,
      userMessage:
        "The configured Gemini model isn't currently available. Check your GEMINI_MODEL setting.",
      rawMessage,
      retryable: false,
    });
  }

  // 7. Request / context too large
  if (
    status === 413 ||
    (status === 400 &&
      /token|too (large|long)|context length|payload|exceeds.*(limit|max)/i.test(combined))
  ) {
    return new GeminiApiError({
      code: "request_too_large",
      httpStatus: 400,
      userMessage:
        "This message plus attached telemetry was too large for the model to process. Try unchecking telemetry context or shortening your question.",
      rawMessage,
      retryable: false,
    });
  }

  // 8. Other bad request
  if (status === 400 || apiStatus === "INVALID_ARGUMENT") {
    return new GeminiApiError({
      code: "bad_request",
      httpStatus: 400,
      userMessage:
        "The AI service couldn't process that request. Try rephrasing or resending your message.",
      rawMessage,
      retryable: false,
    });
  }

  // 9. Unknown fallback
  return new GeminiApiError({
    code: "unknown",
    httpStatus: 502,
    userMessage: "Couldn't get a reply from the AI coach right now. Please try again in a moment.",
    rawMessage,
    retryable: true,
  });
}

export interface GeminiMessage {
  role: "user" | "model";
  parts: Array<{ text: string }>;
}

export interface GeminiCallOptions {
  apiKey: string;
  model: string;
  systemInstruction: string;
  contents: GeminiMessage[];
  enableGoogleSearch?: boolean;
  temperature?: number;
  thinkingLevel?: ThinkingLevel;
  maxOutputTokens?: number;
  attemptTimeoutMs?: number;
  totalBudgetMs?: number;
}

export interface GeminiResult {
  text: string;
  webSources: GroundingSource[];
  modelUsed: string;
}

const FALLBACK_MODELS = [
  "gemini-4-neon",
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-3.5-flash-lite",
];

const FAIL_FAST_CODES = new Set<GeminiErrorCode>([
  "spend_cap",
  "auth_error",
  "request_too_large",
  "bad_request",
]);

async function attemptGeminiCall(
  apiKey: string,
  model: string,
  systemInstruction: string,
  contents: GeminiMessage[],
  enableGoogleSearch: boolean,
  temperature: number,
  thinkingLevel: ThinkingLevel,
  maxOutputTokens: number,
  timeoutMs: number
): Promise<{ ok: true; result: GeminiResult } | { ok: false; status: number; errText: string }> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const generationConfig: Record<string, unknown> = {
    temperature,
    maxOutputTokens,
  };

  if (model.startsWith("gemini-4")) {
    generationConfig.thinkingConfig = {
      thinkingLevel,
    };
  }

  const body: Record<string, unknown> = {
    system_instruction: {
      parts: [{ text: systemInstruction }],
    },
    contents,
    generationConfig,
  };

  if (enableGoogleSearch) {
    body.tools = [{ google_search: {} }];
  }

  let data: {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      groundingMetadata?: {
        groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
      };
    }>;
  };

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const errText = await res.text();
      return { ok: false, status: res.status, errText };
    }

    data = (await res.json()) as typeof data;
  } catch (err) {
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      return { ok: false, status: 504, errText: "Request timed out" };
    }
    return {
      ok: false,
      status: 502,
      errText: err instanceof Error ? err.message : String(err),
    };
  }

  const candidate = data.candidates?.[0];
  const text =
    candidate?.content?.parts
      ?.filter((p) => !p.thought)
      .map((p) => p.text ?? "")
      .join("")
      .trim() || "I couldn't generate a response right now—could you try asking that again?";

  const webSources: GroundingSource[] = [];
  const seenUrls = new Set<string>();
  const chunks = candidate?.groundingMetadata?.groundingChunks ?? [];
  for (const ch of chunks) {
    const uri = ch.web?.uri;
    if (uri && !seenUrls.has(uri)) {
      seenUrls.add(uri);
      webSources.push({
        type: "web",
        title: ch.web?.title || uri,
        url: uri,
      });
    }
  }

  return { ok: true, result: { text, webSources, modelUsed: model } };
}

/**
 * Calls Gemini with automatic quota/outage resilience:
 * - If Google Search Grounding hits 429, retries without search tool.
 * - If a model hits 429/503/404/500/502/504, falls back down the model chain within the total budget.
 * - Fails fast with a classified GeminiApiError for non-retryable errors like spend_cap or auth_error.
 */
export async function callGemini(opts: GeminiCallOptions): Promise<GeminiResult> {
  const {
    apiKey,
    model,
    systemInstruction,
    contents,
    enableGoogleSearch = true,
    temperature = 0.65,
    thinkingLevel = "MEDIUM",
    maxOutputTokens = 6144,
    attemptTimeoutMs = 45_000,
    totalBudgetMs = 75_000,
  } = opts;

  const modelOrder = [model, ...FALLBACK_MODELS.filter((m) => m !== model)];
  const startedAt = Date.now();
  let lastError: GeminiApiError | null = null;
  let searchAllowed = enableGoogleSearch;

  for (const candidateModel of modelOrder) {
    const remainingMs = totalBudgetMs - (Date.now() - startedAt);
    if (remainingMs <= 0) break;

    // Try with search first if still allowed
    if (searchAllowed) {
      const attempt = await attemptGeminiCall(
        apiKey,
        candidateModel,
        systemInstruction,
        contents,
        true,
        temperature,
        thinkingLevel,
        maxOutputTokens,
        Math.min(attemptTimeoutMs, remainingMs)
      );
      if (attempt.ok) return attempt.result;

      lastError = classifyGeminiError(attempt.status, attempt.errText);
      if (FAIL_FAST_CODES.has(lastError.code)) {
        throw lastError;
      }
      if (attempt.status === 429) {
        // Google Search grounding quota hit — disable search and retry same model
        searchAllowed = false;
      } else if (
        attempt.status === 404 ||
        attempt.status === 500 ||
        attempt.status === 502 ||
        attempt.status === 503 ||
        attempt.status === 504
      ) {
        continue;
      } else {
        throw lastError;
      }
    }

    // Retry without Google Search grounding
    const rem = totalBudgetMs - (Date.now() - startedAt);
    if (rem <= 0) break;

    const plainAttempt = await attemptGeminiCall(
      apiKey,
      candidateModel,
      systemInstruction,
      contents,
      false,
      temperature,
      thinkingLevel,
      maxOutputTokens,
      Math.min(attemptTimeoutMs, rem)
    );
    if (plainAttempt.ok) return plainAttempt.result;

    lastError = classifyGeminiError(plainAttempt.status, plainAttempt.errText);
    if (FAIL_FAST_CODES.has(lastError.code)) {
      throw lastError;
    }
    if (
      plainAttempt.status !== 429 &&
      plainAttempt.status !== 404 &&
      plainAttempt.status !== 500 &&
      plainAttempt.status !== 502 &&
      plainAttempt.status !== 503 &&
      plainAttempt.status !== 504
    ) {
      throw lastError;
    }
  }

  throw lastError ?? classifyGeminiError(504, "Request timed out");
}
