import { Hono } from "hono";
import type {
  KnowledgeDoc,
  KnowledgeDocDetail,
  KnowledgeSourceUrl,
} from "../../shared/types";

export const knowledgeRoutes = new Hono<{ Bindings: Env }>();

export function chunkText(text: string, maxChars = 1400, overlap = 180): string[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const paragraphs = normalized.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = "";

  for (const para of paragraphs) {
    if ((current + "\n\n" + para).length <= maxChars) {
      current = current ? `${current}\n\n${para}` : para;
    } else {
      if (current) chunks.push(current);
      if (para.length <= maxChars) {
        current = para;
      } else {
        for (let i = 0; i < para.length; i += maxChars - overlap) {
          chunks.push(para.slice(i, i + maxChars));
        }
        current = "";
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function parseSourceUrls(raw: unknown): KnowledgeSourceUrl[] {
  if (!raw) return [];
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const out: KnowledgeSourceUrl[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const obj = item as { title?: unknown; url?: unknown };
    const url = typeof obj.url === "string" ? obj.url.trim() : "";
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const title = typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : url;
    out.push({ title, url });
  }
  return out;
}

function mapKnowledgeDocRow(row: Record<string, unknown>): KnowledgeDoc {
  const createdAt = String(row.created_at ?? "");
  const updatedAt = String(row.updated_at || createdAt);
  const sourceUrls = parseSourceUrls(row.source_urls_json);
  return {
    id: String(row.id ?? ""),
    title: String(row.title ?? ""),
    category: String(row.category ?? "Notebook Import"),
    source_filename: String(row.source_filename ?? ""),
    content_preview: String(row.content_preview ?? ""),
    chunk_count: Number(row.chunk_count ?? 0),
    created_at: createdAt,
    source_type: row.source_type === "coach" ? "coach" : "user",
    source_urls: sourceUrls,
    updated_at: updatedAt,
  };
}

function stitchChunks(chunks: string[], maxOverlap = 180): string {
  if (chunks.length === 0) return "";
  let acc = chunks[0];
  for (let i = 1; i < chunks.length; i++) {
    const next = chunks[i];
    const limit = Math.min(maxOverlap, acc.length, next.length);
    let overlapLen = 0;
    for (let k = limit; k >= 20; k--) {
      if (acc.endsWith(next.slice(0, k))) {
        overlapLen = k;
        break;
      }
    }
    if (overlapLen > 0) {
      acc += next.slice(overlapLen);
    } else {
      acc += `\n\n${next}`;
    }
  }
  return acc;
}

export async function reconstructDocContent(
  db: D1Database,
  docRow: Record<string, unknown>
): Promise<string> {
  const full = typeof docRow.full_content === "string" ? docRow.full_content : "";
  if (full.trim().length > 0) return full;

  const docId = String(docRow.id ?? "");
  if (!docId) return "";
  const { results } = await db
    .prepare("SELECT content FROM knowledge_chunks WHERE doc_id = ? ORDER BY chunk_index ASC")
    .bind(docId)
    .all<{ content: string }>();
  return stitchChunks(results.map((r) => String(r.content ?? "")));
}

export async function listKnowledgeDocs(db: D1Database): Promise<KnowledgeDoc[]> {
  const { results } = await db
    .prepare(
      `SELECT id, title, category, source_filename, content_preview, chunk_count,
              created_at, source_type, source_urls_json, updated_at
       FROM knowledge_docs
       ORDER BY COALESCE(NULLIF(updated_at, ''), created_at) DESC`
    )
    .all<Record<string, unknown>>();
  return (results ?? []).map(mapKnowledgeDocRow);
}

export async function getKnowledgeDocDetail(
  db: D1Database,
  id: string
): Promise<KnowledgeDocDetail | null> {
  const row = await db
    .prepare("SELECT * FROM knowledge_docs WHERE id = ?")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!row) return null;
  const content = await reconstructDocContent(db, row);
  return {
    ...mapKnowledgeDocRow(row),
    content,
  };
}

export async function findKnowledgeDocByTitle(
  db: D1Database,
  title: string
): Promise<KnowledgeDoc | null> {
  const row = await db
    .prepare(
      `SELECT id, title, category, source_filename, content_preview, chunk_count,
              created_at, source_type, source_urls_json, updated_at
       FROM knowledge_docs
       WHERE LOWER(title) = LOWER(?)
       LIMIT 1`
    )
    .bind(title.trim())
    .first<Record<string, unknown>>();
  return row ? mapKnowledgeDocRow(row) : null;
}

async function insertChunksInBatches(
  db: D1Database,
  docId: string,
  docTitle: string,
  chunks: string[]
): Promise<void> {
  if (chunks.length === 0) return;
  const stmts = chunks.map((text, idx) =>
    db
      .prepare(
        `INSERT INTO knowledge_chunks (id, doc_id, doc_title, chunk_index, content)
         VALUES (?, ?, ?, ?, ?)`
      )
      .bind(crypto.randomUUID(), docId, docTitle, idx, text)
  );
  const BATCH_SIZE = 80;
  for (let i = 0; i < stmts.length; i += BATCH_SIZE) {
    await db.batch(stmts.slice(i, i + BATCH_SIZE));
  }
}

export async function createKnowledgeDoc(
  db: D1Database,
  input: {
    title: string;
    category?: string;
    source_filename?: string;
    content: string;
    source_type?: "user" | "coach";
    source_urls?: KnowledgeSourceUrl[];
  }
): Promise<{ id: string; chunk_count: number; doc: KnowledgeDoc }> {
  const docId = crypto.randomUUID();
  const title = input.title.trim();
  const category = input.category?.trim() || "Notebook Import";
  const sourceFilename = input.source_filename?.trim() || "";
  const fullContent = input.content.replace(/\r\n/g, "\n").trim();
  const chunks = chunkText(fullContent);
  const preview = fullContent.slice(0, 240);
  const sourceType: "user" | "coach" = input.source_type === "coach" ? "coach" : "user";
  const sourceUrls = parseSourceUrls(input.source_urls ?? []);
  const nowIso = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO knowledge_docs (
         id, title, category, source_filename, content_preview, chunk_count,
         source_type, full_content, source_urls_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      docId,
      title,
      category,
      sourceFilename,
      preview,
      chunks.length,
      sourceType,
      fullContent,
      JSON.stringify(sourceUrls),
      nowIso,
      nowIso
    )
    .run();

  await insertChunksInBatches(db, docId, title, chunks);

  const doc: KnowledgeDoc = {
    id: docId,
    title,
    category,
    source_filename: sourceFilename,
    content_preview: preview,
    chunk_count: chunks.length,
    created_at: nowIso,
    source_type: sourceType,
    source_urls: sourceUrls,
    updated_at: nowIso,
  };
  return { id: docId, chunk_count: chunks.length, doc };
}

export async function updateKnowledgeDoc(
  db: D1Database,
  id: string,
  patch: {
    title: string;
    category: string;
    content: string;
    source_urls?: KnowledgeSourceUrl[];
  }
): Promise<{ id: string; chunk_count: number; doc: KnowledgeDoc } | null> {
  const existing = await db
    .prepare("SELECT * FROM knowledge_docs WHERE id = ?")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) return null;

  const title = patch.title.trim();
  const category = patch.category.trim() || String(existing.category || "Notebook Import");
  const fullContent = patch.content.replace(/\r\n/g, "\n").trim();
  const chunks = chunkText(fullContent);
  const preview = fullContent.slice(0, 240);
  const sourceUrls =
    patch.source_urls !== undefined
      ? parseSourceUrls(patch.source_urls)
      : parseSourceUrls(existing.source_urls_json);
  const nowIso = new Date().toISOString();

  await db
    .prepare(
      `UPDATE knowledge_docs
       SET title = ?, category = ?, content_preview = ?, chunk_count = ?,
           full_content = ?, source_urls_json = ?, updated_at = ?
       WHERE id = ?`
    )
    .bind(
      title,
      category,
      preview,
      chunks.length,
      fullContent,
      JSON.stringify(sourceUrls),
      nowIso,
      id
    )
    .run();

  await db.prepare("DELETE FROM knowledge_chunks WHERE doc_id = ?").bind(id).run();
  await insertChunksInBatches(db, id, title, chunks);

  const doc: KnowledgeDoc = {
    id,
    title,
    category,
    source_filename: String(existing.source_filename ?? ""),
    content_preview: preview,
    chunk_count: chunks.length,
    created_at: String(existing.created_at ?? nowIso),
    source_type: existing.source_type === "coach" ? "coach" : "user",
    source_urls: sourceUrls,
    updated_at: nowIso,
  };
  return { id, chunk_count: chunks.length, doc };
}

knowledgeRoutes.get("/", async (c) => {
  const docs = await listKnowledgeDocs(c.env.DB);
  return c.json({ docs });
});

knowledgeRoutes.get("/:id", async (c) => {
  const id = c.req.param("id");
  const doc = await getKnowledgeDocDetail(c.env.DB, id);
  if (!doc) {
    return c.json({ error: "Document not found" }, 404);
  }
  return c.json({ doc });
});

knowledgeRoutes.post("/", async (c) => {
  const body = (await c.req.json()) as {
    title: string;
    category?: string;
    source_filename?: string;
    content: string;
  };

  if (!body.title?.trim() || !body.content?.trim()) {
    return c.json({ error: "Title and content are required" }, 400);
  }

  const result = await createKnowledgeDoc(c.env.DB, {
    title: body.title,
    category: body.category,
    source_filename: body.source_filename,
    content: body.content,
    source_type: "user",
  });

  return c.json(result, 201);
});

knowledgeRoutes.put("/:id", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json()) as {
    title?: string;
    category?: string;
    content?: string;
    source_urls?: KnowledgeSourceUrl[];
  };

  if (!body.title?.trim() || !body.content?.trim()) {
    return c.json({ error: "Title and content are required" }, 400);
  }

  const result = await updateKnowledgeDoc(c.env.DB, id, {
    title: body.title,
    category: body.category?.trim() || "Notebook Import",
    content: body.content,
    source_urls: body.source_urls,
  });

  if (!result) {
    return c.json({ error: "Document not found" }, 404);
  }

  return c.json({ updated: true, chunk_count: result.chunk_count, doc: result.doc });
});

knowledgeRoutes.delete("/:id", async (c) => {
  const id = c.req.param("id");
  await c.env.DB.prepare("DELETE FROM knowledge_chunks WHERE doc_id = ?").bind(id).run();
  await c.env.DB.prepare("DELETE FROM knowledge_docs WHERE id = ?").bind(id).run();
  return c.json({ deleted: true });
});

export interface KnowledgeSearchHit {
  doc_id: string;
  doc_title: string;
  chunk_index: number;
  content: string;
}

/** Keyword-scored retrieval across uploaded and Coach-added Knowledge Library chunks */
export async function searchKnowledgeChunks(
  db: D1Database,
  query: string,
  limit = 4
): Promise<KnowledgeSearchHit[]> {
  const keywords = query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
    .slice(0, 8);

  if (keywords.length === 0) return [];

  const whereClauses = keywords
    .map(() => "(LOWER(doc_title) LIKE ? OR LOWER(content) LIKE ?)")
    .join(" OR ");
  const bindParams = keywords.flatMap((kw) => [`%${kw}%`, `%${kw}%`]);

  const { results } = await db
    .prepare(
      `SELECT doc_id, doc_title, chunk_index, content
       FROM knowledge_chunks
       WHERE ${whereClauses}
       LIMIT 400`
    )
    .bind(...bindParams)
    .all<KnowledgeSearchHit>();

  const scored = (results ?? [])
    .map((row) => {
      const hay = `${row.doc_title} ${row.content}`.toLowerCase();
      let score = 0;
      for (const kw of keywords) {
        if (hay.includes(kw)) score += kw.length >= 5 ? 2 : 1;
      }
      return {
        row: {
          doc_id: String(row.doc_id ?? ""),
          doc_title: String(row.doc_title ?? ""),
          chunk_index: Number(row.chunk_index ?? 0),
          content: String(row.content ?? ""),
        },
        score,
      };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return scored.map((s) => s.row);
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "have", "what", "when",
  "where", "your", "about", "into", "more", "some", "can", "how", "why", "are",
  "was", "were", "been", "just", "like", "than", "then", "also", "very",
]);
