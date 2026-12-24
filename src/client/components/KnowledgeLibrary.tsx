import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  BookOpen,
  ExternalLink,
  FileUp,
  Globe,
  Loader2,
  MapPin,
  Plus,
  Save,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  GT_SETUP_MECHANICS_GUIDE,
  GT_TRACK_REFERENCES,
  RALLY_SETUP_MECHANICS_GUIDE,
  TRACK_REFERENCES,
  WRC_STAGE_HINTS,
} from "../../shared/disciplineReferenceData";
import {
  KNOWLEDGE_CATEGORIES,
  type KnowledgeDoc,
  type KnowledgeDocDetail,
} from "../../shared/types";
import { api } from "../api";
import { extractTextFromPdf } from "../pdfExtract";

const REMARK_PLUGINS = [remarkGfm];

interface KnowledgeLibraryProps {
  docs: KnowledgeDoc[];
  onAddDoc: (doc: {
    title: string;
    category: string;
    source_filename?: string;
    content: string;
  }) => Promise<void>;
  onUpdateDoc: (
    id: string,
    patch: { title: string; category: string; content: string }
  ) => Promise<void>;
  onDeleteDoc: (id: string) => Promise<void>;
}

type RefTab = "formula" | "gt" | "rally";
type DocModalTab = "read" | "edit";

const KnowledgeLibraryInner: React.FC<KnowledgeLibraryProps> = ({
  docs,
  onAddDoc,
  onUpdateDoc,
  onDeleteDoc,
}) => {
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<string>(KNOWLEDGE_CATEGORIES[0]);
  const [sourceFilename, setSourceFilename] = useState("");
  const [content, setContent] = useState("");
  const [refTab, setRefTab] = useState<RefTab>("gt");
  const [submitting, setSubmitting] = useState(false);
  const [extractStatus, setExtractStatus] = useState<string | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);

  // Viewer / Editor Modal state
  const [selectedDoc, setSelectedDoc] = useState<KnowledgeDocDetail | null>(null);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [modalTab, setModalTab] = useState<DocModalTab>("read");
  const [editTitle, setEditTitle] = useState("");
  const [editCategory, setEditCategory] = useState<string>(KNOWLEDGE_CATEGORIES[0]);
  const [editContent, setEditContent] = useState("");
  const [savingDoc, setSavingDoc] = useState(false);
  const [docModalError, setDocModalError] = useState<string | null>(null);

  const openDocModal = async (doc: KnowledgeDoc) => {
    setLoadingDoc(true);
    setDocModalError(null);
    setModalTab("read");
    setSelectedDoc({
      ...doc,
      content: "",
    });
    try {
      const { doc: detail } = await api.getKnowledgeDoc(doc.id);
      setSelectedDoc(detail);
      setEditTitle(detail.title);
      setEditCategory(detail.category);
      setEditContent(detail.content);
    } catch (err) {
      setDocModalError(
        err instanceof Error ? err.message : "Failed to load document content."
      );
    } finally {
      setLoadingDoc(false);
    }
  };

  const closeDocModal = () => {
    setSelectedDoc(null);
    setDocModalError(null);
  };

  const handleSaveDocEdit = async () => {
    if (!selectedDoc || !editTitle.trim() || !editContent.trim() || savingDoc) return;
    setSavingDoc(true);
    setDocModalError(null);
    try {
      await onUpdateDoc(selectedDoc.id, {
        title: editTitle.trim(),
        category: editCategory,
        content: editContent.trim(),
      });
      setSelectedDoc((prev) =>
        prev
          ? {
              ...prev,
              title: editTitle.trim(),
              category: editCategory,
              content: editContent.trim(),
              updated_at: new Date().toISOString(),
            }
          : null
      );
      setModalTab("read");
    } catch (err) {
      setDocModalError(
        err instanceof Error ? err.message : "Failed to save changes."
      );
    } finally {
      setSavingDoc(false);
    }
  };

  const readFileText = async (file: File, fileLabel?: string): Promise<string> => {
    if (file.name.toLowerCase().endsWith(".pdf") || file.type === "application/pdf") {
      const result = await extractTextFromPdf(file, (page, total) => {
        const prefix = fileLabel ? `${fileLabel}: ` : "";
        setExtractStatus(`${prefix}Extracting PDF page ${page} / ${total}...`);
      });
      if (!result.text.trim()) {
        throw new Error(`"${file.name}" has no selectable text.`);
      }
      return result.text;
    }
    return file.text();
  };

  const handleFileLoad = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0) return;
    setExtractError(null);

    if (files.length === 1) {
      const file = files[0];
      try {
        setExtractStatus(`Reading ${file.name}...`);
        const text = await readFileText(file);
        if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "));
        setSourceFilename(file.name);
        setContent(text);
        setExtractStatus(`Loaded ${file.name} (${text.length.toLocaleString()} chars).`);
      } catch (err) {
        setExtractStatus(null);
        setExtractError(err instanceof Error ? err.message : "Failed to read file.");
      }
      return;
    }

    setSubmitting(true);
    let added = 0;
    const failed: string[] = [];
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        try {
          setExtractStatus(`Importing ${i + 1} / ${files.length}: ${file.name}...`);
          const text = await readFileText(file, `[${i + 1}/${files.length}]`);
          await onAddDoc({
            title: file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "),
            category,
            source_filename: file.name,
            content: text,
          });
          added++;
        } catch (err) {
          failed.push(`${file.name} (${err instanceof Error ? err.message : "error"})`);
        }
      }
      setExtractStatus(`Batch import complete: ${added} document${added === 1 ? "" : "s"} indexed.`);
      if (failed.length > 0) setExtractError(`Failed: ${failed.join("; ")}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    setSubmitting(true);
    setExtractError(null);
    try {
      await onAddDoc({ title, category, source_filename: sourceFilename || undefined, content });
      setTitle("");
      setSourceFilename("");
      setContent("");
      setExtractStatus(null);
    } catch (err) {
      setExtractError(err instanceof Error ? err.message : "Failed to index document.");
    } finally {
      setSubmitting(false);
    }
  };

  const activeTracks =
    refTab === "formula" ? Object.values(TRACK_REFERENCES) : Object.values(GT_TRACK_REFERENCES);

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 p-4 lg:grid-cols-12">
      <div className="space-y-4 lg:col-span-5">
        <form
          onSubmit={handleSubmit}
          className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
              <BookOpen className="h-4 w-4 text-violet-400" />
              Import Notebook / Reference Notes
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 hover:border-violet-500/50">
              <FileUp className="h-3.5 w-3.5" /> Load .pdf/.md/.txt
              <input
                type="file"
                multiple
                accept=".pdf,.md,.txt,.csv,.json,application/pdf"
                onChange={handleFileLoad}
                className="hidden"
              />
            </label>
          </div>

          <p className="text-xs text-zinc-400">
            Load PDFs, Markdown, or notes for any discipline (F1, GT3, Rally, setup sheets).
          </p>

          {extractStatus && (
            <div className="flex items-center gap-2 rounded-lg border border-violet-500/30 bg-violet-500/10 px-3 py-2 text-xs text-violet-200">
              {submitting && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />}
              <span>{extractStatus}</span>
            </div>
          )}

          {extractError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {extractError}
            </div>
          )}

          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Document title (e.g., Imola GT3 Notes or WRC Gravel Guide)"
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
          />

          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
          >
            {KNOWLEDGE_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          <textarea
            rows={7}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Paste notes or load a .md / .txt / .pdf file..."
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100"
          />

          <button
            type="submit"
            disabled={submitting || !title.trim() || !content.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-violet-500 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-400 disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            {submitting ? "Indexing..." : "Add to Knowledge Library"}
          </button>
        </form>

        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-violet-400">
            Your Indexed Documents ({docs.length})
          </h3>
          {docs.length === 0 ? (
            <p className="text-xs text-zinc-500">No personal notes added yet.</p>
          ) : (
            <div className="space-y-2">
              {docs.map((d) => {
                const isCoach = d.source_type === "coach";
                const updatedDate = (d.updated_at || d.created_at || "").slice(0, 10);
                return (
                  <div
                    key={d.id}
                    onClick={() => void openDocModal(d)}
                    className="group flex cursor-pointer items-start justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 transition hover:border-violet-500/40 hover:bg-zinc-900/80"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium text-zinc-100 group-hover:text-violet-200">
                          {d.title}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            isCoach
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-violet-500/15 text-violet-300"
                          }`}
                        >
                          {isCoach && <Sparkles className="h-2.5 w-2.5" />}
                          {isCoach ? "Coach-Added" : "Uploaded"}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-zinc-500">
                        {d.category} · {d.chunk_count} chunk{d.chunk_count === 1 ? "" : "s"}
                        {updatedDate ? ` · Updated ${updatedDate}` : ""}
                      </div>
                      {d.source_urls && d.source_urls.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {d.source_urls.slice(0, 3).map((s) => (
                            <a
                              key={s.url}
                              href={s.url}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-sky-300 hover:border-sky-500/40"
                            >
                              <Globe className="h-2.5 w-2.5 shrink-0" />
                              <span className="max-w-[140px] truncate">{s.title}</span>
                              <ExternalLink className="h-2 w-2 opacity-60" />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      title="Delete document"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onDeleteDoc(d.id);
                      }}
                      className="rounded p-1 text-zinc-500 hover:bg-rose-500/10 hover:text-rose-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Discipline-Tabbed Built-In Reference */}
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 lg:col-span-7">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <MapPin className="h-4 w-4 text-amber-400" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Built-In Verified Track, Stage &amp; Setup Reference
              </h2>
              <p className="text-xs text-zinc-400">
                Automatically injected into Pit Wall Coach based on the active discipline.
              </p>
            </div>
          </div>

          <div className="flex gap-1 rounded-lg border border-zinc-800 bg-zinc-950 p-1 text-[11px]">
            {(
              [
                ["formula", "Formula (F1)"],
                ["gt", "GT / ACC"],
                ["rally", "Rally / WRC"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setRefTab(id)}
                className={`rounded px-2.5 py-1 font-medium transition ${
                  refTab === id
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {refTab === "gt" && (
          <pre className="mb-4 whitespace-pre-wrap rounded-xl border border-emerald-500/20 bg-emerald-950/20 p-3 font-sans text-[11px] leading-relaxed text-emerald-100">
            {GT_SETUP_MECHANICS_GUIDE}
          </pre>
        )}

        {refTab === "rally" ? (
          <div className="space-y-4">
            <pre className="whitespace-pre-wrap rounded-xl border border-amber-500/20 bg-amber-950/20 p-3 font-sans text-[11px] leading-relaxed text-amber-100">
              {RALLY_SETUP_MECHANICS_GUIDE}
            </pre>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {WRC_STAGE_HINTS.map((h) => (
                <div
                  key={`${h.rally}-${h.stage}`}
                  className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-zinc-100">{h.stage}</span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] capitalize text-amber-300">
                      {h.surface} · {(h.length_m / 1000).toFixed(1)} km
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-500">{h.rally}</div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {activeTracks.map((t) => (
              <div
                key={t.city}
                className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-100">{t.city}</span>
                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                    {t.turns_count} turns · {t.downforce_profile}
                  </span>
                </div>
                <div className="text-[11px] text-zinc-500">{t.circuit_name}</div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">
                  {t.key_characteristics}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Document Viewer / Editor Modal */}
      {selectedDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={closeDocModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={selectedDoc.title}
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3 border-b border-zinc-800 bg-zinc-900/70 px-5 py-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="truncate text-sm font-semibold text-zinc-100">
                    {selectedDoc.title}
                  </h3>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      selectedDoc.source_type === "coach"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-violet-500/15 text-violet-300"
                    }`}
                  >
                    {selectedDoc.source_type === "coach" ? "Coach-Added" : "Uploaded"}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-zinc-400">
                  {selectedDoc.category} · Updated{" "}
                  {(selectedDoc.updated_at || selectedDoc.created_at || "").slice(0, 10)}
                </p>
              </div>
              <button
                type="button"
                onClick={closeDocModal}
                className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900/30 px-5 py-2">
              <div className="flex gap-1 rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-[11px]">
                {(
                  [
                    ["read", "Read"],
                    ["edit", "Edit"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setModalTab(id)}
                    className={`rounded px-3 py-1 font-medium transition ${
                      modalTab === id
                        ? "bg-violet-500/20 text-violet-200"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {selectedDoc.source_filename && (
                <span className="truncate font-mono text-[10px] text-zinc-500">
                  {selectedDoc.source_filename}
                </span>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {loadingDoc ? (
                <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-400">
                  <Loader2 className="h-4 w-4 animate-spin text-violet-400" />
                  <span>Loading document content...</span>
                </div>
              ) : modalTab === "read" ? (
                <div className="space-y-4">
                  {selectedDoc.source_urls && selectedDoc.source_urls.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 border-b border-zinc-800 pb-3">
                      {selectedDoc.source_urls.map((s) => (
                        <a
                          key={s.url}
                          href={s.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-sky-300 hover:border-sky-500/40"
                        >
                          <Globe className="h-3 w-3 shrink-0" />
                          <span className="max-w-[240px] truncate">{s.title}</span>
                          <ExternalLink className="h-2.5 w-2.5 opacity-60" />
                        </a>
                      ))}
                    </div>
                  )}
                  <div className="prose prose-invert prose-sm max-w-none prose-p:my-2 prose-headings:text-emerald-300 prose-table:text-xs prose-code:text-emerald-300">
                    <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>
                      {selectedDoc.content || selectedDoc.content_preview}
                    </ReactMarkdown>
                  </div>
                </div>
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="sm:col-span-2">
                      <label className="mb-1 block font-medium text-zinc-300">Title</label>
                      <input
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-100 focus:border-violet-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-medium text-zinc-300">Category</label>
                      <select
                        value={editCategory}
                        onChange={(e) => setEditCategory(e.target.value)}
                        className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-100 focus:border-violet-500 focus:outline-none"
                      >
                        {KNOWLEDGE_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-zinc-300">Content (Markdown)</label>
                    <textarea
                      rows={15}
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      className="w-full rounded-xl border border-zinc-700 bg-zinc-900 p-3 font-mono text-xs leading-relaxed text-zinc-100 focus:border-violet-500 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {docModalError && (
                <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
                  {docModalError}
                </div>
              )}
            </div>

            {modalTab === "edit" && (
              <div className="flex items-center justify-end gap-2 border-t border-zinc-800 bg-zinc-900/50 px-5 py-3">
                <button
                  type="button"
                  onClick={() => setModalTab("read")}
                  className="rounded-xl border border-zinc-700 px-3.5 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingDoc || !editTitle.trim() || !editContent.trim()}
                  onClick={() => void handleSaveDocEdit()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-violet-500 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-400 disabled:opacity-50"
                >
                  {savingDoc ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  {savingDoc ? "Re-indexing..." : "Save & Re-index"}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export const KnowledgeLibrary = React.memo(KnowledgeLibraryInner);
KnowledgeLibrary.displayName = "KnowledgeLibrary";
