import { test } from "node:test";
import assert from "node:assert/strict";
import { addDemoGig, seededMemoryDb } from "../src/seed.ts";
import { jamSheet } from "../src/jam.ts";
import { recentShows } from "../src/db.ts";
import { deleteSetlist, insertSetlist, listGigs, markSetlistPlayed, updateSetlistDetails, updateShowNotes } from "../src/gigs.ts";
import { proposeAction, resolveAction } from "../src/actions.ts";

const SETLIST = {
  sets: [
    { songs: [{ song_id: "bertha", segue_into_next: false }, { song_id: "scarlet-begonias", segue_into_next: true }, { song_id: "fire-on-the-mountain" }] },
    { songs: [{ song_id: "shakedown-street" }] },
  ],
  rationale: "test",
};

test("a saved setlist is an upcoming gig, soonest first, undated last", () => {
  const db = seededMemoryDb();
  insertSetlist(db, { name: "No date yet", setlist: SETLIST });
  insertSetlist(db, { name: "Later", venue: "The Grange Hall", gig_date: "2026-12-05", setlist: SETLIST });
  insertSetlist(db, { name: "Sooner", venue: "Blue Note Tavern", gig_date: "2026-11-14", setlist: SETLIST });
  assert.deepEqual(listGigs(db).upcoming.map((g) => g.name), ["Sooner", "Later", "No date yet"]);
});

test("saving checks the songs and the date", () => {
  const db = seededMemoryDb();
  assert.throws(() => insertSetlist(db, { name: "x", setlist: { sets: [{ songs: [{ song_id: "stairway-to-heaven" }] }] } }), /Unknown songs/);
  assert.throws(() => insertSetlist(db, { name: "x", gig_date: "Nov 14", setlist: SETLIST }), /YYYY-MM-DD/);
  assert.throws(() => insertSetlist(db, { name: " ", setlist: SETLIST }), /name/);
  const id = insertSetlist(db, { name: "Blank venue is fine", venue: "", gig_date: "", setlist: SETLIST });
  assert.equal(listGigs(db).upcoming.find((g) => g.id === id)?.venue, null);
});

test("marking a setlist played logs it as a show with notes, segues kept, and moves it to played", () => {
  const db = seededMemoryDb();
  const id = insertSetlist(db, { name: "Blue Note, Nov", venue: "Blue Note Tavern", gig_date: "2026-11-14", setlist: SETLIST });
  const before = recentShows(db, { limit: 100 }).length;
  const { show_id, songs } = markSetlistPlayed(db, id, { date: "2026-11-14", venue: "Blue Note Tavern", notes: "Packed room, power cut at 1:55" });
  assert.equal(songs, 4);
  const gigs = listGigs(db);
  assert.equal(gigs.upcoming.length, 0);
  const show = gigs.played.find((s) => s.id === show_id)!;
  assert.equal(show.setlist_name, "Blue Note, Nov");
  assert.equal(show.notes, "Packed room, power cut at 1:55");
  assert.deepEqual(show.songs.map((s) => [s.set_number, s.song_id, s.segue_into_next]), [
    [1, "bertha", false], [1, "scarlet-begonias", true], [1, "fire-on-the-mountain", false], [2, "shakedown-street", false],
  ]);
  assert.equal(recentShows(db, { limit: 100 }).length, before + 1, "history (and so the planner's repeat check) sees it");
  assert.throws(() => markSetlistPlayed(db, id, { date: "2026-11-14", venue: "Blue Note Tavern" }), /already/);
  assert.equal(deleteSetlist(db, id), false, "a played gig's setlist can't be deleted out from under it");
});

test("details and notes can be edited; upcoming setlists can be removed", () => {
  const db = seededMemoryDb();
  const id = insertSetlist(db, { name: "Draft", setlist: SETLIST });
  assert.ok(updateSetlistDetails(db, id, { name: "Grange Hall", venue: "The Grange Hall", gig_date: "2026-12-05" }));
  assert.equal(listGigs(db).upcoming[0].gig_date, "2026-12-05");
  const showId = listGigs(db).played[0].id;
  assert.ok(updateShowNotes(db, showId, "Great crowd"));
  assert.equal(listGigs(db).played[0].notes, "Great crowd");
  assert.ok(deleteSetlist(db, id));
  assert.equal(listGigs(db).upcoming.length, 0);
});

test("the agent's save_setlist still waits for Confirm, then lands as an upcoming gig", () => {
  const db = seededMemoryDb();
  const action = proposeAction(db, "save_setlist", "Save it", { name: "Agent's pick", venue: "Blue Note Tavern", gig_date: "2026-11-14", setlist: SETLIST });
  assert.equal(listGigs(db).upcoming.length, 0);
  assert.ok(resolveAction(db, action.id, "confirm").ok);
  assert.equal(listGigs(db).upcoming[0].name, "Agent's pick");
});

test("the visitor demo has one upcoming gig, on a Friday at least two days out, ready for jam mode", () => {
  const db = seededMemoryDb();
  const id = addDemoGig(db, new Date("2026-11-12T15:00:00Z")); // a Thursday
  const [gig] = listGigs(db).upcoming;
  assert.equal(listGigs(db).upcoming.length, 1);
  assert.equal(gig.gig_date, "2026-11-20", "Friday the 13th is only one day out, so the next one");
  assert.equal(new Date(addDemoGigDate(db, "2026-11-10T09:00:00Z") + "T12:00Z").getUTCDay(), 5);
  const sheet = jamSheet(db, id)!;
  const songs = sheet.sets.flat();
  assert.equal(songs.length, 14);
  assert.ok(songs.every((s) => s.song?.status === "ready"), "every song is a ready one from the songbook");
});

function addDemoGigDate(db: ReturnType<typeof seededMemoryDb>, today: string): string {
  const id = addDemoGig(db, new Date(today));
  return listGigs(db).upcoming.find((g) => g.id === id)!.gig_date!;
}
