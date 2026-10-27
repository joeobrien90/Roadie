// Song facts from the web: tempo, meter, genre, key, and the closest drum groove.
//
// Roadie itself still has no web access. This is a narrow sub-agent with one
// job, a web search tool limited to music-reference sites and a few uses, and a
// validated JSON answer with its sources. Its output feeds the drum machine and
// the songbook form's "fill from the web" button.

import { z } from "zod";
import type { BetaContentBlock, BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { LLM } from "./llm.ts";
import type { Trace } from "./tracing.ts";
import { config, isHaiku } from "./config.ts";
import { STYLES, styleFor } from "./drums.ts";

export const LOOKUP_DOMAINS = [
  "songbpm.com",
  "getsongbpm.com",
  "tunebat.com",
  "musicstax.com",
  "songdata.io",
  "chosic.com",
  "en.wikipedia.org",
];

export const SongFactsSchema = z.object({
  title: z.string(),
  artist: z.string(),
  bpm: z.number().int().min(30).max(300).nullable(),
  time_signature: z.string().regex(/^\d{1,2}\/\d{1,2}$/).catch("4/4"),
  genre: z.string().max(60).catch(""),
  key: z.string().max(8).nullable().catch(null),
  groove: z.string().catch("rock").transform(styleFor),
  confidence: z.enum(["high", "medium", "low"]).catch("low"),
  note: z.string().max(300).catch(""),
});
/** `searched` is false when the model answered without running a web search: treat as unverified. */
export type SongFacts = z.infer<typeof SongFactsSchema> & { sources: string[]; searched: boolean };

const PROMPT = (title: string, artist?: string) => `Today's date is ${new Date().toISOString().slice(0, 10)}.
Look up the recorded version of "${title}"${artist ? ` by ${artist}` : ""}.
Always run the web search tool first and base your answer on what it returns, even if you think you already know the answer. Do not answer from memory.
Find its tempo in BPM, time signature, genre, and musical key. If sources disagree on tempo (half/double time is common), pick the value a drummer would count and say so in "note".
Then choose the closest practice drum groove from this list: ${STYLES.join(", ")}.
If the song is ambiguous, use the best-known recording and name the artist you chose.

Reply with ONLY a JSON object, no other text:
{"title": string, "artist": string, "bpm": integer or null, "time_signature": "4/4", "genre": string, "key": string or null, "groove": one of the list, "confidence": "high"|"medium"|"low", "note": string}`;

const cache = new Map<string, SongFacts>();

export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object in the reply");
  return JSON.parse(text.slice(start, end + 1));
}

function collectSources(blocks: BetaContentBlock[]): string[] {
  const urls = new Set<string>();
  for (const b of blocks) {
    if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
      for (const r of b.content) if (r.type === "web_search_result") urls.add(r.url);
    }
    if (b.type === "text") for (const c of b.citations ?? []) if ("url" in c && typeof c.url === "string") urls.add(c.url);
  }
  return [...urls].slice(0, 5);
}

export async function lookupSongFacts(llm: LLM, trace: Trace, title: string, artist?: string): Promise<SongFacts> {
  const key = `${title.toLowerCase().trim()}|${(artist ?? "").toLowerCase().trim()}`;
  const hit = cache.get(key);
  if (hit) {
    trace.note("tool", "web lookup (cached)", { title, artist });
    return hit;
  }

  const messages: BetaMessageParam[] = [{ role: "user", content: PROMPT(title, artist) }];
  const blocks: BetaContentBlock[] = [];
  // A long server-side search can pause the turn; resume a couple of times at most.
  for (let i = 0; i < 3; i++) {
    const response = await trace.llm(llm, `web lookup: ${title}${i ? ` (resume ${i})` : ""}`, {
      model: config.models.lookup,
      max_tokens: 8000,
      output_config: { effort: "low" },
      // Haiku gets the basic search tool; the newer one (with result filtering) isn't offered for it.
      tools: [{ type: isHaiku(config.models.lookup) ? "web_search_20250305" : "web_search_20260209", name: "web_search", max_uses: 3, allowed_domains: LOOKUP_DOMAINS }],
      messages,
    });
    blocks.push(...response.content);
    if (response.stop_reason === "refusal") throw new Error("the lookup was declined");
    if (response.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: response.content });
  }

  const text = blocks.filter((b) => b.type === "text").map((b) => (b.type === "text" ? b.text : "")).join("");
  const searched = blocks.some((b) => b.type === "server_tool_use" || b.type === "web_search_tool_result");
  const parsed = SongFactsSchema.parse(extractJson(text));
  const facts: SongFacts = {
    ...parsed,
    // Without a search this is the model's memory; never present it as looked up.
    confidence: searched ? parsed.confidence : "low",
    sources: collectSources(blocks),
    searched,
  };
  trace.note("tool", "web lookup result", { searched, sources: facts.sources.length, bpm: facts.bpm, groove: facts.groove });
  // Only cache verified answers, so an unverified one gets another try next time.
  if (searched) cache.set(key, facts);
  return facts;
}
