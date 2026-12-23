import React, { useState } from "react";
import { BookOpen, FileUp, Loader2, MapPin, Plus, Trash2 } from "lucide-react";
import {
  GT_SETUP_MECHANICS_GUIDE,
  GT_TRACK_REFERENCES,
  RALLY_SETUP_MECHANICS_GUIDE,
  TRACK_REFERENCES,
  WRC_STAGE_HINTS,
} from "../../shared/disciplineReferenceData";
import type { KnowledgeDoc } from "../../shared/types";
import { extractTextFromPdf } from "../pdfExtract";

interface KnowledgeLibraryProps {
  docs: KnowledgeDoc[];
  onAddDoc: (doc: {
    title: string;
    category: string;
    source_filename?: string;
    content: string;
  }) => Promise<void>;
  onDeleteDoc: (id: string) => Promise<void>;
}

type RefTab = "formula" | "gt" | "rally";

export const KnowledgeLibrary: React.FC<KnowledgeLibraryProps> = ({
  docs,
  onAddDoc,
  onDeleteDoc,
}) => {
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("Notebook Import");
  const [sourceFilename, setSourceFilename] = useState("");
  const [content, setContent] = useState("");
  const [refTab, setRefTab] = useState<RefTab>("gt");
  const [submitting, setSubmitting] = useState(false);
  const [extractStatus, setExtractStatus] = useState<string | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);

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

  const activeTracks = refTab === "formula" ? Object.values(TRACK_REFERENCES) : Object.values(GT_TRACK_REFERENCES);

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
            <option>Notebook Import</option>
            <option>Track / Stage Guide</option>
            <option>Car Setup</option>
            <option>Driving Technique</option>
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
              {docs.map((d) => (
                <div
                  key={d.id}
                  className="flex items-start justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-950/70 p-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-zinc-100">{d.title}</div>
                    <div className="text-[11px] text-zinc-500">
                      {d.category} · {d.chunk_count} searchable chunk{d.chunk_count === 1 ? "" : "s"}
                    </div>
                  </div>
                  <button
                    onClick={() => onDeleteDoc(d.id)}
                    className="rounded p-1 text-zinc-500 hover:bg-rose-500/10 hover:text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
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
                <div key={`${h.rally}-${h.stage}`} className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 text-xs">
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
    </div>
  );
};
