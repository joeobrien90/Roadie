// Compare the two most recent runs of each suite (or two named files), or put
// the latest run of several labels side by side (e.g. one label per model mix).
//   npm run eval:compare
//   npm run eval:compare -- evals/results/a.json evals/results/b.json
//   npm run eval:compare -- --labels opus55,sonnet55,haiku55

import { readdirSync, readFileSync } from "node:fs";

interface Run {
  suite: string;
  label: string;
  started_at: string;
  prompt_version?: string;
  summary: Record<string, unknown>;
}

const load = (f: string): Run => JSON.parse(readFileSync(f, "utf8"));

function diff(a: Run, b: Run) {
  console.log(`\n${b.suite}: ${a.label} (${a.prompt_version}) -> ${b.label} (${b.prompt_version})`);
  const rows = [...new Set([...Object.keys(a.summary), ...Object.keys(b.summary)])].map((k) => {
    const x = a.summary[k], y = b.summary[k];
    const delta = typeof x === "number" && typeof y === "number" ? Number((y - x).toFixed(4)) : "";
    return { metric: k, before: x, after: y, delta };
  });
  console.table(rows);
}

function sideBySide(labels: string[]) {
  const files = readdirSync("evals/results").filter((f) => f.endsWith(".json")).sort();
  const latest = new Map<string, Run>(); // "suite|label" -> newest run
  for (const f of files) {
    const run = load(`evals/results/${f}`);
    if (labels.includes(run.label)) latest.set(`${run.suite}|${run.label}`, run);
  }
  for (const suite of [...new Set([...latest.keys()].map((k) => k.split("|")[0]))]) {
    const runs = labels.map((l) => latest.get(`${suite}|${l}`));
    const metrics = [...new Set(runs.flatMap((r) => (r ? Object.keys(r.summary) : [])))];
    console.log(`
${suite}`);
    console.table(metrics.map((m) => ({ metric: m, ...Object.fromEntries(labels.map((l, i) => [l, runs[i]?.summary[m] ?? "-"])) })));
  }
}

const args = process.argv.slice(2);
if (args[0] === "--labels") {
  sideBySide(args[1].split(","));
} else if (args.length === 2) {
  diff(load(args[0]), load(args[1]));
} else {
  const files = readdirSync("evals/results").filter((f) => f.endsWith(".json")).sort();
  const bySuite = new Map<string, string[]>();
  for (const f of files) {
    const run = load(`evals/results/${f}`);
    // Retrieval runs are per retriever; compare like with like.
    const key = run.suite === "retrieval" ? `retrieval:${run.label.split("-").at(-1)}` : run.suite;
    bySuite.set(key, [...(bySuite.get(key) ?? []), `evals/results/${f}`]);
  }
  for (const [suite, list] of bySuite) {
    if (list.length < 2) console.log(`\n${suite}: only one run so far`);
    else diff(load(list.at(-2)!), load(list.at(-1)!));
  }
}
