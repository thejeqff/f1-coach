import React, { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  BookOpen,
  ExternalLink,
  FileDiff,
  Globe,
  Loader2,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { buildCompactDiffHunks, computeLineDiff } from "../../shared/lineDiff";
import {
  KNOWLEDGE_CATEGORIES,
  type PendingCoachAction,
} from "../../shared/types";

const REMARK_PLUGINS = [remarkGfm];

export interface ResolveCoachActionExtra {
  edited_web_search?: {
    queries: string[];
    urls?: string[];
    note?: string;
  };
  edited_knowledge?: {
    title: string;
    category: string;
    content: string;
  };
}

interface CoachActionModalProps {
  action: PendingCoachAction;
  busy: boolean;
  error?: string | null;
  onMinimize: () => void;
  onResolve: (
    decision: "approve" | "decline",
    extra?: ResolveCoachActionExtra
  ) => Promise<void> | void;
}

type KnowledgeModalTab = "preview" | "edit" | "diff";

export const CoachActionModal: React.FC<CoachActionModalProps> = ({
  action,
  busy,
  error = null,
  onMinimize,
  onResolve,
}) => {
  // Web search editable state
  const [queries, setQueries] = useState<string[]>([]);
  const [urls, setUrls] = useState<string[]>([]);
  const [searchNote, setSearchNote] = useState("");

  // Save knowledge editable state
  const [docTitle, setDocTitle] = useState("");
  const [docCategory, setDocCategory] = useState<string>(KNOWLEDGE_CATEGORIES[1]);
  const [docContent, setDocContent] = useState("");
  const [kbTab, setKbTab] = useState<KnowledgeModalTab>("preview");

  useEffect(() => {
    if (action.action_type === "web_search") {
      setQueries(
        action.payload.queries.length > 0 ? [...action.payload.queries] : [""]
      );
      setUrls(action.payload.urls ? [...action.payload.urls] : []);
      setSearchNote("");
    } else {
      setDocTitle(action.payload.title);
      setDocCategory(action.payload.category);
      setDocContent(action.payload.content);
      setKbTab(
        action.payload.mode === "update" && action.payload.existing_doc
          ? "diff"
          : "preview"
      );
    }
  }, [action]);

  const diffHunks = useMemo(() => {
    if (action.action_type !== "save_knowledge" || !action.payload.existing_doc) {
      return [];
    }
    const raw = computeLineDiff(action.payload.existing_doc.content, docContent);
    return buildCompactDiffHunks(raw, 3);
  }, [action, docContent]);

  const diffStats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const h of diffHunks) {
      if (h.kind === "line") {
        if (h.type === "add") added++;
        else if (h.type === "remove") removed++;
      }
    }
    return { added, removed };
  }, [diffHunks]);

  if (action.action_type === "web_search") {
    const cleanedQueries = queries.map((q) => q.trim()).filter(Boolean);
    const canApprove = cleanedQueries.length > 0 || urls.length > 0;

    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        onClick={onMinimize}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Approve web search"
          onClick={(e) => e.stopPropagation()}
          className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl"
        >
          {/* Header */}
          <div className="flex items-start justify-between gap-3 border-b border-zinc-800 bg-zinc-900/70 px-5 py-4">
            <div className="flex items-start gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
                <Globe className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-zinc-100">
                  Web Search Request
                </h3>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Pit Wall Coach wants to look something up online. Review or edit before running.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onMinimize}
              title="Minimize (keep pending)"
              className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-4 overflow-y-auto px-5 py-4 text-xs">
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-sky-400">
                Why the Coach wants to search
              </div>
              <p className="leading-relaxed text-zinc-200">{action.payload.reason}</p>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="font-medium text-zinc-300">
                  Search Queries (editable)
                </label>
                {queries.length < 3 && (
                  <button
                    type="button"
                    onClick={() => setQueries((prev) => [...prev, ""])}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-sky-300 hover:bg-sky-500/10"
                  >
                    <Plus className="h-3 w-3" /> Add query
                  </button>
                )}
              </div>
              <div className="space-y-2">
                {queries.map((q, idx) => (
                  <div key={idx} className="flex items-center gap-1.5">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                      <input
                        value={q}
                        onChange={(e) =>
                          setQueries((prev) =>
                            prev.map((item, i) => (i === idx ? e.target.value : item))
                          )
                        }
                        placeholder="Enter search query..."
                        className="w-full rounded-lg border border-zinc-700 bg-zinc-900 py-2 pl-8 pr-3 text-base text-zinc-100 placeholder-zinc-500 focus:border-sky-500 focus:outline-none sm:text-xs"
                      />
                    </div>
                    {(queries.length > 1 || urls.length > 0) && (
                      <button
                        type="button"
                        aria-label="Remove query"
                        onClick={() =>
                          setQueries((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="rounded-lg p-2 text-zinc-500 hover:bg-rose-500/10 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {urls.length > 0 && (
              <div>
                <div className="mb-1.5 font-medium text-zinc-300">
                  Direct URLs to Read (URL Context)
                </div>
                <div className="space-y-1.5">
                  {urls.map((u, idx) => (
                    <div
                      key={u}
                      className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-2.5 py-1.5"
                    >
                      <a
                        href={u}
                        target="_blank"
                        rel="noreferrer"
                        className="flex min-w-0 items-center gap-1.5 truncate text-[11px] text-sky-300 hover:underline"
                      >
                        <ExternalLink className="h-3 w-3 shrink-0" />
                        <span className="truncate">{u}</span>
                      </a>
                      <button
                        type="button"
                        aria-label="Remove URL"
                        onClick={() =>
                          setUrls((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="rounded p-1 text-zinc-500 hover:text-rose-400"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="mb-1 block font-medium text-zinc-300">
                Optional Note / Clarification
              </label>
              <input
                value={searchNote}
                onChange={(e) => setSearchNote(e.target.value)}
                placeholder='e.g., "F1 25, not F1 24" or "base game only"'
                className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-base text-zinc-100 placeholder-zinc-500 focus:border-sky-500 focus:outline-none sm:text-xs"
              />
            </div>

            <div className="flex items-start gap-2 rounded-xl border border-emerald-500/20 bg-emerald-950/20 px-3 py-2.5 text-[11px] text-emerald-200">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>
                Prioritizes official docs, patch notes, FIA, and trusted sim-racing outlets — won&apos;t guess if results are ambiguous or conflicting. Allows up to 1 follow-up refinement query in this turn.
              </span>
            </div>

            {error && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
                {error}
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-zinc-800 bg-zinc-900/50 px-5 py-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => onResolve("decline")}
              className="rounded-xl border border-zinc-700 px-3.5 py-2 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-50"
            >
              Decline
            </button>
            <button
              type="button"
              disabled={busy || !canApprove}
              onClick={() =>
                onResolve("approve", {
                  edited_web_search: {
                    queries: cleanedQueries,
                    ...(action.payload.urls || urls.length > 0 ? { urls } : {}),
                    ...(searchNote.trim() ? { note: searchNote.trim() } : {}),
                  },
                })
              }
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-sky-400 disabled:opacity-50"
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Search className="h-3.5 w-3.5" />
              )}
              {busy ? "Searching..." : "Approve & Search"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // save_knowledge approval modal
  const isUpdate = action.payload.mode === "update";
  const hasExisting = Boolean(isUpdate && action.payload.existing_doc);
  const canSave = Boolean(docTitle.trim() && docContent.trim());

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onMinimize}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isUpdate ? "Approve resource update" : "Approve new knowledge resource"}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-zinc-800 bg-zinc-900/70 px-5 py-4">
          <div className="flex items-start gap-2.5">
            <div
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                isUpdate
                  ? "bg-amber-500/15 text-amber-400"
                  : "bg-violet-500/15 text-violet-400"
              }`}
            >
              {isUpdate ? (
                <FileDiff className="h-4 w-4" />
              ) : (
                <BookOpen className="h-4 w-4" />
              )}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-zinc-100">
                  {isUpdate ? "Update Knowledge Resource" : "Save to Knowledge Library"}
                </h3>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                    isUpdate
                      ? "bg-amber-500/15 text-amber-300"
                      : "bg-violet-500/15 text-violet-300"
                  }`}
                >
                  {isUpdate ? "Proposed Update" : "New Coach Resource"}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-zinc-400">
                {action.payload.reason}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onMinimize}
            title="Minimize (keep pending)"
            className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col space-y-3 overflow-y-auto px-5 py-4 text-xs">
          {isUpdate && action.payload.change_summary && (
            <div className="rounded-xl border border-amber-500/25 bg-amber-950/25 px-3 py-2.5 text-amber-100">
              <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-400">
                What changed
              </div>
              <p className="leading-relaxed">{action.payload.change_summary}</p>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1 block font-medium text-zinc-300">Title</label>
              <input
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-base text-zinc-100 focus:border-violet-500 focus:outline-none sm:text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block font-medium text-zinc-300">Category</label>
              <select
                value={docCategory}
                onChange={(e) => setDocCategory(e.target.value)}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-base text-zinc-100 focus:border-violet-500 focus:outline-none sm:text-xs"
              >
                {KNOWLEDGE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Preview / Edit / Diff tabs */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex gap-1 rounded-lg border border-zinc-800 bg-zinc-900 p-1 text-[11px]">
              {(
                [
                  ["preview", "Preview"],
                  ["edit", "Edit"],
                  ...(hasExisting ? ([["diff", `Diff (+${diffStats.added}/-${diffStats.removed})`]] as const) : []),
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setKbTab(id)}
                  className={`rounded px-2.5 py-1 font-medium transition ${
                    kbTab === id
                      ? "bg-violet-500/20 text-violet-200"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="text-[11px] text-zinc-500">
              {docContent.length.toLocaleString()} chars
            </span>
          </div>

          {kbTab === "preview" && (
            <div className="max-h-72 min-h-[160px] overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
              <div className="prose prose-invert prose-sm max-w-none prose-p:my-1.5 prose-headings:text-emerald-300 prose-table:text-xs prose-code:text-emerald-300">
                <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>
                  {docContent || "*No content*"}
                </ReactMarkdown>
              </div>
            </div>
          )}

          {kbTab === "edit" && (
            <textarea
              rows={12}
              value={docContent}
              onChange={(e) => setDocContent(e.target.value)}
              className="min-h-[200px] w-full flex-1 rounded-xl border border-zinc-700 bg-zinc-900 p-3 font-mono text-xs leading-relaxed text-zinc-100 focus:border-violet-500 focus:outline-none"
            />
          )}

          {kbTab === "diff" && hasExisting && (
            <div className="max-h-72 min-h-[160px] overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900/80 font-mono text-[11px] leading-relaxed">
              {diffHunks.length === 0 ? (
                <div className="p-4 text-center text-zinc-500">No changes detected.</div>
              ) : (
                diffHunks.map((item, idx) =>
                  item.kind === "separator" ? (
                    <div
                      key={idx}
                      className="border-y border-zinc-800/80 bg-zinc-950/70 px-3 py-1 text-center text-[10px] text-zinc-500"
                    >
                      ··· {item.skippedCount} unchanged line{item.skippedCount === 1 ? "" : "s"} ···
                    </div>
                  ) : (
                    <div
                      key={idx}
                      className={`whitespace-pre-wrap break-words px-3 py-0.5 ${
                        item.type === "add"
                          ? "bg-emerald-500/15 text-emerald-200"
                          : item.type === "remove"
                            ? "bg-rose-500/15 text-rose-200 line-through decoration-rose-400/50"
                            : "text-zinc-400"
                      }`}
                    >
                      <span className="mr-2 inline-block w-3 select-none opacity-60">
                        {item.type === "add" ? "+" : item.type === "remove" ? "-" : " "}
                      </span>
                      {item.text || " "}
                    </div>
                  )
                )
              )}
            </div>
          )}

          {action.payload.source_urls && action.payload.source_urls.length > 0 && (
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Verified Sources Attached
              </div>
              <div className="flex flex-wrap gap-1.5">
                {action.payload.source_urls.map((s) => (
                  <a
                    key={s.url}
                    href={s.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-sky-300 hover:border-sky-500/40"
                  >
                    <Globe className="h-3 w-3 shrink-0" />
                    <span className="max-w-[220px] truncate">{s.title}</span>
                    <ExternalLink className="h-2.5 w-2.5 opacity-60" />
                  </a>
                ))}
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-800 bg-zinc-900/50 px-5 py-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => onResolve("decline")}
            className="rounded-xl border border-zinc-700 px-3.5 py-2 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-50"
          >
            Decline
          </button>
          <button
            type="button"
            disabled={busy || !canSave}
            onClick={() =>
              onResolve("approve", {
                edited_knowledge: {
                  title: docTitle.trim(),
                  category: docCategory,
                  content: docContent.trim(),
                },
              })
            }
            className="inline-flex items-center gap-1.5 rounded-xl bg-violet-500 px-4 py-2 text-xs font-semibold text-white transition hover:bg-violet-400 disabled:opacity-50"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <BookOpen className="h-3.5 w-3.5" />
            )}
            {busy
              ? "Saving..."
              : isUpdate
                ? "Update Resource"
                : "Save to Library"}
          </button>
        </div>
      </div>
    </div>
  );
};
