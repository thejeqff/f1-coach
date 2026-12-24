import { describe, expect, it } from "vitest";
import { buildCompactDiffHunks, computeLineDiff } from "../src/shared/lineDiff";
import type { KnowledgeDocDetail } from "../src/shared/types";
import { knowledgeRoutes, reconstructDocContent } from "../src/worker/routes/knowledge";
import { createCoachToolExecutor } from "../src/worker/services/coachTools";

interface DocRow {
  id: string;
  title: string;
  category: string;
  source_filename: string;
  content_preview: string;
  chunk_count: number;
  source_type: "user" | "coach";
  full_content: string;
  source_urls_json: string;
  created_at: string;
  updated_at: string;
}

interface ChunkRow {
  id: string;
  doc_id: string;
  doc_title: string;
  chunk_index: number;
  content: string;
}

function createMockKnowledgeD1(
  initialDocs: DocRow[] = [],
  initialChunks: ChunkRow[] = []
) {
  const docs: DocRow[] = [...initialDocs];
  const chunks: ChunkRow[] = [...initialChunks];

  const makeStmt = (sql: string) => {
    let params: unknown[] = [];
    const stmt = {
      bind(...args: unknown[]) {
        params = args;
        return stmt;
      },
      async first<T = Record<string, unknown>>() {
        if (sql.includes("FROM knowledge_docs") && sql.includes("WHERE id = ?")) {
          const found = docs.find((d) => d.id === params[0]) ?? null;
          return found as T | null;
        }
        if (sql.includes("FROM knowledge_docs") && sql.includes("LOWER(title) = LOWER(?)")) {
          const needle = String(params[0] ?? "").toLowerCase();
          const found = docs.find((d) => d.title.toLowerCase() === needle) ?? null;
          return found as T | null;
        }
        return null;
      },
      async all<T = Record<string, unknown>>() {
        if (sql.includes("FROM knowledge_docs")) {
          const ordered = [...docs].sort((a, b) =>
            (b.updated_at || b.created_at).localeCompare(a.updated_at || a.created_at)
          );
          return { results: ordered as unknown as T[] };
        }
        if (sql.includes("FROM knowledge_chunks") && sql.includes("WHERE doc_id = ?")) {
          const docChunks = chunks
            .filter((c) => c.doc_id === params[0])
            .sort((a, b) => a.chunk_index - b.chunk_index);
          return { results: docChunks as unknown as T[] };
        }
        if (sql.includes("FROM knowledge_chunks") && sql.includes("LIKE")) {
          const needles = params
            .filter((p) => typeof p === "string")
            .map((p) => String(p).replace(/%/g, "").toLowerCase());
          const hits = chunks.filter((c) => {
            const hay = `${c.doc_title} ${c.content}`.toLowerCase();
            return needles.some((n) => n && hay.includes(n));
          });
          return { results: hits as unknown as T[] };
        }
        return { results: [] as T[] };
      },
      async run() {
        if (sql.startsWith("INSERT INTO knowledge_docs")) {
          const [
            id,
            title,
            category,
            source_filename,
            content_preview,
            chunk_count,
            source_type,
            full_content,
            source_urls_json,
            created_at,
            updated_at,
          ] = params as [
            string,
            string,
            string,
            string,
            string,
            number,
            "user" | "coach",
            string,
            string,
            string,
            string,
          ];
          docs.push({
            id,
            title,
            category,
            source_filename,
            content_preview,
            chunk_count,
            source_type,
            full_content,
            source_urls_json,
            created_at,
            updated_at,
          });
        } else if (sql.startsWith("UPDATE knowledge_docs")) {
          const [
            title,
            category,
            content_preview,
            chunk_count,
            full_content,
            source_urls_json,
            updated_at,
            id,
          ] = params as [string, string, string, number, string, string, string, string];
          const target = docs.find((d) => d.id === id);
          if (target) {
            target.title = title;
            target.category = category;
            target.content_preview = content_preview;
            target.chunk_count = chunk_count;
            target.full_content = full_content;
            target.source_urls_json = source_urls_json;
            target.updated_at = updated_at;
          }
        } else if (sql.startsWith("INSERT INTO knowledge_chunks")) {
          const [id, doc_id, doc_title, chunk_index, content] = params as [
            string,
            string,
            string,
            number,
            string,
          ];
          chunks.push({ id, doc_id, doc_title, chunk_index, content });
        } else if (sql.startsWith("DELETE FROM knowledge_chunks WHERE doc_id = ?")) {
          for (let i = chunks.length - 1; i >= 0; i--) {
            if (chunks[i].doc_id === params[0]) chunks.splice(i, 1);
          }
        } else if (sql.startsWith("DELETE FROM knowledge_docs WHERE id = ?")) {
          const idx = docs.findIndex((d) => d.id === params[0]);
          if (idx >= 0) docs.splice(idx, 1);
        }
        return { success: true };
      },
    };
    return stmt;
  };

  return {
    docs,
    chunks,
    prepare: makeStmt,
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database & { docs: DocRow[]; chunks: ChunkRow[] };
}

describe("knowledgeRoutes CRUD & legacy reconstruction", () => {
  it("supports POST, GET list, GET detail, PUT re-indexing, and DELETE", async () => {
    const db = createMockKnowledgeD1();
    const env = { DB: db } as unknown as Env;

    const createRes = await knowledgeRoutes.request(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "F1 Driver Dev Manual",
          category: "Driving Technique",
          source_filename: "manual.pdf",
          content: "Trail braking helps rotate the nose.\n\nKeep eyes looking far ahead.",
        }),
      },
      env
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string; chunk_count: number };
    expect(created.chunk_count).toBe(1);
    expect(db.docs[0].source_type).toBe("user");

    const listRes = await knowledgeRoutes.request("/", { method: "GET" }, env);
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { docs: Array<{ id: string; source_type: string }> };
    expect(listed.docs).toHaveLength(1);
    expect(listed.docs[0].source_type).toBe("user");

    const detailRes = await knowledgeRoutes.request(`/${created.id}`, { method: "GET" }, env);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { doc: KnowledgeDocDetail };
    expect(detail.doc.content).toContain("Trail braking helps rotate the nose.");

    const updatedContent = `${"A".repeat(1500)}\n\n${"B".repeat(500)}`;
    const putRes = await knowledgeRoutes.request(
      `/${created.id}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "F1 Driver Dev Manual (Rev 2)",
          category: "Sim Reference / Rules",
          content: updatedContent,
        }),
      },
      env
    );
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as { updated: boolean; chunk_count: number };
    expect(putBody.updated).toBe(true);
    expect(putBody.chunk_count).toBeGreaterThanOrEqual(2);
    expect(db.chunks.every((c) => c.doc_title === "F1 Driver Dev Manual (Rev 2)")).toBe(true);

    const delRes = await knowledgeRoutes.request(`/${created.id}`, { method: "DELETE" }, env);
    expect(delRes.status).toBe(200);
    expect(db.docs).toHaveLength(0);
    expect(db.chunks).toHaveLength(0);

    const missingRes = await knowledgeRoutes.request(`/${created.id}`, { method: "GET" }, env);
    expect(missingRes.status).toBe(404);
  });

  it("reconstructs legacy docs without full_content and strips chunk overlap", async () => {
    const sharedOverlap = "OVERLAP_MARKER_0123456789_ABCDEFGHIJKL";
    const legacyDoc: DocRow = {
      id: "legacy-1",
      title: "Legacy Guide",
      category: "Notebook Import",
      source_filename: "legacy.md",
      content_preview: "Chunk 1...",
      chunk_count: 2,
      source_type: "user",
      full_content: "",
      source_urls_json: "[]",
      created_at: "2026-10-01T00:00:00.000Z",
      updated_at: "2026-10-01T00:00:00.000Z",
    };
    const db = createMockKnowledgeD1(
      [legacyDoc],
      [
        {
          id: "c1",
          doc_id: "legacy-1",
          doc_title: "Legacy Guide",
          chunk_index: 0,
          content: `Start text ${sharedOverlap}`,
        },
        {
          id: "c2",
          doc_id: "legacy-1",
          doc_title: "Legacy Guide",
          chunk_index: 1,
          content: `${sharedOverlap} end text`,
        },
      ]
    );

    const text = await reconstructDocContent(db, legacyDoc as unknown as Record<string, unknown>);
    expect(text).toBe(`Start text ${sharedOverlap} end text`);
  });

  it("supports search_knowledge_library and read_knowledge_doc coach tools", async () => {
    const docRow: DocRow = {
      id: "acc-career",
      title: "ACC Career Event Order",
      category: "Calendar & Career",
      source_filename: "",
      content_preview: "Round 1: Monza...",
      chunk_count: 2,
      source_type: "coach",
      full_content: "",
      source_urls_json: JSON.stringify([{ title: "ACC Wiki", url: "https://example.com/acc" }]),
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-02T00:00:00.000Z",
    };
    const db = createMockKnowledgeD1(
      [docRow],
      [
        {
          id: "ck-0",
          doc_id: "acc-career",
          doc_title: "ACC Career Event Order",
          chunk_index: 0,
          content: "Round 1: Monza\nRound 2: Zolder",
        },
        {
          id: "ck-1",
          doc_id: "acc-career",
          doc_title: "ACC Career Event Order",
          chunk_index: 1,
          content: "Round 3: Brands Hatch\nRound 4: Silverstone",
        },
      ]
    );

    const executor = createCoachToolExecutor({
      env: { DB: db } as unknown as Env,
      apiKey: "test-key",
      model: "gemini-helium",
      fallbackModels: ["gemini-helium"],
      searchApprovedForTurn: false,
      allowedUrls: [],
      searchesExecuted: 0,
      collectedWebSources: [],
    });

    const searchRes = await executor({
      name: "search_knowledge_library",
      args: { query: "ACC career Monza", limit: 4 },
    });
    expect(searchRes.response.hit_count).toBe(2);
    expect(
      (searchRes.response.hits as Array<{ chunk_index: number }>)[0].chunk_index
    ).toBe(0);
    expect(searchRes.sources).toEqual([
      { type: "knowledge", title: "Knowledge Library: ACC Career Event Order" },
    ]);

    const readRes = await executor({
      name: "read_knowledge_doc",
      args: { title: "acc career event order", chunk_start: 1, max_chunks: 1 },
    });
    expect(readRes.response.doc_id).toBe("acc-career");
    expect(readRes.response.source_type).toBe("coach");
    expect(readRes.response.total_chunks).toBe(2);
    expect(readRes.response.has_more_chunks).toBe(false);
    expect(readRes.response.content).toContain("Brands Hatch");
  });
});

describe("computeLineDiff & buildCompactDiffHunks", () => {
  it("computes added, removed, and unchanged lines and collapses long unchanged runs", () => {
    const oldLines = Array.from({ length: 12 }, (_, i) => `Line ${i + 1}`);
    const newLines = [...oldLines];
    newLines[6] = "Line 7 UPDATED";
    newLines.splice(7, 0, "Line 7.5 INSERTED");

    const diff = computeLineDiff(oldLines.join("\n"), newLines.join("\n"));
    expect(diff.some((d) => d.type === "remove" && d.text === "Line 7")).toBe(true);
    expect(diff.some((d) => d.type === "add" && d.text === "Line 7 UPDATED")).toBe(true);
    expect(diff.some((d) => d.type === "add" && d.text === "Line 7.5 INSERTED")).toBe(true);

    const hunks = buildCompactDiffHunks(diff, 2);
    expect(hunks.some((h) => h.kind === "separator" && (h.skippedCount ?? 0) > 0)).toBe(true);
  });

  it("handles very large diffs cleanly via fallback without crashing", () => {
    const bigA = Array.from({ length: 600 }, (_, i) => `Old ${i}`).join("\n");
    const bigB = Array.from({ length: 600 }, (_, i) => `New ${i}`).join("\n");
    const diff = computeLineDiff(bigA, bigB);
    expect(diff.filter((d) => d.type === "remove")).toHaveLength(600);
    expect(diff.filter((d) => d.type === "add")).toHaveLength(600);
  });
});
