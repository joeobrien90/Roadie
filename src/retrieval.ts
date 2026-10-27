// Retrieval over the band's chart chunks.
//
//   bm25   - SQLite FTS5 keyword search. Zero dependencies, great on names and
//            jargon ("Scarlet", "capo", "ride bell"). The default.
//   vector - local sentence embeddings (optional; needs `npm i @huggingface/transformers`).
//            Better on paraphrases ("how do we finish ..." vs "ending cue").
//   hybrid - reciprocal rank fusion of the two.
//
// `npm run eval -- --suite retrieval` measures all three on the same questions,
// which is how we pick the default instead of guessing.

import { homedir } from "node:os";
import { join } from "node:path";
import type { DB } from "./db.ts";
import type { RetrieverName } from "./config.ts";

export interface Hit {
  chunk_id: number;
  song_id: string;
  title: string;
  section: string;
  text: string;
  source_file: string;
  score: number;
}

const STOPWORDS = new Set(
  "a an and are as at be by do does did for from how i in is it its of on or our the this to was we what when where which who why with you your us me my can should".split(" "),
);

export function toFtsQuery(query: string): string | null {
  const tokens = query
    .toLowerCase()
    .replace(/[’']/g, "")
    .split(/[^a-z0-9#]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
  if (!tokens.length) return null;
  return [...new Set(tokens)].map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
}

export function bm25Search(db: DB, query: string, k = 5): Hit[] {
  const fts = toFtsQuery(query);
  if (!fts) return [];
  // Column weights: title matters most, then section name, then body text.
  const rows = db
    .prepare(
      `SELECT c.id AS chunk_id, c.song_id, f.title, c.section, c.text, c.source_file, bm25(chunks_fts, 4.0, 2.0, 1.0) AS rank
       FROM chunks_fts f JOIN chunks c ON c.id = f.chunk_id
       WHERE chunks_fts MATCH ? ORDER BY rank LIMIT ?`,
    )
    .all(fts, k);
  return rows.map((r) => ({
    chunk_id: Number(r.chunk_id),
    song_id: String(r.song_id),
    title: String(r.title),
    section: String(r.section),
    text: String(r.text),
    source_file: String(r.source_file),
    score: -Number(r.rank),
  }));
}

// ---------- optional embeddings ----------

type Embedder = (texts: string[]) => Promise<number[][]>;
let embedderPromise: Promise<Embedder> | undefined;

async function loadEmbedder(): Promise<Embedder> {
  embedderPromise ??= (async () => {
    // Optional dependency: imported by name at runtime so the app runs without it.
    const moduleName = "@huggingface/transformers";
    let mod: {
      env: { cacheDir: string };
      pipeline: (task: string, model: string) => Promise<(t: string[], o: object) => Promise<{ tolist(): number[][] }>>;
    };
    try {
      mod = await import(moduleName);
    } catch {
      throw new Error("Vector retrieval needs the optional package: npm i @huggingface/transformers");
    }
    // Keep the model cache on a short path: the default lives under node_modules,
    // which can exceed Windows' 260-character path limit in deep folders.
    mod.env.cacheDir = process.env.ROADIE_MODEL_CACHE ?? join(homedir(), ".cache", "roadie-models");
    const extractor = await mod.pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2");
    return async (texts: string[]) => (await extractor(texts, { pooling: "mean", normalize: true })).tolist();
  })();
  return embedderPromise;
}

const chunkEmbeddingText = (title: string, section: string, text: string) => `${title} - ${section}: ${text}`;

/** Embeds any chunks that don't have a vector yet. Cached in the chunks table. */
export async function ensureEmbeddings(db: DB): Promise<void> {
  const missing = db
    .prepare("SELECT c.id, s.title, c.section, c.text FROM chunks c JOIN songs s ON s.id = c.song_id WHERE c.embedding IS NULL")
    .all();
  if (!missing.length) return;
  const embed = await loadEmbedder();
  for (let i = 0; i < missing.length; i += 32) {
    const batch = missing.slice(i, i + 32);
    const vectors = await embed(batch.map((r) => chunkEmbeddingText(String(r.title), String(r.section), String(r.text))));
    batch.forEach((r, j) => db.prepare("UPDATE chunks SET embedding = ? WHERE id = ?").run(JSON.stringify(vectors[j]), Number(r.id)));
  }
}

export async function vectorSearch(db: DB, query: string, k = 5): Promise<Hit[]> {
  await ensureEmbeddings(db);
  const [q] = await (await loadEmbedder())([query]);
  // Brute-force cosine similarity: a band library is a few hundred chunks, so a
  // vector database would be overkill. Swap in sqlite-vec or pgvector at scale.
  const rows = db
    .prepare("SELECT c.id, c.song_id, s.title, c.section, c.text, c.source_file, c.embedding FROM chunks c JOIN songs s ON s.id = c.song_id")
    .all();
  return rows
    .map((r) => {
      const v: number[] = JSON.parse(String(r.embedding));
      let dot = 0;
      for (let i = 0; i < v.length; i++) dot += v[i] * q[i];
      return {
        chunk_id: Number(r.id),
        song_id: String(r.song_id),
        title: String(r.title),
        section: String(r.section),
        text: String(r.text),
        source_file: String(r.source_file),
        score: dot,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

/** Reciprocal rank fusion: robust, no score calibration needed. */
export function fuse(lists: Hit[][], k: number, c = 60): Hit[] {
  const scores = new Map<number, { hit: Hit; score: number }>();
  for (const list of lists) {
    list.forEach((hit, rank) => {
      const entry = scores.get(hit.chunk_id) ?? { hit, score: 0 };
      entry.score += 1 / (c + rank + 1);
      scores.set(hit.chunk_id, entry);
    });
  }
  return [...scores.values()].sort((a, b) => b.score - a.score).slice(0, k).map(({ hit, score }) => ({ ...hit, score }));
}

export async function search(db: DB, query: string, k = 5, retriever: RetrieverName = "bm25"): Promise<Hit[]> {
  if (retriever === "bm25") return bm25Search(db, query, k);
  if (retriever === "vector") return vectorSearch(db, query, k);
  const [a, b] = await Promise.all([bm25Search(db, query, k * 2), vectorSearch(db, query, k * 2)]);
  return fuse([a, b], k);
}
