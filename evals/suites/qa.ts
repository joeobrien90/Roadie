// End-to-end library Q&A: ask the agent a question about the band and grade
// the answer with deterministic checks (regexes on known facts) plus a
// grounding check (did it look the fact up with a tool instead of guessing?).

import { seededMemoryDb } from "../../src/seed.ts";
import { newSession, runAgent } from "../../src/agent/orchestrator.ts";
import type { LLM } from "../../src/llm.ts";
import { getTrace } from "../../src/tracing.ts";
import { loadJsonl, matches, mean, percentile, pool } from "../lib.ts";

interface QaCase {
  id: string;
  question: string;
  expect_all: string[];
  must_not?: string[];
  grounding_tools: string[];
  tags?: string[];
}

export async function runQaSuite(llm: LLM) {
  const cases = loadJsonl<QaCase>("evals/datasets/library_qa.jsonl");
  const results = await pool(cases, 3, async (c) => {
    const db = seededMemoryDb();
    const res = await runAgent({ db, llm, session: newSession(`eval-${c.id}`) }, c.question);
    const totals = (getTrace(db, res.trace_id)?.body as { totals: { cost_usd: number; total_ms: number } }).totals;
    const missing = c.expect_all.filter((p) => !matches(res.reply, p));
    const forbidden = (c.must_not ?? []).filter((p) => matches(res.reply, p));
    const grounded = res.tools_called.some((t) => c.grounding_tools.includes(t));
    return {
      id: c.id,
      question: c.question,
      pass: missing.length === 0 && forbidden.length === 0,
      grounded,
      missing,
      forbidden,
      tools: res.tools_called,
      reply: res.reply.slice(0, 600),
      cost_usd: totals.cost_usd,
      ms: totals.total_ms,
    };
  });
  return {
    summary: {
      cases: results.length,
      accuracy: mean(results.map((r) => (r.pass ? 1 : 0))),
      grounded_rate: mean(results.map((r) => (r.grounded ? 1 : 0))),
      avg_cost_usd: Number(mean(results.map((r) => r.cost_usd)).toFixed(4)),
      p50_seconds: Number((percentile(results.map((r) => r.ms), 50) / 1000).toFixed(1)),
      p95_seconds: Number((percentile(results.map((r) => r.ms), 95) / 1000).toFixed(1)),
    },
    cases: results,
  };
}
