import React, { useState } from "react";
import { BookOpen, FileUp, MapPin, Plus, Trash2 } from "lucide-react";
import type { KnowledgeDoc } from "../../shared/types";
import { TRACK_REFERENCES } from "../../shared/f1ReferenceData";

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

export const KnowledgeLibrary: React.FC<KnowledgeLibraryProps> = ({
  docs,
  onAddDoc,
  onDeleteDoc,
}) => {
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("Notebook Import");
  const [content, setContent] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleFileLoad = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    if (!title) setTitle(file.name.replace(/\.[^.]+$/, ""));
    setContent(text);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    setSubmitting(true);
    try {
      await onAddDoc({ title, category, content });
      setTitle("");
      setContent("");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 p-4 lg:grid-cols-12">
      {/* Left: Add Notebook notes / markdown */}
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
              <FileUp className="h-3.5 w-3.5" /> Load .md/.txt
              <input
                type="file"
                accept=".md,.txt,.csv,.json"
                onChange={handleFileLoad}
                className="hidden"
              />
            </label>
          </div>

          <p className="text-xs text-zinc-400">
            Bring over your favorite Gemini Notebook guides, setup notes, or driving technique docs.
            They are automatically chunked and searched whenever relevant—without slowing down chat.
          </p>

          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Document title (e.g., Trail Braking Guide or Zandvoort Notes)"
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
          />

          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
          >
            <option>Notebook Import</option>
            <option>Track Guide</option>
            <option>Car Setup</option>
            <option>Driving Technique</option>
          </select>

          <textarea
            rows={7}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Paste notes or load a .md / .txt file..."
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

        {/* Uploaded Docs List */}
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

      {/* Right: Pre-loaded Verified F1 Circuit Reference */}
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 lg:col-span-7">
        <div className="mb-4 flex items-center gap-2">
          <MapPin className="h-4 w-4 text-amber-400" />
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">
              Built-in Verified F1 Circuit & Mechanics Reference
            </h2>
            <p className="text-xs text-zinc-400">
              Automatically injected into your coach to prevent hallucinations on turn numbers,
              corner directions, and 2024/2025/2026 regulations.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {Object.values(TRACK_REFERENCES).map((t) => (
            <div
              key={t.city}
              className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5 text-xs"
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-zinc-100">{t.city}</span>
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                  {t.turns_count} turns · {t.downforce_profile} DF
                </span>
              </div>
              <div className="text-[11px] text-zinc-500">{t.circuit_name}</div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">
                {t.key_characteristics}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
