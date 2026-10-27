import { test } from "node:test";
import assert from "node:assert/strict";
import type { BetaContentBlock } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { seededMemoryDb } from "../src/seed.ts";
import { ScriptedLLM, text, toolUse, type CreateParams } from "../src/llm.ts";
import { lookupSongFacts, LOOKUP_DOMAINS } from "../src/lookup.ts";
import { Trace } from "../src/tracing.ts";
import { newSession, runAgent } from "../src/agent/orchestrator.ts";
import { savePattern, makeDrumTrack } from "../src/drums.ts";

const isLookup = (p: CreateParams) => (p.tools ?? []).some((t) => "type" in t && t.type === "web_search_20260209");

function searchResult(url: string) {
  return {
    type: "web_search_tool_result",
    tool_use_id: "srv_1",
    content: [{ type: "web_search_result", url, title: "Low Rider BPM", encrypted_content: "", page_age: null }],
  } as unknown as BetaContentBlock;
}

const LOW_RIDER = { title: "Low Rider", artist: "War", bpm: 140, time_signature: "4/4", genre: "funk rock", key: "G minor", groove: "rock", confidence: "high", note: "" };

test("lookup sends a domain-limited web search and validates the JSON answer", async () => {
  const llm = new ScriptedLLM(() => ({ content: [searchResult("https://songbpm.com/@war/low-rider"), text(`Here you go: ${JSON.stringify(LOW_RIDER)}`)] }));
  const facts = await lookupSongFacts(llm, new Trace(null, "t"), "Low Rider (test 1)");
  assert.equal(facts.bpm, 140);
  assert.equal(facts.groove, "rock");
  assert.deepEqual(facts.sources, ["https://songbpm.com/@war/low-rider"]);
  const tool = llm.calls[0].tools![0] as { allowed_domains?: string[]; max_uses?: number };
  assert.deepEqual(tool.allowed_domains, LOOKUP_DOMAINS);
  assert.equal(tool.max_uses, 3);
});

test("an answer with no web search is marked unverified, low confidence, and not cached", async () => {
  const llm = new ScriptedLLM(() => ({ content: [text(JSON.stringify(LOW_RIDER))] }));
  const trace = new Trace(null, "t");
  const facts = await lookupSongFacts(llm, trace, "Memory Song (test 3)");
  assert.equal(facts.searched, false);
  assert.equal(facts.confidence, "low");
  await lookupSongFacts(llm, trace, "Memory Song (test 3)");
  assert.equal(llm.calls.length, 2, "unverified answers get a fresh try");
});

test("lookup resumes a paused server-tool turn, and falls back safely on odd values", async () => {
  const llm = new ScriptedLLM((_p, call) =>
    call === 0
      ? { content: [searchResult("https://tunebat.com/x")], stop_reason: "pause_turn" }
      : { content: [text(JSON.stringify({ ...LOW_RIDER, title: "Odd", groove: "polka", time_signature: "weird" }))] },
  );
  const facts = await lookupSongFacts(llm, new Trace(null, "t"), "Odd Song (test 2)");
  assert.equal(llm.calls.length, 2);
  assert.equal(llm.calls[1].messages.at(-1)!.role, "assistant", "the paused turn is sent back to resume");
  assert.equal(facts.groove, "rock", "unknown grooves fall back to rock");
  assert.equal(facts.time_signature, "4/4");
});

test("'make drums for Low Rider' looks the song up and builds a rock loop at its tempo", async () => {
  const db = seededMemoryDb();
  let agentTurn = 0;
  const llm = new ScriptedLLM((params) => {
    if (isLookup(params)) return { content: [searchResult("https://songbpm.com/@war/low-rider"), text(JSON.stringify({ ...LOW_RIDER, title: "Low Rider (agent test)" }))] };
    agentTurn++;
    return agentTurn === 1
      ? { content: [toolUse("t1", "make_drum_track", { song: "Low Rider (agent test)", artist: "War" })] }
      : { content: [text("Here's a 140 BPM rock loop for Low Rider.")] };
  });
  const res = await runAgent({ db, llm, session: newSession("s") }, "make drums for Low Rider");
  const drum = res.cards.find((c) => c.type === "drum_track");
  assert.ok(drum && drum.type === "drum_track");
  assert.equal(drum.track.bpm, 140);
  assert.equal(drum.track.style, "rock");
  assert.match(drum.track.source ?? "", /web lookup: 140 BPM/);
  assert.ok(res.cards.some((c) => c.type === "song_facts"));
});

test("a songbook song with a saved pattern uses it, no web lookup", async () => {
  const db = seededMemoryDb();
  const mine = makeDrumTrack({ style: "funk", bpm: 109 });
  savePattern(db, "Our Shakedown", mine, "shakedown-street");
  let turn = 0;
  const llm = new ScriptedLLM(() => {
    turn++;
    return turn === 1 ? { content: [toolUse("t1", "make_drum_track", { song: "Shakedown Street" })] } : { content: [text("Loaded your saved groove.")] };
  });
  const res = await runAgent({ db, llm, session: newSession("s") }, "drums for shakedown");
  const drum = res.cards.find((c) => c.type === "drum_track");
  assert.ok(drum && drum.type === "drum_track");
  assert.equal(drum.track.name, "Our Shakedown");
  assert.equal(drum.track.bpm, 109);
  assert.ok(!llm.calls.some(isLookup));
});
