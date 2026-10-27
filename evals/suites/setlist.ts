// Setlist planner eval. Two kinds of grading:
//   - Programmatic: does the final setlist pass every hard rule? How many
//     planner attempts did it take? (Measures the propose -> verify -> repair loop.)
//   - LLM judge (--judge): a rubric score for musical flow, which code can't
//     measure. Spot-check the judge against your own taste before trusting it.

import { seededMemoryDb } from "../../src/seed.ts";
import { planSetlist } from "../../src/setlist/planner.ts";
import type { SetlistRequest } from "../../src/setlist/validator.ts";
import { allSongs } from "../../src/db.ts";
import type { LLM } from "../../src/llm.ts";
import { textOf } from "../../src/llm.ts";
import { Trace } from "../../src/tracing.ts";
import { config } from "../../src/config.ts";
import { loadJsonl, mean, pool } from "../lib.ts";

interface SetlistCase {
  id: string;
  request: SetlistRequest;
  expect_infeasible?: boolean;
}

const JUDGE_RUBRIC = `You are a veteran jam-band setlist writer judging a draft setlist for a bar gig.
The band is Little City Pigeons; each song lists who sings it in THIS band (not the original artist), its key, energy (1-5) and length.
Hard rules (set lengths, no repeats at the venue, requested songs, readiness) were already verified by code. Do not score or comment on them; judge only musical craft.
Score 1-5 on each:
- arc: does each set open strong, breathe in the middle, and close on a peak?
- flow: do neighbouring songs connect (keys, tempo, feel), and are segues musically sensible?
- variety: rotation of singers, grooves and song lengths.
- fit: does it suit the venue and any notes in the request?
Return JSON with integer fields arc, flow, variety, fit and a one-sentence comment.`;

async function judge(llm: LLM, trace: Trace, request: SetlistRequest, setlistText: string) {
  const response = await trace.llm(llm, "judge: setlist flow", {
    model: config.models.judge,
    max_tokens: 4000,
    output_config: {
      effort: "medium",
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: {
            arc: { type: "integer" },
            flow: { type: "integer" },
            variety: { type: "integer" },
            fit: { type: "integer" },
            comment: { type: "string" },
          },
          required: ["arc", "flow", "variety", "fit", "comment"],
          additionalProperties: false,
        },
      },
    },
    system: JUDGE_RUBRIC,
    messages: [{ role: "user", content: `Request: ${JSON.stringify(request)}\n\nSetlist:\n${setlistText}` }],
  });
  return JSON.parse(textOf(response)) as { arc: number; flow: number; variety: number; fit: number; comment: string };
}

export async function runSetlistSuite(llm: LLM, opts: { judge: boolean }) {
  const cases = loadJsonl<SetlistCase>("evals/datasets/setlists.jsonl");
  const results = await pool(cases, 2, async (c) => {
    const db = seededMemoryDb();
    const trace = new Trace(`eval-${c.id}`, JSON.stringify(c.request));
    const result = await planSetlist(db, llm, trace, c.request);
    const valid = Boolean(result.report?.valid);
    const titles = new Map(
      allSongs(db).map((s) => [s.id, `${s.title} [${s.key}, sung by ${s.lead_vocal}, energy ${s.energy}, ${s.duration_min} min${s.jam_vehicle ? ", jam vehicle" : ""}]`]),
    );
    const text = result.draft?.sets.map((s, i) => `Set ${i + 1}: ${s.songs.map((x) => titles.get(x.song_id) + (x.segue_into_next ? " >" : "")).join(", ")}`).join("\n") ?? "";
    // Planning cost only: the judge is an eval-time cost and runs on a fixed model.
    const planCost = trace.totals().cost_usd;
    const scores = opts.judge && valid ? await judge(llm, trace, c.request, text) : null;
    return {
      id: c.id,
      pass: c.expect_infeasible ? !valid : valid,
      valid,
      expect_infeasible: Boolean(c.expect_infeasible),
      first_try_valid: result.history[0]?.valid ?? false,
      attempts: result.attempts,
      soft_issues: result.report?.violations.filter((v) => v.severity === "soft").length ?? 0,
      hard_issues: result.report?.violations.filter((v) => v.severity === "hard").map((v) => v.message) ?? [],
      set_minutes: result.report?.set_minutes,
      setlist: text,
      judge: scores,
      cost_usd: planCost,
      seconds: Number((trace.totals().total_ms / 1000).toFixed(1)),
    };
  });
  const feasible = results.filter((r) => !r.expect_infeasible);
  const judged = results.filter((r) => r.judge);
  return {
    summary: {
      cases: results.length,
      pass_rate: mean(results.map((r) => (r.pass ? 1 : 0))),
      valid_rate_feasible: mean(feasible.map((r) => (r.valid ? 1 : 0))),
      first_try_valid_rate: mean(feasible.map((r) => (r.first_try_valid ? 1 : 0))),
      avg_attempts: Number(mean(feasible.map((r) => r.attempts)).toFixed(2)),
      avg_soft_issues: Number(mean(feasible.map((r) => r.soft_issues)).toFixed(2)),
      ...(judged.length ? { judge_avg_1to5: Number(mean(judged.map((r) => mean([r.judge!.arc, r.judge!.flow, r.judge!.variety, r.judge!.fit]))).toFixed(2)) } : {}),
      avg_cost_usd: Number(mean(results.map((r) => r.cost_usd)).toFixed(4)),
    },
    cases: results,
  };
}
