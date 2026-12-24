import type { GroundingSource } from "../../shared/types";

export const DEFAULT_GEMINI_MODEL = "gemini-helium";

export type ThinkingLevel = "MINIMAL" | "LOW" | "MEDIUM" | "HIGH" | "XHIGH";

export const VALID_THINKING_LEVELS: readonly ThinkingLevel[] = [
  "MINIMAL",
  "LOW",
  "MEDIUM",
  "HIGH",
  "XHIGH",
];

export const DEFAULT_FALLBACK_MODELS: readonly string[] = [
  "gemini-helium",
  "gemini-4-hydrogen",
  "gemini-4-neon",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
];

export interface GeminiUsage {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  cachedContentTokenCount?: number;
  totalTokenCount?: number;
}

export function normalizeThinkingLevel(
  raw: string | undefined,
  fallback: ThinkingLevel = "MEDIUM"
): ThinkingLevel {
  const normalized = raw?.trim().toUpperCase();
  if (normalized && VALID_THINKING_LEVELS.includes(normalized as ThinkingLevel)) {
    return normalized as ThinkingLevel;
  }
  return fallback;
}

export function parseFallbackModels(
  raw: string | undefined,
  defaults: readonly string[] = DEFAULT_FALLBACK_MODELS
): string[] {
  if (!raw) return [...defaults];
  const seen = new Set<string>();
  const parsed: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      parsed.push(trimmed);
    }
  }
  return parsed.length > 0 ? parsed : [...defaults];
}

export function isLegacyGeminiModel(model: string): boolean {
  return /^gemini-[12](?:\.|-|$)/i.test(model.trim());
}

export function supportsThinkingLevel(model: string): boolean {
  return !isLegacyGeminiModel(model);
}

export function supportsCustomSampling(model: string): boolean {
  return isLegacyGeminiModel(model);
}

export function resolveThinkingLevelForModel(
  model: string,
  requested?: ThinkingLevel
): ThinkingLevel | undefined {
  if (!requested || !supportsThinkingLevel(model)) return undefined;
  const id = model.trim().toLowerCase();
  if (
    requested === "MINIMAL" &&
    (/^gemini-4-/.test(id) ||
      /^gemini-3\.[78](?:\b|-)/.test(id) ||
      /^gemini-3(?:\.\d+)?-pro(?:\b|-)/.test(id))
  ) {
    return "LOW";
  }
  if (
    requested === "XHIGH" &&
    (/^gemini-3(?:\.|-|$)/.test(id) || /^gemini-4-carbon(?:\b|-)/.test(id))
  ) {
    return "HIGH";
  }
  return requested;
}

function isThinkingConfigBadRequest(errText: string): boolean {
  return /thinking[\s_-]*(config|level|budget)|thinkingLevel|thinking_level/i.test(errText);
}

function isUrlContextToolBadRequest(errText: string): boolean {
  return /url[_\s-]?context/i.test(errText);
}

function isGoogleSearchToolBadRequest(errText: string): boolean {
  return /google[_\s-]?search|search\s+grounding|web\s+search.*not\s+supported|tools?.*not\s+supported/i.test(
    errText
  );
}

function isMultiToolSearchBadRequest(errText: string): boolean {
  return (
    isGoogleSearchToolBadRequest(errText) ||
    /multi[\s_-]?tool|multiple\s+tools?|combin(e|ing).*tools?|built[\s_-]?in.*tool|function.*search/i.test(
      errText
    )
  );
}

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
      !isThinkingConfigBadRequest(combined) &&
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

export interface GeminiFunctionCall {
  id?: string;
  name: string;
  args?: Record<string, unknown>;
}

export interface GeminiFunctionResponse {
  id?: string;
  name: string;
  response: Record<string, unknown>;
}

export interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: readonly string[];
  };
}

export interface GeminiSuspendedState {
  actionType: "web_search" | "save_knowledge";
  payload: unknown;
  workingContents: GeminiMessage[];
  modelParts: GeminiPart[];
  pendingCall: GeminiFunctionCall;
  remainingCalls: GeminiFunctionCall[];
  completedResponses: GeminiFunctionResponse[];
  roundsUsed: number;
}

export interface GeminiToolExecutionResult {
  response: Record<string, unknown>;
  sources?: GroundingSource[];
  suspend?: {
    actionType: "web_search" | "save_knowledge";
    payload: unknown;
  };
}

export type GeminiToolExecutor = (
  call: GeminiFunctionCall
) => Promise<GeminiToolExecutionResult>;

export interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: GeminiFunctionCall;
  functionResponse?: GeminiFunctionResponse;
  [key: string]: unknown;
}

export interface GeminiMessage {
  role: "user" | "model";
  parts: GeminiPart[];
}

export interface GeminiCallOptions {
  apiKey: string;
  model: string;
  fallbackModels?: readonly string[];
  systemInstruction: string;
  contents: GeminiMessage[];
  enableGoogleSearch?: boolean;
  enableUrlContext?: boolean;
  functionDeclarations?: readonly GeminiFunctionDeclaration[];
  toolExecutor?: GeminiToolExecutor;
  maxToolRounds?: number;
  temperature?: number;
  thinkingLevel?: ThinkingLevel;
  maxOutputTokens?: number;
  attemptTimeoutMs?: number;
  totalBudgetMs?: number;
}

export interface GeminiResult {
  text: string;
  webSources: GroundingSource[];
  toolSources?: GroundingSource[];
  modelUsed: string;
  usage?: GeminiUsage;
  suspended?: GeminiSuspendedState;
}

const FAIL_FAST_CODES = new Set<GeminiErrorCode>([
  "spend_cap",
  "auth_error",
  "request_too_large",
  "bad_request",
]);

function extractGeminiUsage(raw: GeminiUsage | undefined): GeminiUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const usage: GeminiUsage = {};
  if (typeof raw.promptTokenCount === "number" && Number.isFinite(raw.promptTokenCount)) {
    usage.promptTokenCount = raw.promptTokenCount;
  }
  if (typeof raw.candidatesTokenCount === "number" && Number.isFinite(raw.candidatesTokenCount)) {
    usage.candidatesTokenCount = raw.candidatesTokenCount;
  }
  if (typeof raw.thoughtsTokenCount === "number" && Number.isFinite(raw.thoughtsTokenCount)) {
    usage.thoughtsTokenCount = raw.thoughtsTokenCount;
  }
  if (
    typeof raw.cachedContentTokenCount === "number" &&
    Number.isFinite(raw.cachedContentTokenCount)
  ) {
    usage.cachedContentTokenCount = raw.cachedContentTokenCount;
  }
  if (typeof raw.totalTokenCount === "number" && Number.isFinite(raw.totalTokenCount)) {
    usage.totalTokenCount = raw.totalTokenCount;
  }
  return Object.keys(usage).length > 0 ? usage : undefined;
}

function mergeGeminiUsage(
  base: GeminiUsage | undefined,
  next: GeminiUsage | undefined
): GeminiUsage | undefined {
  if (!base && !next) return undefined;
  if (!base) return next;
  if (!next) return base;
  const merged: GeminiUsage = {};
  const keys: Array<keyof GeminiUsage> = [
    "promptTokenCount",
    "candidatesTokenCount",
    "thoughtsTokenCount",
    "cachedContentTokenCount",
    "totalTokenCount",
  ];
  for (const k of keys) {
    if (base[k] !== undefined || next[k] !== undefined) {
      merged[k] = (base[k] ?? 0) + (next[k] ?? 0);
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

async function attemptGeminiCall(
  apiKey: string,
  model: string,
  systemInstruction: string,
  contents: GeminiMessage[],
  enableGoogleSearch: boolean,
  enableUrlContext: boolean,
  functionDeclarations: readonly GeminiFunctionDeclaration[] | undefined,
  toolExecutor: GeminiToolExecutor | undefined,
  maxToolRounds: number,
  temperature: number | undefined,
  thinkingLevel: ThinkingLevel | undefined,
  maxOutputTokens: number,
  timeoutMs: number
): Promise<{ ok: true; result: GeminiResult } | { ok: false; status: number; errText: string }> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const generationConfig: Record<string, unknown> = {
    maxOutputTokens,
  };

  if (
    typeof temperature === "number" &&
    Number.isFinite(temperature) &&
    supportsCustomSampling(model)
  ) {
    generationConfig.temperature = temperature;
  }

  if (thinkingLevel !== undefined) {
    generationConfig.thinkingConfig = {
      thinkingLevel,
    };
  }

  const tools: Array<Record<string, unknown>> = [];
  if (enableGoogleSearch) {
    tools.push({ google_search: {} });
  }
  if (enableUrlContext) {
    tools.push({ urlContext: {} });
  }
  if (functionDeclarations && functionDeclarations.length > 0) {
    tools.push({ functionDeclarations });
  }

  const workingContents: GeminiMessage[] = contents.map((m) => ({
    role: m.role,
    parts: [...m.parts],
  }));

  const webSources: GroundingSource[] = [];
  const seenUrls = new Set<string>();
  const toolSources: GroundingSource[] = [];
  const seenToolSourceKeys = new Set<string>();
  let totalUsage: GeminiUsage | undefined;
  const deadlineMs = Date.now() + timeoutMs;

  const hasFunctions = Boolean(functionDeclarations && functionDeclarations.length > 0 && toolExecutor);
  const allowedRounds = hasFunctions ? maxToolRounds : 0;

  for (let round = 0; round <= allowedRounds; round++) {
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) {
      return { ok: false, status: 504, errText: "Request timed out" };
    }

    const body: Record<string, unknown> = {
      system_instruction: {
        parts: [{ text: systemInstruction }],
      },
      contents: workingContents,
      generationConfig,
    };
    if (tools.length > 0) {
      body.tools = tools;
    }

    let data: {
      candidates?: Array<{
        content?: { parts?: GeminiPart[] };
        groundingMetadata?: {
          groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
        };
        urlContextMetadata?: {
          urlMetadata?: Array<{ retrievedUrl?: string; urlRetrievalStatus?: string }>;
        };
      }>;
      usageMetadata?: GeminiUsage;
    };

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(remainingMs),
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

    totalUsage = mergeGeminiUsage(totalUsage, extractGeminiUsage(data.usageMetadata));

    const candidate = data.candidates?.[0];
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

    const urlMetadata = candidate?.urlContextMetadata?.urlMetadata ?? [];
    for (const entry of urlMetadata) {
      const retrievedUrl = entry?.retrievedUrl?.trim();
      const status = String(entry?.urlRetrievalStatus ?? "");
      if (!retrievedUrl || /FAILED|UNSAFE|ERROR/i.test(status)) continue;
      if (!seenUrls.has(retrievedUrl)) {
        seenUrls.add(retrievedUrl);
        webSources.push({
          type: "web",
          title: retrievedUrl,
          url: retrievedUrl,
        });
      }
    }

    const parts = candidate?.content?.parts ?? [];
    const functionCallParts = hasFunctions
      ? parts.filter((p) => Boolean(p.functionCall?.name))
      : [];

    if (functionCallParts.length === 0 || !toolExecutor || round >= allowedRounds) {
      const text =
        parts
          .filter((p) => !p.thought && typeof p.text === "string")
          .map((p) => p.text ?? "")
          .join("")
          .trim() || "I couldn't generate a response right now—could you try asking that again?";

      const result: GeminiResult = { text, webSources, modelUsed: model };
      if (toolSources.length > 0) {
        result.toolSources = toolSources;
      }
      if (totalUsage) {
        result.usage = totalUsage;
      }
      return { ok: true, result };
    }

    const completedResponses: GeminiFunctionResponse[] = [];
    for (let idx = 0; idx < functionCallParts.length; idx++) {
      const fc = functionCallParts[idx].functionCall!;
      let exec: GeminiToolExecutionResult;
      try {
        exec = await toolExecutor(fc);
      } catch (toolErr) {
        exec = {
          response: {
            error: toolErr instanceof Error ? toolErr.message : String(toolErr),
          },
        };
      }

      if (exec.sources) {
        for (const src of exec.sources) {
          const key = `${src.type}:${src.title}:${src.url ?? ""}`;
          if (!seenToolSourceKeys.has(key)) {
            seenToolSourceKeys.add(key);
            toolSources.push(src);
          }
        }
      }

      if (exec.suspend) {
        const remainingCalls = functionCallParts
          .slice(idx + 1)
          .map((p) => p.functionCall!);
        const suspendedResult: GeminiResult = {
          text: "",
          webSources,
          modelUsed: model,
          suspended: {
            actionType: exec.suspend.actionType,
            payload: exec.suspend.payload,
            workingContents,
            modelParts: parts,
            pendingCall: fc,
            remainingCalls,
            completedResponses,
            roundsUsed: round + 1,
          },
        };
        if (toolSources.length > 0) {
          suspendedResult.toolSources = toolSources;
        }
        if (totalUsage) {
          suspendedResult.usage = totalUsage;
        }
        return { ok: true, result: suspendedResult };
      }

      completedResponses.push({
        ...(fc.id ? { id: fc.id } : {}),
        name: fc.name,
        response: exec.response,
      });
    }

    // CRITICAL for Gemini 3+/4/helium: preserve exact model parts (thought, thoughtSignature, functionCall.id)
    workingContents.push({
      role: "model",
      parts,
    });

    workingContents.push({
      role: "user",
      parts: completedResponses.map((functionResponse) => ({ functionResponse })),
    });
  }

  return { ok: false, status: 504, errText: "Tool execution loop exceeded round limit" };
}

/**
 * Calls Gemini with automatic quota/outage resilience and forward-compatible parameter handling:
 * - Resolves model-compatible thinking levels (omits on legacy models, clamps unsupported MINIMAL/XHIGH).
 * - Omits deprecated sampling parameters like temperature on Gemini 3+ / element-named models.
 * - Executes multi-turn Function Calling preserving thought/thoughtSignature parts & functionCall IDs.
 * - Supports mid-turn suspension when a tool requests interactive user approval.
 * - Self-heals once per model if a future model rejects thinkingConfig, urlContext, or google_search (or multi-tool search) with HTTP 400.
 * - If Google Search Grounding hits 429, retries without search tool while keeping functionDeclarations.
 * - If a model hits 429/503/404/500/502/504, falls back down the model chain within the total budget.
 * - Fails fast with a classified GeminiApiError for non-retryable errors like spend_cap or auth_error.
 */
export async function callGemini(opts: GeminiCallOptions): Promise<GeminiResult> {
  const {
    apiKey,
    model,
    fallbackModels = DEFAULT_FALLBACK_MODELS,
    systemInstruction,
    contents,
    enableGoogleSearch = true,
    enableUrlContext = false,
    functionDeclarations,
    toolExecutor,
    maxToolRounds = 4,
    temperature = undefined,
    thinkingLevel = "MEDIUM",
    maxOutputTokens = 6144,
    attemptTimeoutMs = 45_000,
    totalBudgetMs = functionDeclarations && functionDeclarations.length > 0 ? 90_000 : 75_000,
  } = opts;

  const hasFunctions = Boolean(functionDeclarations && functionDeclarations.length > 0);
  const seenModels = new Set<string>();
  const modelOrder: string[] = [];
  for (const rawModel of [model, ...fallbackModels]) {
    const trimmed = rawModel.trim();
    if (trimmed && !seenModels.has(trimmed)) {
      seenModels.add(trimmed);
      modelOrder.push(trimmed);
    }
  }

  const startedAt = Date.now();
  let lastError: GeminiApiError | null = null;
  let searchAllowed = enableGoogleSearch;

  for (const candidateModel of modelOrder) {
    let modelThinkingLevel = resolveThinkingLevelForModel(candidateModel, thinkingLevel);
    let modelUseSearch = searchAllowed;
    let modelUseUrlContext = enableUrlContext;
    let retriedWithoutThinking = false;
    let retriedWithoutUrlContext = false;
    let retriedWithoutSearch = false;

    while (true) {
      const remainingMs = totalBudgetMs - (Date.now() - startedAt);
      if (remainingMs <= 0) break;

      const attempt = await attemptGeminiCall(
        apiKey,
        candidateModel,
        systemInstruction,
        contents,
        modelUseSearch,
        modelUseUrlContext,
        functionDeclarations,
        toolExecutor,
        maxToolRounds,
        temperature,
        modelThinkingLevel,
        maxOutputTokens,
        Math.min(attemptTimeoutMs, remainingMs)
      );
      if (attempt.ok) return attempt.result;

      lastError = classifyGeminiError(attempt.status, attempt.errText);

      // Self-heal 1: future model rejects thinkingConfig/thinkingLevel with HTTP 400
      if (
        lastError.code === "bad_request" &&
        modelThinkingLevel !== undefined &&
        !retriedWithoutThinking &&
        isThinkingConfigBadRequest(attempt.errText)
      ) {
        console.warn(
          JSON.stringify({
            event: "gemini_thinking_config_fallback",
            model: candidateModel,
            droppedThinkingLevel: modelThinkingLevel,
            raw: lastError.rawMessage,
          })
        );
        modelThinkingLevel = undefined;
        retriedWithoutThinking = true;
        continue;
      }

      // Self-heal 2: model rejects urlContext with HTTP 400
      if (
        lastError.code === "bad_request" &&
        modelUseUrlContext &&
        !retriedWithoutUrlContext &&
        isUrlContextToolBadRequest(attempt.errText)
      ) {
        console.warn(
          JSON.stringify({
            event: "gemini_url_context_fallback",
            model: candidateModel,
            raw: lastError.rawMessage,
          })
        );
        modelUseUrlContext = false;
        retriedWithoutUrlContext = true;
        continue;
      }

      // Self-heal 3: model rejects google_search tool (alone or combined with functionDeclarations) with HTTP 400
      if (
        lastError.code === "bad_request" &&
        modelUseSearch &&
        !retriedWithoutSearch &&
        (hasFunctions
          ? isMultiToolSearchBadRequest(attempt.errText)
          : isGoogleSearchToolBadRequest(attempt.errText))
      ) {
        console.warn(
          JSON.stringify({
            event: hasFunctions ? "gemini_multitool_search_fallback" : "gemini_search_tool_fallback",
            model: candidateModel,
            raw: lastError.rawMessage,
          })
        );
        modelUseSearch = false;
        retriedWithoutSearch = true;
        continue;
      }

      if (FAIL_FAST_CODES.has(lastError.code)) {
        throw lastError;
      }

      if (attempt.status === 429 && modelUseSearch && !retriedWithoutSearch) {
        // Google Search grounding quota hit — disable search and retry same model (keeping telemetry tools)
        searchAllowed = false;
        modelUseSearch = false;
        retriedWithoutSearch = true;
        continue;
      }

      if (
        attempt.status === 429 ||
        attempt.status === 404 ||
        attempt.status === 500 ||
        attempt.status === 502 ||
        attempt.status === 503 ||
        attempt.status === 504
      ) {
        break;
      }

      throw lastError;
    }

    if (totalBudgetMs - (Date.now() - startedAt) <= 0) break;
  }

  throw lastError ?? classifyGeminiError(504, "Request timed out");
}
