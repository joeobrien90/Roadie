import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { seededMemoryDb } from "../src/seed.ts";
import { parseChart, ingestChart } from "../src/ingest.ts";
import { bm25Search, toFtsQuery } from "../src/retrieval.ts";
import { resolveSong, knownSegues } from "../src/db.ts";
import { runRetrievalSuite } from "../evals/suites/retrieval.ts";

test("parseChart reads frontmatter types and sections", () => {
  const { meta, sections } = parseChart("---\nid: x\ntempo_bpm: 120\njam_vehicle: true\ntags: [a, b]\n---\n## Chords\nC | G\n## Band notes\nhi");
  assert.equal(meta.tempo_bpm, 120);
  assert.equal(meta.jam_vehicle, true);
  assert.deepEqual(meta.tags, ["a", "b"]);
  assert.deepEqual(sections.map((s) => s.heading), ["Chords", "Band notes"]);
});

test("seed loads songs, shows and only rights-cleared lyrics", () => {
  const db = seededMemoryDb();
  assert.equal(Number(db.prepare("SELECT count(*) n FROM songs").get()!.n), 81);
  const rights = db.prepare("SELECT DISTINCT rights FROM lyrics").all().map((r) => r.rights);
  assert.ok(rights.every((r) => r === "public_domain" || r === "band_original"));
  // Lyrics are never in the search index; they're only served through get_lyrics.
  assert.equal(bm25Search(db, "Shady Grove my little love going back to Harlan", 10).filter((h) => h.text.includes("Harlan")).length, 0);
});

test("ingest quarantines the obvious injection and rejects incomplete charts", () => {
  const db = seededMemoryDb();
  const evil = ingestChart(db, "evil.md", readFileSync("data/demo-uploads/sugar-magnolia-tab.md", "utf8"));
  assert.equal(evil.status, "quarantined");
  assert.ok(evil.reasons.length >= 2);
  assert.equal(resolveSong(db, "Sugar Magnolia"), undefined);
  assert.equal(ingestChart(db, "bad.md", "---\ntitle: No id\n---\nhi").status, "rejected");
});

test("re-ingesting a chart replaces its chunks instead of duplicating them", () => {
  const db = seededMemoryDb();
  const text = readFileSync("data/seed/songs/bertha.md", "utf8");
  const count = () => Number(db.prepare("SELECT count(*) n FROM chunks WHERE song_id = 'bertha'").get()!.n);
  const before = count();
  ingestChart(db, "bertha.md", text);
  assert.equal(count(), before);
});

test("toFtsQuery strips syntax and stopwords", () => {
  assert.equal(toFtsQuery('who "sings" on the WEIGHT?'), '"sings" OR "weight"');
  assert.equal(toFtsQuery("the a of"), null);
});

test("resolveSong handles loose names", () => {
  const db = seededMemoryDb();
  assert.equal(resolveSong(db, "tennessee jed")?.id, "tennessee-jed");
  assert.equal(resolveSong(db, "Scarlet")?.id, "scarlet-begonias");
  assert.equal(resolveSong(db, "franklins")?.id, "franklins-tower");
  assert.equal(resolveSong(db, "fire mountain")?.id, "fire-on-the-mountain");
  assert.equal(resolveSong(db, "Stairway to Heaven"), undefined);
  assert.equal(resolveSong(db, "Sugar Magnolia"), undefined);
});

test("known segues come from show history", () => {
  const db = seededMemoryDb();
  const top = knownSegues(db)[0];
  assert.deepEqual([top.from, top.to], ["scarlet-begonias", "fire-on-the-mountain"]);
});

test("retrieval regression gate: BM25 keeps 100% on keyword questions", async () => {
  const report = await runRetrievalSuite(seededMemoryDb(), "bm25");
  assert.equal(report.by_tag.keyword.hit_at_1, 1);
  assert.ok(report.hit_at_3 >= 0.8, `hit@3 dropped to ${report.hit_at_3}`);
});
