import { test } from "node:test";
import assert from "node:assert/strict";
import { seededMemoryDb } from "../src/seed.ts";
import { newSession, runAgent } from "../src/agent/orchestrator.ts";
import { ScriptedLLM, text, toolUse } from "../src/llm.ts";
import { songSheet } from "../src/jam.ts";
import { saveSong } from "../src/songbook.ts";
import type { Card } from "../src/agent/tools.ts";

const songsCard = (cards: Card[]) => cards.find((c): c is Extract<Card, { type: "songs" }> => c.type === "songs");

test("an answer about a song leads with that song's shortcuts, once, with what's on file", async () => {
  const db = seededMemoryDb();
  const llm = new ScriptedLLM((_p, call) =>
    call === 0
      ? { content: [toolUse("t1", "search_library", { query: "Shady Grove ending" }), toolUse("t2", "get_lyrics", { song: "Shady Grove" })] }
      : { content: [text("Here you go.")] },
  );
  const res = await runAgent({ db, llm, session: newSession("s") }, "Shady Grove ending and lyrics?");
  assert.equal(res.cards[0].type, "songs", "the shortcuts sit right under the reply");
  const songs = songsCard(res.cards)!.songs;
  assert.deepEqual(songs.map((s) => [s.id, s.lyrics_on_file, s.groove]), [["shady-grove", true, "two-step"]]);
});

test("a song outside the songbook still gets shortcuts, and lists and blocked messages don't", async () => {
  const db = seededMemoryDb();
  const tab = new ScriptedLLM((_p, call) =>
    call === 0 ? { content: [toolUse("t1", "find_tab", { song: "Lovely Day", artist: "Bill Withers" })] } : { content: [text("Link's on the card.")] },
  );
  const res = await runAgent({ db, llm: tab, session: newSession("a") }, "tab for Lovely Day");
  assert.deepEqual(songsCard(res.cards)!.songs.map((s) => [s.id, s.title, s.artist]), [["", "Lovely Day", "Bill Withers"]]);

  const list = new ScriptedLLM((_p, call) => (call === 0 ? { content: [toolUse("t1", "list_songs", { status: "ready" })] } : { content: [text("Lots.")] }));
  assert.equal(songsCard((await runAgent({ db, llm: list, session: newSession("b") }, "what's ready?")).cards), undefined);
});

test("an outside song's line carries what the songbook needs, and adding it twice finds the first", async () => {
  const db = seededMemoryDb();
  const tab = new ScriptedLLM((_p, call) =>
    call === 0 ? { content: [toolUse("t1", "find_tab", { song: "Lovely Day", artist: "Bill Withers" })] } : { content: [text("Link's on the card.")] },
  );
  const ref = songsCard((await runAgent({ db, llm: tab, session: newSession("a") }, "tab for Lovely Day")).cards)!.songs[0];
  // What the ADD TO SONGBOOK button sends.
  const body = { title: ref.title, artist: ref.artist, genre: ref.genre, key: ref.key || "?", tempo_bpm: ref.bpm || 0, time_signature: ref.time_signature, groove: ref.groove, status: "learning", tags: ["looked-up"] };
  const added = saveSong(db, body, { mode: "create" });
  assert.equal(added.status, "indexed");
  assert.equal(songSheet(db, added.song_id!).song?.title, "Lovely Day");
  assert.equal(saveSong(db, body, { mode: "create" }).duplicate_of?.id, added.song_id);
});

test("a song sheet has its chart, lyrics when on file, links and a loop", () => {
  const db = seededMemoryDb();
  const sheet = songSheet(db, "bertha");
  assert.equal(sheet.song?.title, "Bertha");
  assert.ok(sheet.sections.some((s) => s.heading === "Chords"));
  assert.equal(sheet.lyrics, null);
  assert.match(sheet.links.chords, /ultimate-guitar/);
  assert.ok(sheet.drums?.track.bpm);
  assert.equal(songSheet(db, "no-such-song").song, null);
});
