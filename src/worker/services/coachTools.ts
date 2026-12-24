import {
  KNOWLEDGE_CATEGORIES,
  type GroundingSource,
  type KnowledgeSourceUrl,
  type SaveKnowledgeActionPayload,
  type WebSearchActionPayload,
} from "../../shared/types";
import {
  chunkText,
  findKnowledgeDocByTitle,
  getKnowledgeDocDetail,
  parseSourceUrls,
  searchKnowledgeChunks,
} from "../routes/knowledge";
import type {
  GeminiFunctionCall,
  GeminiFunctionDeclaration,
  GeminiToolExecutionResult,
  GeminiToolExecutor,
  ThinkingLevel,
} from "./gemini";
import { createTelemetryToolExecutor } from "./telemetryTools";
import { executeGroundedWebSearch } from "./webSearch";

export const MAX_WEB_SEARCHES_PER_TURN = 2;
const MAX_READ_CHUNKS = 10;

export const COACH_FUNCTION_DECLARATIONS: readonly GeminiFunctionDeclaration[] = [
  {
    name: "web_search",
    description:
      "Search the live web (Google Search) and/or read specific URLs (URL Context) for verified motorsport, F1/ACC/WRC/sim-racing calendars, career event orders, patch notes, car lists, setup rules, or current regulations. If the user hasn't explicitly authorized a web search this turn, this tool automatically pauses and prompts them with an approval card before running. Max 2 searches per turn.",
    parameters: {
      type: "object",
      properties: {
        queries: {
          type: "array",
          items: { type: "string" },
          description: "1 to 3 targeted search queries. Omit only when reading specific pasted URLs.",
        },
        reason: {
          type: "string",
          description: "Brief user-facing explanation of what you are looking up and why.",
        },
        urls: {
          type: "array",
          items: { type: "string" },
          description: "Optional specific http(s) URLs to inspect directly via URL Context.",
        },
        focus_domains: {
          type: "array",
          items: { type: "string" },
          description: "Optional official or trusted domains to prioritize (e.g., formula1.com, ea.com).",
        },
      },
      required: ["queries", "reason"],
    },
  },
  {
    name: "search_knowledge_library",
    description:
      "Keyword-search across ALL documents in the user's Knowledge Library (both user-uploaded manuals and Coach-added calendars/references).",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Keywords to search for (e.g., 'ACC career event order', 'trail braking', 'Barcelona').",
        },
        limit: {
          type: "integer",
          description: "Maximum excerpts to return (default 6, max 12).",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "read_knowledge_doc",
    description:
      "Read a Knowledge Library document by doc_id or exact title (paginated in chunks up to ~14k chars per call so large PDFs stay within context).",
    parameters: {
      type: "object",
      properties: {
        doc_id: {
          type: "string",
          description: "Exact document ID from the Knowledge Library Index or search results.",
        },
        title: {
          type: "string",
          description: "Exact document title (case-insensitive) if doc_id is not known.",
        },
        chunk_start: {
          type: "integer",
          description: "Zero-based starting chunk index (default 0).",
        },
        max_chunks: {
          type: "integer",
          description: "Number of chunks to return (default 6, max 10).",
        },
      },
    },
  },
  {
    name: "save_knowledge_resource",
    description:
      "Propose creating a NEW Knowledge Library resource (e.g., F1 game calendar, ACC career event order, sim mechanics guide) or updating an existing COACH-added resource. Always pauses to show the user a preview & approval modal (with diff on updates) before saving. NEVER modifies user-uploaded documents.",
    parameters: {
      type: "object",
      properties: {
        mode: {
          type: "string",
          enum: ["create", "update"],
          description: "'create' for a new resource, or 'update' to revise an existing Coach-added resource.",
        },
        doc_id: {
          type: "string",
          description: "Required when mode='update' (ID of the existing Coach-added document).",
        },
        title: {
          type: "string",
          description: "Clear, descriptive document title.",
        },
        category: {
          type: "string",
          enum: [...KNOWLEDGE_CATEGORIES],
          description: "Category label for organizing the resource.",
        },
        content: {
          type: "string",
          description: "Full Markdown content of the resource.",
        },
        reason: {
          type: "string",
          description: "Short explanation of why this resource should be saved or updated.",
        },
        change_summary: {
          type: "string",
          description: "Short summary of what changed (used when mode='update').",
        },
        source_urls: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              url: { type: "string" },
            },
            required: ["url"],
          },
          description: "Verified source URLs referenced in the resource.",
        },
      },
      required: ["mode", "title", "category", "content", "reason"],
    },
  },
];

export const COACH_TOOL_NAMES = new Set(COACH_FUNCTION_DECLARATIONS.map((d) => d.name));

export interface CoachToolContext {
  env: Env;
  apiKey: string;
  model: string;
  fallbackModels: readonly string[];
  thinkingLevel?: ThinkingLevel;
  searchApprovedForTurn: boolean;
  allowedUrls: string[];
  searchesExecuted: number;
  collectedWebSources: KnowledgeSourceUrl[];
}

function sanitizeStringArray(raw: unknown, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxLen) break;
  }
  return out;
}

function sanitizeHttpUrls(raw: unknown, maxLen = 5): string[] {
  const candidates = sanitizeStringArray(raw, maxLen * 2);
  const out: string[] = [];
  for (const c of candidates) {
    try {
      const parsed = new URL(c);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        out.push(parsed.toString());
        if (out.length >= maxLen) break;
      }
    } catch {
      // skip invalid URLs
    }
  }
  return out;
}

function normalizeCategory(raw: unknown): string {
  const val = typeof raw === "string" ? raw.trim() : "";
  if ((KNOWLEDGE_CATEGORIES as readonly string[]).includes(val)) {
    return val;
  }
  return "Sim Reference / Rules";
}

function recordWebSources(ctx: CoachToolContext, sources: readonly GroundingSource[]): void {
  const seen = new Set(ctx.collectedWebSources.map((s) => s.url));
  for (const src of sources) {
    if (src.type === "web" && src.url && !seen.has(src.url)) {
      seen.add(src.url);
      ctx.collectedWebSources.push({ title: src.title || src.url, url: src.url });
    }
  }
}

export async function runApprovedWebSearch(
  ctx: CoachToolContext,
  payload: WebSearchActionPayload,
  userNote?: string
): Promise<GeminiToolExecutionResult> {
  if (ctx.searchesExecuted >= MAX_WEB_SEARCHES_PER_TURN) {
    return {
      response: {
        error: `Search limit reached (${MAX_WEB_SEARCHES_PER_TURN} searches per turn). Do NOT guess missing facts — summarize what was verified and clearly note any gaps.`,
      },
    };
  }
  if (!ctx.apiKey || ctx.apiKey === "your_gemini_api_key_here") {
    return {
      response: {
        error: "GEMINI_API_KEY is not configured, so web search cannot run right now.",
      },
    };
  }

  ctx.searchesExecuted++;
  const res = await executeGroundedWebSearch({
    apiKey: ctx.apiKey,
    model: ctx.model,
    fallbackModels: ctx.fallbackModels,
    queries: payload.queries,
    reason: payload.reason,
    urls: payload.urls,
    focusDomains: payload.focus_domains,
    userNote,
    thinkingLevel: "LOW",
  });

  recordWebSources(ctx, res.sources);

  return {
    sources: res.sources,
    response: {
      approved: true,
      searches_used: ctx.searchesExecuted,
      searches_remaining: Math.max(0, MAX_WEB_SEARCHES_PER_TURN - ctx.searchesExecuted),
      verification_status: res.verificationStatus,
      summary: res.summary,
      sources: res.sources.map((s) => ({ title: s.title, url: s.url })),
    },
  };
}

export function createCoachToolExecutor(ctx: CoachToolContext): GeminiToolExecutor {
  const telemetryExecutor = createTelemetryToolExecutor(ctx.env);

  return async (call: GeminiFunctionCall): Promise<GeminiToolExecutionResult> => {
    const args = call.args ?? {};

    if (!COACH_TOOL_NAMES.has(call.name)) {
      return telemetryExecutor(call);
    }

    if (call.name === "search_knowledge_library") {
      const query = String(args.query ?? "").trim();
      if (!query) {
        return { response: { error: "query is required" } };
      }
      const rawLimit = Number(args.limit);
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(12, Math.round(rawLimit))) : 6;
      const hits = await searchKnowledgeChunks(ctx.env.DB, query, limit);
      const uniqueTitles = [...new Set(hits.map((h) => h.doc_title).filter(Boolean))];
      const sources: GroundingSource[] = uniqueTitles.map((title) => ({
        type: "knowledge",
        title: `Knowledge Library: ${title}`,
      }));
      return {
        sources,
        response: {
          query,
          hit_count: hits.length,
          hits: hits.map((h) => ({
            doc_id: h.doc_id,
            doc_title: h.doc_title,
            chunk_index: h.chunk_index,
            content: h.content,
          })),
        },
      };
    }

    if (call.name === "read_knowledge_doc") {
      const docIdArg = typeof args.doc_id === "string" ? args.doc_id.trim() : "";
      const titleArg = typeof args.title === "string" ? args.title.trim() : "";
      if (!docIdArg && !titleArg) {
        return { response: { error: "Provide either doc_id or title." } };
      }

      let targetId = docIdArg;
      if (!targetId && titleArg) {
        const found = await findKnowledgeDocByTitle(ctx.env.DB, titleArg);
        if (!found) {
          return { response: { error: `Knowledge document not found for title: ${titleArg}` } };
        }
        targetId = found.id;
      }

      const detail = await getKnowledgeDocDetail(ctx.env.DB, targetId);
      if (!detail) {
        return { response: { error: `Knowledge document not found: ${targetId}` } };
      }

      const rawStart = Number(args.chunk_start);
      const chunkStart = Number.isFinite(rawStart) ? Math.max(0, Math.round(rawStart)) : 0;
      const rawMax = Number(args.max_chunks);
      const maxChunks = Number.isFinite(rawMax)
        ? Math.max(1, Math.min(MAX_READ_CHUNKS, Math.round(rawMax)))
        : 6;

      const { results: chunkRows } = await ctx.env.DB.prepare(
        "SELECT chunk_index, content FROM knowledge_chunks WHERE doc_id = ? ORDER BY chunk_index ASC"
      )
        .bind(detail.id)
        .all<{ chunk_index: number; content: string }>();

      const allChunks =
        chunkRows && chunkRows.length > 0
          ? chunkRows.map((r) => String(r.content ?? ""))
          : chunkText(detail.content);
      const slice = allChunks.slice(chunkStart, chunkStart + maxChunks);
      const endIdx = chunkStart + slice.length;

      return {
        sources: [{ type: "knowledge", title: `Knowledge Library: ${detail.title}` }],
        response: {
          doc_id: detail.id,
          title: detail.title,
          category: detail.category,
          source_type: detail.source_type ?? "user",
          source_urls: detail.source_urls ?? [],
          updated_at: detail.updated_at ?? detail.created_at,
          total_chunks: allChunks.length,
          returned_range: slice.length > 0 ? `${chunkStart}..${endIdx - 1}` : "empty",
          has_more_chunks: endIdx < allChunks.length,
          content: slice.join("\n\n"),
        },
      };
    }

    if (call.name === "web_search") {
      const queries = sanitizeStringArray(args.queries, 3);
      const urls = sanitizeHttpUrls(args.urls, 5);
      const focusDomains = sanitizeStringArray(args.focus_domains, 6);
      const reason =
        String(args.reason ?? "").trim() ||
        "Verify current racing or sim-racing information from authoritative online sources.";

      if (queries.length === 0 && urls.length === 0) {
        return { response: { error: "Provide at least one search query or valid URL." } };
      }

      if (ctx.searchesExecuted >= MAX_WEB_SEARCHES_PER_TURN) {
        return {
          response: {
            error: `Search limit reached (${MAX_WEB_SEARCHES_PER_TURN} searches per turn). Do NOT guess missing facts — summarize what was verified and clearly note any gaps.`,
          },
        };
      }

      const payload: WebSearchActionPayload = {
        queries,
        reason,
        ...(urls.length > 0 ? { urls } : {}),
        ...(focusDomains.length > 0 ? { focus_domains: focusDomains } : {}),
      };

      const isAllowedUrlOnly =
        urls.length > 0 &&
        queries.length === 0 &&
        urls.every((u) => ctx.allowedUrls.includes(u));

      if (ctx.searchApprovedForTurn || isAllowedUrlOnly) {
        return runApprovedWebSearch(ctx, payload);
      }

      return {
        response: {},
        suspend: {
          actionType: "web_search",
          payload,
        },
      };
    }

    if (call.name === "save_knowledge_resource") {
      const mode: "create" | "update" = args.mode === "update" ? "update" : "create";
      const title = String(args.title ?? "").trim();
      const category = normalizeCategory(args.category);
      const content = String(args.content ?? "").trim();
      const reason =
        String(args.reason ?? "").trim() || "Save this verified reference to your Knowledge Library.";
      const changeSummary =
        typeof args.change_summary === "string" && args.change_summary.trim()
          ? args.change_summary.trim()
          : undefined;

      if (!title || !content) {
        return { response: { error: "Both title and content are required." } };
      }

      const explicitUrls = parseSourceUrls(args.source_urls);
      const mergedUrls = parseSourceUrls([...explicitUrls, ...ctx.collectedWebSources]);

      let payload: SaveKnowledgeActionPayload = {
        mode,
        title,
        category,
        content,
        reason,
        ...(changeSummary ? { change_summary: changeSummary } : {}),
        ...(mergedUrls.length > 0 ? { source_urls: mergedUrls } : {}),
      };

      if (mode === "update") {
        let existingDocId = typeof args.doc_id === "string" ? args.doc_id.trim() : "";
        if (!existingDocId) {
          const byTitle = await findKnowledgeDocByTitle(ctx.env.DB, title);
          if (byTitle) existingDocId = byTitle.id;
        }
        if (!existingDocId) {
          return {
            response: {
              error: "Target document not found. Use mode='create' instead.",
            },
          };
        }

        const existing = await getKnowledgeDocDetail(ctx.env.DB, existingDocId);
        if (!existing) {
          return {
            response: {
              error: "Target document not found. Use mode='create' instead.",
            },
          };
        }

        if (existing.source_type !== "coach") {
          return {
            response: {
              error: `Cannot edit user-uploaded document '${existing.title}'. Propose creating a separate Coach-added resource with mode='create' instead.`,
            },
          };
        }

        payload = {
          ...payload,
          doc_id: existing.id,
          existing_doc: {
            id: existing.id,
            title: existing.title,
            category: existing.category,
            content: existing.content,
            updated_at: existing.updated_at ?? existing.created_at,
          },
        };
      }

      return {
        response: {},
        suspend: {
          actionType: "save_knowledge",
          payload,
        },
      };
    }

    return { response: { error: `Unknown tool: ${call.name}` } };
  };
}
