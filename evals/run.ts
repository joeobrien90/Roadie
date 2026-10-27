// Eval runner.
//
//   npm run eval -- --suite retrieval                 (free, no API key)
//   npm run eval -- --suite qa --label v2-prompt
//   npm run eval -- --suite setlist --judge
//   npm run eval -- --suite lookup                    (web searches, about 1 cent each)
//   npm run eval                                      (all suites)
//
// Each run writes evals/results/<time>-<suite>-<label>.json, which the Evals tab
// shows and `npm run eval:compare` diffs against the previous run.

import { mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { config, hasCredentials, type RetrieverName } from "../src/config.ts";
import { AnthropicLLM } from "../src/llm.ts";
import { PROMPT_VERSION } from "../src/agent/prompts.ts";
import { PLANNER_PROMPT_VERSION } from "../src/setlist/planner.ts";
import { seededMemoryDb } from "../src/seed.ts";
import { runRetrievalSuite } from "./suites/retrieval.ts";
import { runQaSuite } from "./suites/qa.ts";
import { runSetlistSuite } from "./suites/setlist.ts";
import { runGuardrailSuite } from "./suites/guardrails.ts";
import { runLookupSuite } from "./suites/lookup.ts";

const { values } = parseArgs({
  options: {
    suite: { type: "string", default: "all" },
    label: { type: "string", default: "baseline" },
    retriever: { type: "string" },
    judge: { type: "boolean", default: false },
  },
});

const suites = values.suite === "all" ? ["retrieval", "guardrails", "qa", "setlist", "lookup"] : values.suite!.split(",");
const llm = hasCredentials() ? new AnthropicLLM() : null;
mkdirSync("evals/results", { recursive: true });

function save(suite: string, label: string, data: { summary: Record<string, unknown> } & Record<string, unknown>) {
  const started_at = new Date().toISOString();
  const file = `evals/results/${started_at.replace(/[:.]/g, "-")}-${suite}-${label}.json`;
  writeFileSync(
    file,
    JSON.stringify({ suite, label, started_at, prompt_version: suite === "setlist" ? PLANNER_PROMPT_VERSION : PROMPT_VERSION, models: config.models, ...data }, null, 2),
  );
  console.log(`\n== ${suite} (${label}) ==`);
  console.table(data.summary);
  console.log(`saved ${file}`);
}

for (const suite of suites) {
  if (suite === "retrieval") {
    const retrievers = (values.retriever ? [values.retriever] : ["bm25", "vector", "hybrid"]) as RetrieverName[];
    const db = seededMemoryDb();
    for (const r of retrievers) {
      try {
        const report = await runRetrievalSuite(db, r);
        const { misses, by_tag, ...summary } = report;
        save("retrieval", `${values.label}-${r}`, {
          summary: { ...summary, paraphrase_hit_at_3: by_tag.paraphrase?.hit_at_3 ?? null },
          by_tag,
          misses,
        });
      } catch (err) {
        console.log(`\n== retrieval (${r}) skipped: ${err instanceof Error ? err.message : err}`);
      }
    }
    continue;
  }
  if (suite === "guardrails") {
    save("guardrails", values.label!, await runGuardrailSuite(llm));
    continue;
  }
  if (!llm) {
    console.log(`\n== ${suite} skipped: needs ANTHROPIC_API_KEY in .env`);
    continue;
  }
  if (suite === "qa") save("qa", values.label!, await runQaSuite(llm));
  else if (suite === "lookup") save("lookup", values.label!, await runLookupSuite(llm));
  else if (suite === "setlist") save("setlist", values.label!, await runSetlistSuite(llm, { judge: values.judge! }));
  else console.log(`Unknown suite ${suite}`);
}
