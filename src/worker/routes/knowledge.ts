import { Hono } from "hono";
import type { KnowledgeDoc } from "../../shared/types";

export const knowledgeRoutes = new Hono<{ Bindings: Env }>();

function chunkText(text: string, maxChars = 1400, overlap = 180): string[] {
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

knowledgeRoutes.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM knowledge_docs ORDER BY created_at DESC"
  ).all<KnowledgeDoc>();
  return c.json({ docs: results });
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

  const docId = crypto.randomUUID();
  const chunks = chunkText(body.content);
  const preview = body.content.trim().slice(0, 240);

  await c.env.DB.prepare(
    `INSERT INTO knowledge_docs (id, title, category, source_filename, content_preview, chunk_count)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(
      docId,
      body.title.trim(),
      body.category?.trim() || "Notebook Import",
      body.source_filename?.trim() || "",
      preview,
      chunks.length
    )
    .run();

  if (chunks.length > 0) {
    const stmts = chunks.map((text, idx) =>
      c.env.DB.prepare(
        `INSERT INTO knowledge_chunks (id, doc_id, doc_title, chunk_index, content)
         VALUES (?, ?, ?, ?, ?)`
      ).bind(crypto.randomUUID(), docId, body.title.trim(), idx, text)
    );
    const BATCH_SIZE = 80;
    for (let i = 0; i < stmts.length; i += BATCH_SIZE) {
      await c.env.DB.batch(stmts.slice(i, i + BATCH_SIZE));
    }
  }

  return c.json({ id: docId, chunk_count: chunks.length }, 201);
});

knowledgeRoutes.delete("/:id", async (c) => {
  const id = c.req.param("id");
  await c.env.DB.prepare("DELETE FROM knowledge_chunks WHERE doc_id = ?").bind(id).run();
  await c.env.DB.prepare("DELETE FROM knowledge_docs WHERE id = ?").bind(id).run();
  return c.json({ deleted: true });
});

/** Keyword-scored retrieval across uploaded Knowledge Library chunks */
export async function searchKnowledgeChunks(
  db: D1Database,
  query: string,
  limit = 4
): Promise<Array<{ doc_title: string; content: string }>> {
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
    .prepare(`SELECT doc_title, content FROM knowledge_chunks WHERE ${whereClauses} LIMIT 400`)
    .bind(...bindParams)
    .all<{ doc_title: string; content: string }>();

  const scored = results
    .map((row) => {
      const hay = `${row.doc_title} ${row.content}`.toLowerCase();
      let score = 0;
      for (const kw of keywords) {
        if (hay.includes(kw)) score += kw.length >= 5 ? 2 : 1;
      }
      return { row, score };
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
