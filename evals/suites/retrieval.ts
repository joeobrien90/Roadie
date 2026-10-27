// Retrieval eval: does the right chart come back for a question?
// No LLM involved, so it is free to run on every change.
// Metrics: hit@1, hit@3, MRR at song level, plus section accuracy at rank 1.

import type { DB } from "../../src/db.ts";
import { search } from "../../src/retrieval.ts";
import type { RetrieverName } from "../../src/config.ts";
import { loadJsonl } from "../lib.ts";

interface RetrievalCase {
  id: string;
  query: string;
  song_id: string;
  section: string;
  tags?: string[];
}

export interface RetrievalReport {
  retriever: RetrieverName;
  n: number;
  hit_at_1: number;
  hit_at_3: number;
  mrr: number;
  section_at_1: number;
  by_tag: Record<string, { n: number; hit_at_1: number; hit_at_3: number }>;
  misses: { id: string; query: string; expected: string; got: string[] }[];
}

export async function runRetrievalSuite(db: DB, retriever: RetrieverName): Promise<RetrievalReport> {
  const cases = loadJsonl<RetrievalCase>("evals/datasets/retrieval.jsonl");
  let h1 = 0, h3 = 0, rr = 0, sec1 = 0;
  const tagStats: Record<string, { n: number; h1: number; h3: number }> = {};
  const misses: RetrievalReport["misses"] = [];
  for (const c of cases) {
    const hits = await search(db, c.query, 5, retriever);
    const ids = hits.map((h) => h.song_id);
    const rank = ids.indexOf(c.song_id);
    if (rank === 0) h1++;
    if (rank >= 0 && rank < 3) h3++;
    if (rank >= 0) rr += 1 / (rank + 1);
    if (hits[0]?.song_id === c.song_id && hits[0]?.section === c.section) sec1++;
    if (rank !== 0) misses.push({ id: c.id, query: c.query, expected: c.song_id, got: ids.slice(0, 3) });
    for (const tag of ["all", ...(c.tags ?? ["keyword"])]) {
      const t = (tagStats[tag] ??= { n: 0, h1: 0, h3: 0 });
      t.n++;
      if (rank === 0) t.h1++;
      if (rank >= 0 && rank < 3) t.h3++;
    }
  }
  const n = cases.length;
  const by_tag = Object.fromEntries(
    Object.entries(tagStats).map(([tag, s]) => [tag, { n: s.n, hit_at_1: s.h1 / s.n, hit_at_3: s.h3 / s.n }]),
  );
  return { retriever, n, hit_at_1: h1 / n, hit_at_3: h3 / n, mrr: rr / n, section_at_1: sec1 / n, by_tag, misses };
}
