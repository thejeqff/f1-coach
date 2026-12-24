import type { GroundingSource } from "../../shared/types";
import { callGemini, type ThinkingLevel } from "./gemini";

export type VerificationStatus =
  | "verified"
  | "partial"
  | "ambiguous"
  | "no_reliable_sources";

export interface ExplicitSearchDetection {
  isExplicitSearch: boolean;
  pastedUrls: string[];
}

const EXPLICIT_SEARCH_RE =
  /\b(search(\s+the)?\s+web|web\s+search|google(\s+it|\s+this|\s+for)?|look\s*up|lookup|check\s+online|find\s+online|search\s+online|search\s+for|look\s+online|browse\s+(to|the\s+web)|fetch\s+(this|that|the)\s+(url|link|page)|read\s+(this|that|the)\s+(url|link|page))\b/i;

const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;

function sanitizeExtractedUrl(raw: string): string | null {
  const cleaned = raw.replace(/[.,)!?\];:]+$/g, "");
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractValidUrls(text: string, maxUrls = 5): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  const matches = text.match(URL_RE) ?? [];
  for (const raw of matches) {
    const valid = sanitizeExtractedUrl(raw);
    if (valid && !seen.has(valid)) {
      seen.add(valid);
      urls.push(valid);
      if (urls.length >= maxUrls) break;
    }
  }
  return urls;
}

export function detectExplicitWebSearchIntent(userText: string): ExplicitSearchDetection {
  return {
    isExplicitSearch: EXPLICIT_SEARCH_RE.test(userText),
    pastedUrls: extractValidUrls(userText, 5),
  };
}

export interface GroundedWebSearchOptions {
  apiKey: string;
  model: string;
  fallbackModels?: readonly string[];
  queries: string[];
  reason?: string;
  urls?: string[];
  focusDomains?: string[];
  userNote?: string;
  thinkingLevel?: ThinkingLevel;
}

export interface GroundedWebSearchResult {
  summary: string;
  verificationStatus: VerificationStatus;
  sources: GroundingSource[];
}

function parseVerificationStatus(rawText: string): {
  summary: string;
  verificationStatus: VerificationStatus;
} {
  const statusRe =
    /\n?\s*VERIFICATION_STATUS:\s*(verified|partial|ambiguous|no_reliable_sources)\s*$/i;
  const match = rawText.match(statusRe);
  if (!match) {
    return { summary: rawText.trim(), verificationStatus: "partial" };
  }
  const normalized = match[1].toLowerCase() as VerificationStatus;
  return {
    summary: rawText.replace(statusRe, "").trim(),
    verificationStatus: normalized,
  };
}

/**
 * Executes an isolated Gemini Google Search (+ optional URL Context) call with NO functionDeclarations
 * so multi-tool API incompatibilities can never strip live grounding.
 */
export async function executeGroundedWebSearch(
  opts: GroundedWebSearchOptions
): Promise<GroundedWebSearchResult> {
  const todayUtc = new Date().toISOString().slice(0, 10);
  const queries = opts.queries.map((q) => q.trim()).filter(Boolean).slice(0, 3);
  const urls = (opts.urls ?? [])
    .map((u) => sanitizeExtractedUrl(u.trim()))
    .filter((u): u is string => Boolean(u))
    .slice(0, 5);
  const focusDomains = (opts.focusDomains ?? []).map((d) => d.trim()).filter(Boolean).slice(0, 6);

  const systemInstruction = `You are a precision motorsport & sim-racing research assistant. Today's date (UTC) is ${todayUtc}.

SOURCE QUALITY RULES (STRICT):
1. Prioritize official and primary sources FIRST:
   - FIA, Formula1.com, EA Sports / Codemasters official docs & patch notes, Kunos Simulazioni / ACC official docs & patch notes, iRacing, Steam official announcements, official game manuals.
2. Secondary trusted sources:
   - Established motorsport/sim-racing outlets and well-maintained community references: Coach Dave Academy, Traxion.gg, OverTake (formerly RaceDepartment), Autosport, Motorsport.com, corroborated game wikis.
3. Reject low-quality SEO clickbait, AI-generated content farms, social speculation, and unverified forum rumors.

ANTI-HALLUCINATION & AMBIGUITY RULES (CRITICAL):
- NEVER guess, extrapolate, or fill in missing entries in calendars, career event orders, patch notes, car lists, or rule changes.
- Be explicit about game/version/edition specificity (e.g., F1 24 vs F1 25 vs F1 26, ACC base vs DLC).
- If sources conflict, are outdated, paywalled, or do not cleanly confirm an item, clearly label it under **Unverified / Ambiguous Gaps**.
- Structure your output concisely with:
  1. **Verified Facts** (bullet points or clean markdown list/table preserving exact order when requested, noting source/domain and publication/edition context).
  2. **Unverified / Ambiguous Gaps** (explicitly list anything missing, conflicting, or uncertain — or write "None" if fully verified).
- On the VERY LAST LINE, output exactly one of:
  VERIFICATION_STATUS: verified
  VERIFICATION_STATUS: partial
  VERIFICATION_STATUS: ambiguous
  VERIFICATION_STATUS: no_reliable_sources`;

  const promptSections: string[] = [];
  if (opts.reason?.trim()) {
    promptSections.push(`Research Goal: ${opts.reason.trim()}`);
  }
  if (queries.length > 0) {
    promptSections.push(`Search Queries:\n${queries.map((q) => `- ${q}`).join("\n")}`);
  }
  if (focusDomains.length > 0) {
    promptSections.push(`Preferred Official / Trusted Domains: ${focusDomains.join(", ")}`);
  }
  if (urls.length > 0) {
    promptSections.push(`Specific URLs to Inspect Directly:\n${urls.map((u) => `- ${u}`).join("\n")}`);
  }
  if (opts.userNote?.trim()) {
    promptSections.push(`Additional User Clarification: ${opts.userNote.trim()}`);
  }

  const result = await callGemini({
    apiKey: opts.apiKey,
    model: opts.model,
    fallbackModels: opts.fallbackModels,
    systemInstruction,
    contents: [{ role: "user", parts: [{ text: promptSections.join("\n\n") }] }],
    enableGoogleSearch: true,
    enableUrlContext: urls.length > 0,
    functionDeclarations: undefined,
    thinkingLevel: opts.thinkingLevel ?? "LOW",
    maxOutputTokens: 4096,
    attemptTimeoutMs: 35_000,
    totalBudgetMs: 60_000,
  });

  const { summary, verificationStatus } = parseVerificationStatus(result.text);
  return {
    summary,
    verificationStatus,
    sources: result.webSources,
  };
}
