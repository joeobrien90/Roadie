import { test } from "node:test";
import assert from "node:assert/strict";
import { seededMemoryDb } from "../src/seed.ts";
import { keyRelation } from "../src/music.ts";
import { validateSetlist, type SetlistDraft, type SetlistRequest } from "../src/setlist/validator.ts";
import { buildValidationContext, planSetlist } from "../src/setlist/planner.ts";
import { ScriptedLLM, text } from "../src/llm.ts";
import { Trace } from "../src/tracing.ts";
import { allSongs } from "../src/db.ts";

const draft = (...sets: string[][]): SetlistDraft => ({
  sets: sets.map((ids) => ({ songs: ids.map((id) => ({ song_id: id.replace(">", ""), segue_into_next: id.endsWith(">") })) })),
  rationale: "",
});

test("key relations", () => {
  assert.equal(keyRelation("C", "C").relation, "same");
  assert.equal(keyRelation("C", "Am").relation, "relative");
  assert.equal(keyRelation("C", "G").relation, "neighbor");
  assert.equal(keyRelation("E", "Em").relation, "parallel");
  assert.equal(keyRelation("C", "F#").relation, "jump");
  assert.equal(keyRelation("B", "Bb").relation, "jump");
});

test("validator passes a good one-set list", () => {
  const db = seededMemoryDb();
  const req: SetlistRequest = { sets: 1, minutes_per_set: 45, end_set1_with_jam_vehicle: true };
  // 6 + 7 + 6 + 5 + 10 + 12 = 46 minutes
  const report = validateSetlist(draft(["bertha", "tennessee-jed", "use-me", "sample-in-a-jar", "scarlet-begonias>", "fire-on-the-mountain"]), req, buildValidationContext(db, req));
  assert.equal(report.valid, true, JSON.stringify(report.violations));
  assert.deepEqual(report.set_minutes, [46]);
});

test("validator catches hard rule breaks", () => {
  const db = seededMemoryDb();
  const req: SetlistRequest = {
    venue: "Riverside Brewing Co.",
    sets: 1,
    minutes_per_set: 30,
    must_include: ["deal"],
    exclude: ["bertha"],
    avoid_repeats_from_last_n_shows_at_venue: 1,
    end_set1_with_jam_vehicle: true,
  };
  const report = validateSetlist(draft(["bertha", "althea", "casey-jones", "casey-jones", "not-a-song"]), req, buildValidationContext(db, req));
  const rules = new Set(report.violations.filter((v) => v.severity === "hard").map((v) => v.rule));
  for (const r of ["excluded", "not_ready", "duplicate", "unknown_song", "missing_request", "recent_repeat", "set1_closer"]) {
    assert.ok(rules.has(r), `expected ${r} in ${[...rules].join(",")}`);
  }
  assert.equal(report.valid, false);
  assert.equal(report.score, 0);
});

test("validator flags soft craft issues without failing", () => {
  const db = seededMemoryDb();
  const req: SetlistRequest = { sets: 1, minutes_per_set: 25 };
  // Melissa (energy 2) opens; Melissa > Peggy-O are two slow songs; Dana sings three in a row.
  const report = validateSetlist(draft(["melissa", "peggy-o", "casey-jones", "midnight-rider", "use-me"]), req, buildValidationContext(db, req));
  const soft = report.violations.map((v) => v.rule);
  assert.equal(report.valid, true);
  assert.ok(soft.includes("weak_opener") && soft.includes("energy_sag") && soft.includes("singer_streak"), soft.join(","));
  assert.ok(report.score < 100);
});

test("planner repairs an invalid draft using validator feedback", async () => {
  const db = seededMemoryDb();
  const bad = { sets: [{ songs: [{ song_id: "bertha", segue_into_next: false }, { song_id: "bertha", segue_into_next: false }] }], rationale: "x" };
  const good = {
    sets: [{ songs: ["bertha", "tennessee-jed", "use-me", "sample-in-a-jar", "scarlet-begonias", "fire-on-the-mountain"].map((id, i) => ({ song_id: id, segue_into_next: i === 4 })) }],
    rationale: "Open hot, build to Scarlet > Fire.",
  };
  const llm = new ScriptedLLM((_p, call) => ({ content: [text(JSON.stringify(call === 0 ? bad : good))] }));
  const trace = new Trace(null, "test");
  const result = await planSetlist(db, llm, trace, { sets: 1, minutes_per_set: 45 });

  assert.equal(result.attempts, 2);
  assert.equal(result.report?.valid, true);
  assert.deepEqual(result.history.map((h) => h.valid), [false, true]);
  // The second call carried the validator's complaints back to the planner.
  const feedback = llm.calls[1].messages.at(-1)!.content as string;
  assert.match(feedback, /more than once/);
  assert.match(feedback, /runs 12 min/);
  // Structured output was requested.
  assert.equal(llm.calls[0].output_config?.format?.type, "json_schema");
  assert.equal(trace.spans.filter((s) => s.type === "validator").length, 2);
});

test("planner catalog only offers ready songs", async () => {
  const db = seededMemoryDb();
  const llm = new ScriptedLLM(() => ({ content: [text('{"sets":[],"rationale":""}')] }));
  await planSetlist(db, llm, new Trace(null, "t"), { sets: 1, minutes_per_set: 30 });
  const prompt = llm.calls[0].messages[0].content as string;
  const notReady = allSongs(db).filter((s) => s.status !== "ready");
  assert.ok(notReady.length > 0);
  for (const s of notReady) assert.ok(!prompt.includes(`${s.id} |`), `${s.id} leaked into the catalog`);
});
