import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { seededMemoryDb } from "../src/seed.ts";
import { DEMO_PROFILE, dbPathFor, listSites, readProfile, saveProfile } from "../src/site.ts";
import { systemPrompt } from "../src/agent/prompts.ts";
import { config } from "../src/config.ts";

test("a database with no profile is the demo band, and the demo prompt opens the way it always has", () => {
  const db = seededMemoryDb();
  assert.deepEqual(readProfile(db), DEMO_PROFILE);
  const prompt = systemPrompt(readProfile(db));
  assert.ok(
    prompt.startsWith(
      "You are Roadie, the AI band assistant for Little City Pigeons, a five-piece cover band that plays jam-band staples, classic rock, 90s college rock and 2000s indie, plus traditional tunes and its own songs, in bars, breweries and small festivals.\n\nThe band:\n- Dana: rhythm and acoustic guitar, vocals\n",
    ),
  );
  assert.match(prompt, /- Theo: drums\n\nWhat you do:/);
});

test("a saved profile renames the assistant and the band, and an empty lineup leaves the band list out", () => {
  const db = openDb(":memory:");
  saveProfile(db, { app_name: "Setlist Sal", tagline: "for the Tuesday trio", band_name: "The Tuesday Trio", about: "", members: "" });
  const prompt = systemPrompt(readProfile(db));
  assert.ok(prompt.startsWith("You are Setlist Sal, the AI band assistant for The Tuesday Trio.\n\nWhat you do:"));
  assert.doesNotMatch(prompt, /Little City Pigeons|Dana/);
  assert.throws(() => saveProfile(db, { ...DEMO_PROFILE, app_name: "  " }));
});

test("database names are plain file names in the data folder, and every .db there is listed", () => {
  assert.equal(dbPathFor("my-band"), join(config.dataDir, "my-band.db"));
  for (const bad of ["../escape", "My Band", "a/b", "", "x.db"]) assert.throws(() => dbPathFor(bad), /lowercase/);

  const dir = mkdtempSync(join(tmpdir(), "roadie-sites-"));
  const before = config.dataDir;
  config.dataDir = dir;
  try {
    const demo = openDb(join(dir, "roadie.db"));
    const mine = openDb(join(dir, "mine.db"));
    saveProfile(mine, { ...DEMO_PROFILE, app_name: "Mine", band_name: "My Band" });
    mine.close();
    const sites = listSites({ path: join(dir, "roadie.db"), db: demo });
    assert.deepEqual(sites.map((s) => [s.name, s.profile.band_name, s.songs]), [["mine", "My Band", 0], ["roadie", "Little City Pigeons", 0]]);
    demo.close();
  } finally {
    config.dataDir = before;
    rmSync(dir, { recursive: true, force: true });
  }
});
