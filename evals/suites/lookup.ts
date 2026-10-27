// Web lookup: does the lookup sub-agent search, cite, and come back with the
// right tempo and a sensible groove? Reference tempos are the widely published
// ones; half or double time counts as right, since drummers count both ways.

import type { LLM } from "../../src/llm.ts";
import { lookupSongFacts } from "../../src/lookup.ts";
import { Trace } from "../../src/tracing.ts";
import { loadJsonl, mean, pool } from "../lib.ts";

interface LookupCase {
  id: string;
  title: string;
  artist: string;
  bpm: number;
  grooves: string[];
}

const TOLERANCE = 3;
const tempoMatches = (got: number | null, want: number) =>
  got != null && [want, want / 2, want * 2].some((w) => Math.abs(got - w) <= TOLERANCE);

export async function runLookupSuite(llm: LLM) {
  const cases = loadJsonl<LookupCase>("evals/datasets/lookup.jsonl");
  const results = await pool(cases, 3, async (c) => {
    const trace = new Trace(`eval-${c.id}`, `${c.title} by ${c.artist}`);
    try {
      const facts = await lookupSongFacts(llm, trace, c.title, c.artist);
      const searches = trace.spans.reduce((n, s) => n + Number((s.detail as { server_tool_calls?: number } | undefined)?.server_tool_calls ?? 0), 0);
      return {
        id: c.id,
        song: `${c.title} (${c.artist})`,
        bpm: facts.bpm,
        expected_bpm: c.bpm,
        tempo_ok: tempoMatches(facts.bpm, c.bpm),
        groove: facts.groove,
        groove_ok: c.grooves.includes(facts.groove),
        searched: facts.searched,
        searches,
        sources: facts.sources.length,
        cost_usd: trace.totals().cost_usd,
        seconds: Number((trace.totals().total_ms / 1000).toFixed(1)),
        error: null as string | null,
      };
    } catch (err) {
      return { id: c.id, song: c.title, bpm: null, expected_bpm: c.bpm, tempo_ok: false, groove: null, groove_ok: false, searched: false, searches: 0, sources: 0, cost_usd: trace.totals().cost_usd, seconds: 0, error: String(err) };
    }
  });
  return {
    summary: {
      cases: results.length,
      tempo_accuracy: mean(results.map((r) => (r.tempo_ok ? 1 : 0))),
      groove_accuracy: mean(results.map((r) => (r.groove_ok ? 1 : 0))),
      searched_rate: mean(results.map((r) => (r.searched ? 1 : 0))),
      cited_rate: mean(results.map((r) => (r.sources > 0 ? 1 : 0))),
      avg_cost_usd: Number(mean(results.map((r) => r.cost_usd)).toFixed(4)),
      avg_seconds: Number(mean(results.map((r) => r.seconds)).toFixed(1)),
    },
    cases: results,
  };
}
