import type { GroundingSource } from "../../shared/types";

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
}

export interface GeminiResult {
  text: string;
  webSources: GroundingSource[];
  modelUsed: string;
}

const FALLBACK_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-3.5-flash-lite",
];

async function attemptGeminiCall(
  apiKey: string,
  model: string,
  systemInstruction: string,
  contents: GeminiMessage[],
  enableGoogleSearch: boolean,
  temperature: number
): Promise<{ ok: true; result: GeminiResult } | { ok: false; status: number; errText: string }> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const body: Record<string, unknown> = {
    system_instruction: {
      parts: [{ text: systemInstruction }],
    },
    contents,
    generationConfig: {
      temperature,
      maxOutputTokens: 2048,
    },
  };

  if (enableGoogleSearch) {
    body.tools = [{ google_search: {} }];
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    return { ok: false, status: res.status, errText };
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
      groundingMetadata?: {
        groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
      };
    }>;
  };

  const candidate = data.candidates?.[0];
  const text =
    candidate?.content?.parts
      ?.map((p) => p.text ?? "")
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
 * Calls Gemini with automatic free-tier resilience:
 * - If Google Search Grounding hits 429 (free-tier quota limit), retries without search tool.
 * - If a model hits 429/503/404 (demand spike or quota), falls back down the Flash chain.
 */
export async function callGemini(opts: GeminiCallOptions): Promise<GeminiResult> {
  const {
    apiKey,
    model,
    systemInstruction,
    contents,
    enableGoogleSearch = true,
    temperature = 0.65,
  } = opts;

  const modelOrder = [model, ...FALLBACK_MODELS.filter((m) => m !== model)];
  let lastError = "Gemini API request failed";
  let searchAllowed = enableGoogleSearch;

  for (const candidateModel of modelOrder) {
    // Try with search first if still allowed
    if (searchAllowed) {
      const attempt = await attemptGeminiCall(
        apiKey,
        candidateModel,
        systemInstruction,
        contents,
        true,
        temperature
      );
      if (attempt.ok) return attempt.result;

      lastError = `Gemini API error (${attempt.status}): ${attempt.errText.slice(0, 300)}`;
      if (attempt.status === 429) {
        // Free-tier Google Search grounding often returns 429 — disable search and retry same model
        searchAllowed = false;
      } else if (attempt.status !== 503 && attempt.status !== 404) {
        throw new Error(lastError);
      }
    }

    // Retry without Google Search grounding
    const plainAttempt = await attemptGeminiCall(
      apiKey,
      candidateModel,
      systemInstruction,
      contents,
      false,
      temperature
    );
    if (plainAttempt.ok) return plainAttempt.result;

    lastError = `Gemini API error (${plainAttempt.status}): ${plainAttempt.errText.slice(0, 300)}`;
    if (plainAttempt.status !== 429 && plainAttempt.status !== 503 && plainAttempt.status !== 404) {
      throw new Error(lastError);
    }
  }

  throw new Error(lastError);
}
