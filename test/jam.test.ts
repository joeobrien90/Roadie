import { test } from "node:test";
import assert from "node:assert/strict";
import { seededMemoryDb } from "../src/seed.ts";
import { insertSetlist } from "../src/gigs.ts";
import { jamSheet } from "../src/jam.ts";
import { makeDrumTrack, savePattern } from "../src/drums.ts";

const SETLIST = {
  sets: [
    { songs: [{ song_id: "bertha" }, { song_id: "scarlet-begonias", segue_into_next: true }, { song_id: "fire-on-the-mountain" }] },
    { songs: [{ song_id: "shady-grove" }] },
  ],
};

test("a jam sheet follows the setlist, with each song's chart sections but not the search summary", () => {
  const db = seededMemoryDb();
  const sheet = jamSheet(db, insertSetlist(db, { name: "Blue Note", venue: "Blue Note Tavern", gig_date: "2026-11-14", setlist: SETLIST }))!;
  assert.deepEqual(sheet.sets.map((set) => set.map((s) => s.song_id)), [["bertha", "scarlet-begonias", "fire-on-the-mountain"], ["shady-grove"]]);
  assert.equal(sheet.sets[0][1].segue_into_next, true);
  const bertha = sheet.sets[0][0];
  assert.deepEqual(bertha.sections.map((s) => s.heading), ["Arrangement", "Chords", "Band notes"]);
  assert.match(bertha.sections[1].text, /C \| G \| F \| C/);
  assert.equal(jamSheet(db, 999), undefined);
});

test("lyrics show only when the band has them on file; everything else gets search links", () => {
  const db = seededMemoryDb();
  const sheet = jamSheet(db, insertSetlist(db, { name: "x", setlist: SETLIST }))!;
  const [bertha, shady] = [sheet.sets[0][0], sheet.sets[1][0]];
  assert.equal(bertha.lyrics, null);
  assert.equal(shady.lyrics?.rights, "public_domain");
  assert.match(shady.lyrics!.text, /Shady Grove, my little love/);
  assert.equal(bertha.links.chords, "https://www.ultimate-guitar.com/search.php?search_type=title&value=Bertha%20Grateful%20Dead");
  assert.equal(shady.links.lyrics, "https://www.google.com/search?q=Shady%20Grove%20lyrics", "'Traditional' isn't searched as an artist");
});

test("each song's loop is the band's saved pattern if there is one, else its groove and tempo", () => {
  const db = seededMemoryDb();
  savePattern(db, "Bertha, Theo's way", makeDrumTrack({ style: "shuffle", bpm: 138 }), "bertha");
  const sheet = jamSheet(db, insertSetlist(db, { name: "x", setlist: SETLIST }))!;
  const [bertha, shady] = [sheet.sets[0][0], sheet.sets[1][0]];
  assert.equal(bertha.drums?.track.style, "shuffle");
  assert.match(bertha.drums!.source, /saved pattern/);
  assert.equal(shady.drums?.track.style, "two-step");
  assert.equal(shady.drums?.track.bpm, 132);
});
