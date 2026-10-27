// The agent's tools. Design rules:
//   - Least privilege: there is no delete tool, and no tool fetches the web.
//   - Every input is validated with zod before it runs (the model's JSON is untrusted).
//   - Reads return data wrapped as untrusted documents; writes only propose.
//   - Tools also emit "cards" (drum player, setlist, confirm buttons) for the UI.

import { z } from "zod";
import type { BetaTool } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { DB, Song } from "../db.ts";
import { allSongs, playsForSong, recentShows, resolveSong } from "../db.ts";
import type { LLM } from "../llm.ts";
import type { Trace } from "../tracing.ts";
import type { RetrieverName } from "../config.ts";
import { search } from "../retrieval.ts";
import { wrapUntrusted } from "../guardrails/documents.ts";
import { planSetlist } from "../setlist/planner.ts";
import { SetlistRequestSchema, type SetlistDraft, type ValidationReport } from "../setlist/validator.ts";
import { proposeAction, LogShowPayload } from "../actions.ts";
import { makeDrumTrack, patternForSong, STYLES, styleFor, type DrumStyle, type DrumTrack } from "../drums.ts";
import { lookupSongFacts, type SongFacts } from "../lookup.ts";

export type Card =
  | { type: "sources"; hits: { song_id: string; title: string; section: string }[] }
  | { type: "drum_track"; track: DrumTrack }
  | { type: "song_facts"; facts: SongFacts; in_library: string | null }
  | { type: "setlist"; draft_id: string; request: unknown; sets: { title: string; song_id: string; key: string; minutes: number; segue: boolean }[][]; report: ValidationReport; attempts: number; rationale: string }
  | { type: "pending_action"; id: string; kind: string; summary: string }
  | { type: "tab_link"; song: string; url: string; chart_on_file: boolean }
  | { type: "songs"; songs: SongRef[] };

/**
 * A song the answer was about. The chat shows each one with shortcuts to its
 * lyrics, chords and drums. id is "" for a song outside the songbook.
 */
export interface SongRef {
  id: string;
  title: string;
  artist: string;
  key: string | null;
  bpm: number | null;
  groove: DrumStyle;
  lyrics_on_file: boolean;
  /** With the facts above, enough to add an outside song to the songbook in one click. */
  genre: string;
  time_signature: string;
}

export interface ToolContext {
  db: DB;
  llm: LLM;
  trace: Trace;
  retriever: RetrieverName;
  cards: Card[];
  /** Lyrics returned by get_lyrics this turn; the output guard allows these. */
  allowedLyrics: string[];
  /** Setlist drafts produced this session, so save_setlist can refer to them by id. */
  drafts: Map<string, { draft: SetlistDraft; venue?: string; gig_date?: string }>;
  /** Songs this turn was about, in the order the tools reached them. */
  songs: SongRef[];
}

/** Remember a songbook song (or, from a web lookup, an outside one) for the reply's song shortcuts. */
function noteSong(ctx: ToolContext, song: Song | { facts: SongFacts } | { title: string; artist?: string }) {
  let ref: SongRef;
  if ("id" in song) {
    const lyrics = ctx.db.prepare("SELECT 1 FROM lyrics WHERE song_id = ?").get(song.id);
    ref = { id: song.id, title: song.title, artist: song.artist, key: song.key === "?" ? null : song.key, bpm: song.tempo_bpm || null, groove: styleFor(song.groove), lyrics_on_file: Boolean(lyrics), genre: song.genre, time_signature: song.time_signature };
  } else if ("facts" in song) {
    const f = song.facts;
    ref = { id: "", title: f.title, artist: f.artist, key: f.key, bpm: f.bpm, groove: f.groove, lyrics_on_file: false, genre: f.genre, time_signature: f.time_signature };
  } else {
    ref = { id: "", title: song.title, artist: song.artist ?? "", key: null, bpm: null, groove: "rock", lyrics_on_file: false, genre: "", time_signature: "4/4" };
  }
  const same = (r: SongRef) => (ref.id ? r.id === ref.id : !r.id && r.title.toLowerCase() === ref.title.toLowerCase());
  const at = ctx.songs.findIndex(same);
  // A web lookup can fill in what a bare title didn't have.
  if (at >= 0) ctx.songs[at] = ref.id || ref.bpm ? ref : ctx.songs[at];
  else ctx.songs.push(ref);
}

/** How a tool touches the world, for the how-it-works page and for reasoning about risk. */
export type ToolKind = "read" | "sub-agent" | "web" | "proposes a write" | "link" | "builds data";

interface ToolDef<S extends z.ZodTypeAny> {
  name: string;
  description: string;
  kind: ToolKind;
  /** What it reads or writes. */
  touches: string;
  /** Model role it calls, if any (see config.models). */
  modelRole?: "planner" | "lookup";
  schema: S;
  jsonSchema: Record<string, unknown>;
  run: (input: z.infer<S>, ctx: ToolContext) => Promise<string> | string;
}

const songSummary = (s: Song) =>
  `${s.title} (${s.artist}) id=${s.id}${s.genre ? ` genre=${s.genre}` : ""}${s.rating ? ` rating=${s.rating}/5` : ""} key=${s.key} ${s.tempo_bpm ? `${s.tempo_bpm}bpm` : "bpm=unknown"} ${s.time_signature} ${s.groove} ~${s.duration_min}min vocal=${s.lead_vocal} energy=${s.energy}${s.jam_vehicle ? " jam-vehicle" : ""} status=${s.status}`;

function requireSong(db: DB, name: string): Song {
  const song = resolveSong(db, name);
  if (!song) throw new ToolError(`No song matching "${name}" in the library. Use list_songs or search_library to find the right title.`);
  return song;
}

export class ToolError extends Error {}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const searchLibrary: ToolDef<z.ZodObject<{ query: z.ZodString; k: z.ZodOptional<z.ZodNumber> }>> = {
  name: "search_library",
  kind: "read",
  touches: "chart sections, BM25 over SQLite FTS5",
  description:
    "Search the band's own charts and notes (arrangements, chords, solo order, cues, who sings what). Use for any question about how THE BAND plays something. Rephrase and search again if the first results don't answer the question.",
  schema: z.object({ query: z.string().min(2).max(300), k: z.number().int().min(1).max(8).optional() }),
  jsonSchema: obj({ query: { type: "string" }, k: { type: "integer", description: "results to return, 1-8 (default 5)" } }, ["query"]),
  async run({ query, k }, ctx) {
    const hits = await ctx.trace.span("retrieval", `search(${ctx.retriever}): ${query}`, () => search(ctx.db, query, k ?? 5, ctx.retriever), (h) =>
      h.map((x) => ({ song_id: x.song_id, section: x.section, score: Number(x.score.toFixed(3)) })),
    );
    if (!hits.length) return "No matching chart sections.";
    ctx.cards.push({ type: "sources", hits: hits.map((h) => ({ song_id: h.song_id, title: h.title, section: h.section })) });
    const top = allSongs(ctx.db).find((x) => x.id === hits[0].song_id);
    if (top) noteSong(ctx, top);
    return hits.map((h) => wrapUntrusted(`${h.title} / ${h.section} (${h.source_file})`, h.text)).join("\n\n");
  },
};

const getSong: ToolDef<z.ZodObject<{ song: z.ZodString }>> = {
  name: "get_song",
  kind: "read",
  touches: "songs + show history tables",
  description: "Get one song's full chart from the library: metadata (key, tempo, singer, status) plus every section, and when it was last played.",
  schema: z.object({ song: z.string().min(1) }),
  jsonSchema: obj({ song: { type: "string", description: "song title or id; fuzzy matching is fine" } }, ["song"]),
  run({ song }, ctx) {
    const s = requireSong(ctx.db, song);
    const chunks = ctx.db.prepare("SELECT section, text, source_file FROM chunks WHERE song_id = ? ORDER BY id").all(s.id);
    const plays = playsForSong(ctx.db, s.id);
    noteSong(ctx, s);
    ctx.cards.push({ type: "sources", hits: chunks.map((c) => ({ song_id: s.id, title: s.title, section: String(c.section) })) });
    const body = chunks.map((c) => `### ${c.section}\n${c.text}`).join("\n\n");
    const last = plays[0] ? `Last played ${plays[0].date} at ${plays[0].venue}; ${plays.length} plays logged.` : "Never logged at a show.";
    return `${songSummary(s)}\n${last}\n\n${wrapUntrusted(String(chunks[0]?.source_file ?? s.id), body)}`;
  },
};

const ListSongsSchema = z.object({
  status: z.enum(["ready", "learning", "shelved"]).optional(),
  jam_vehicle: z.boolean().optional(),
  lead_vocal: z.string().optional(),
  key: z.string().optional(),
  groove: z.string().optional(),
  genre: z.string().optional(),
  min_rating: z.number().int().min(1).max(5).optional(),
  max_minutes: z.number().optional(),
});
const listSongs: ToolDef<typeof ListSongsSchema> = {
  name: "list_songs",
  kind: "read",
  touches: "songs table",
  description: "List songbook songs, optionally filtered by status, jam vehicle, singer, key, groove, genre, minimum band rating (1-5) or max length.",
  schema: ListSongsSchema,
  jsonSchema: obj({
    status: { type: "string", enum: ["ready", "learning", "shelved"] },
    jam_vehicle: { type: "boolean" },
    lead_vocal: { type: "string" },
    key: { type: "string" },
    groove: { type: "string" },
    genre: { type: "string", description: "substring match, e.g. 'funk' matches 'funk rock'" },
    min_rating: { type: "integer", description: "1-5, the band's own rating" },
    max_minutes: { type: "number" },
  }),
  run(f, ctx) {
    const songs = allSongs(ctx.db).filter(
      (s) =>
        (!f.status || s.status === f.status) &&
        (f.jam_vehicle === undefined || s.jam_vehicle === f.jam_vehicle) &&
        (!f.lead_vocal || s.lead_vocal.toLowerCase().includes(f.lead_vocal.toLowerCase())) &&
        (!f.key || s.key.toLowerCase() === f.key.toLowerCase()) &&
        (!f.groove || s.groove === f.groove) &&
        (!f.genre || s.genre.toLowerCase().includes(f.genre.toLowerCase())) &&
        (!f.min_rating || (s.rating ?? 0) >= f.min_rating) &&
        (!f.max_minutes || s.duration_min <= f.max_minutes),
    );
    return songs.length ? `${songs.length} songs:\n${songs.map(songSummary).join("\n")}` : "No songs match those filters.";
  },
};

const HistorySchema = z.object({ song: z.string().optional(), venue: z.string().optional(), limit: z.number().int().min(1).max(20).optional() });
const songHistory: ToolDef<typeof HistorySchema> = {
  name: "song_history",
  kind: "read",
  touches: "shows + show_songs tables",
  description: "Show history. With `song`: every time that song was played. Otherwise: recent shows with full setlists, optionally at one venue.",
  schema: HistorySchema,
  jsonSchema: obj({ song: { type: "string" }, venue: { type: "string" }, limit: { type: "integer", description: "max shows, default 5" } }),
  run({ song, venue, limit }, ctx) {
    const titles = new Map(allSongs(ctx.db).map((s) => [s.id, s.title]));
    if (song) {
      const s = requireSong(ctx.db, song);
      const plays = playsForSong(ctx.db, s.id).filter((p) => !venue || p.venue.toLowerCase() === venue.toLowerCase());
      if (!plays.length) return `${s.title} has never been logged at a show${venue ? ` at ${venue}` : ""}.`;
      return `${s.title} played ${plays.length} time(s):\n` + plays.map((p) => `- ${p.date} at ${p.venue}, set ${p.set_number}${p.jam_minutes ? `, ${p.jam_minutes} min jam` : ""}${p.segue_into_next ? ", segued into next song" : ""}`).join("\n");
    }
    const shows = recentShows(ctx.db, { venue, limit: limit ?? 5 });
    if (!shows.length) return venue ? `No shows logged at ${venue}.` : "No shows logged yet.";
    return shows
      .map((show) => {
        const sets = new Map<number, string[]>();
        for (const s of show.songs) {
          const list = sets.get(s.set_number) ?? [];
          list.push(`${titles.get(s.song_id) ?? s.song_id}${s.segue_into_next ? " >" : ","}`);
          sets.set(s.set_number, list);
        }
        const body = [...sets.entries()].map(([n, l]) => `  Set ${n}: ${l.join(" ").replace(/,$/, "")}`).join("\n");
        return `${show.date} at ${show.venue}${show.notes ? ` (${show.notes})` : ""}\n${body}`;
      })
      .join("\n");
  },
};

const planSetlistTool: ToolDef<typeof SetlistRequestSchema> = {
  name: "plan_setlist",
  kind: "sub-agent",
  touches: "songbook + history; the planner model drafts, code validates",
  modelRole: "planner",
  description:
    "Build a setlist for a gig. A planning sub-agent drafts it and a validator checks durations, repeats and rules; you get the result plus a draft_id. Song references in must_include/exclude may be titles or ids.",
  schema: SetlistRequestSchema,
  jsonSchema: obj(
    {
      venue: { type: "string" },
      gig_date: { type: "string", description: "YYYY-MM-DD" },
      sets: { type: "integer", description: "number of sets, 1-3" },
      minutes_per_set: { type: "integer", description: "target minutes per set, 15-120" },
      must_include: { type: "array", items: { type: "string" } },
      exclude: { type: "array", items: { type: "string" } },
      avoid_repeats_from_last_n_shows_at_venue: { type: "integer", description: "0-5; skip songs played in the last N shows at this venue" },
      end_set1_with_jam_vehicle: { type: "boolean" },
      notes: { type: "string", description: "anything else the band asked for, in their words" },
    },
    ["sets", "minutes_per_set"],
  ),
  async run(req, ctx) {
    const resolveIds = (names?: string[]) => names?.map((n) => requireSong(ctx.db, n).id);
    const request = { ...req, must_include: resolveIds(req.must_include), exclude: resolveIds(req.exclude) };
    const result = await ctx.trace.span("planner", "plan_setlist sub-agent", () => planSetlist(ctx.db, ctx.llm, ctx.trace, request), (r) => ({
      attempts: r.attempts,
      history: r.history,
      valid: r.report?.valid,
    }));
    if (!result.draft || !result.report) return `The planner could not produce a setlist (${result.error ?? "no valid draft"}).`;

    const draftId = `d${ctx.drafts.size + 1}`;
    ctx.drafts.set(draftId, { draft: result.draft, venue: req.venue, gig_date: req.gig_date });
    const songs = new Map(allSongs(ctx.db).map((s) => [s.id, s]));
    const sets = result.draft.sets.map((set) =>
      set.songs.map((e) => {
        const s = songs.get(e.song_id);
        return { title: s?.title ?? e.song_id, song_id: e.song_id, key: s?.key ?? "?", minutes: s?.duration_min ?? 0, segue: e.segue_into_next };
      }),
    );
    ctx.cards.push({ type: "setlist", draft_id: draftId, request, sets, report: result.report, attempts: result.attempts, rationale: result.draft.rationale });
    const lines = sets.map((set, i) => `Set ${i + 1} (${result.report!.set_minutes[i]} min): ${set.map((s) => s.title + (s.segue ? " >" : "")).join(", ")}`);
    const problems = result.report.violations.map((v) => `- [${v.severity}] ${v.message}`);
    return [
      `draft_id=${draftId} valid=${result.report.valid} score=${result.report.score} planner_attempts=${result.attempts}`,
      ...lines,
      `Rationale: ${result.draft.rationale}`,
      problems.length ? `Validator notes:\n${problems.join("\n")}` : "Validator: no issues.",
      "The band sees this setlist as a card. To save it, call save_setlist with the draft_id.",
    ].join("\n");
  },
};

const saveSetlist: ToolDef<z.ZodObject<{ draft_id: z.ZodString; name: z.ZodString }>> = {
  name: "save_setlist",
  kind: "proposes a write",
  touches: "pending_actions; saved only after Confirm",
  description: "Propose saving a planned setlist draft. Creates a pending action; nothing is saved until a band member clicks Confirm.",
  schema: z.object({ draft_id: z.string(), name: z.string().min(1).max(120) }),
  jsonSchema: obj({ draft_id: { type: "string" }, name: { type: "string", description: "e.g. 'Blue Note Tavern 2026-11-14'" } }, ["draft_id", "name"]),
  run({ draft_id, name }, ctx) {
    const d = ctx.drafts.get(draft_id);
    if (!d) throw new ToolError(`Unknown draft_id ${draft_id}. Plan a setlist first.`);
    const action = proposeAction(ctx.db, "save_setlist", `Save setlist "${name}"`, { name, venue: d.venue, gig_date: d.gig_date, setlist: d.draft });
    ctx.cards.push({ type: "pending_action", id: action.id, kind: action.kind, summary: action.summary });
    return `Proposed (action ${action.id}). NOT saved yet: a band member must click Confirm on the card.`;
  },
};

const LogShowInput = z.object({
  date: z.string(),
  venue: z.string(),
  notes: z.string().optional(),
  sets: z.array(z.object({ songs: z.array(z.object({ song: z.string(), segue_into_next: z.boolean().optional(), jam_minutes: z.number().optional() })) })),
});
const logShow: ToolDef<typeof LogShowInput> = {
  name: "log_show",
  kind: "proposes a write",
  touches: "pending_actions; logged only after Confirm",
  description: "Propose logging a show that was played (date, venue, songs per set, segues, jam lengths). Creates a pending action; nothing is written until a band member clicks Confirm.",
  schema: LogShowInput,
  jsonSchema: obj(
    {
      date: { type: "string", description: "YYYY-MM-DD" },
      venue: { type: "string" },
      notes: { type: "string" },
      sets: {
        type: "array",
        items: obj(
          {
            songs: {
              type: "array",
              items: obj({ song: { type: "string" }, segue_into_next: { type: "boolean" }, jam_minutes: { type: "number" } }, ["song"]),
            },
          },
          ["songs"],
        ),
      },
    },
    ["date", "venue", "sets"],
  ),
  run(input, ctx) {
    const payload = LogShowPayload.parse({
      date: input.date,
      venue: input.venue,
      notes: input.notes ?? "",
      sets: input.sets.map((set) => ({
        songs: set.songs.map((s) => ({ song_id: requireSong(ctx.db, s.song).id, segue_into_next: s.segue_into_next ?? false, jam_minutes: s.jam_minutes ?? null })),
      })),
    });
    const count = payload.sets.reduce((n, s) => n + s.songs.length, 0);
    const action = proposeAction(ctx.db, "log_show", `Log ${payload.date} show at ${payload.venue} (${count} songs)`, payload);
    ctx.cards.push({ type: "pending_action", id: action.id, kind: action.kind, summary: action.summary });
    return `Proposed (action ${action.id}). NOT logged yet: a band member must click Confirm on the card.`;
  },
};

const getLyrics: ToolDef<z.ZodObject<{ song: z.ZodString }>> = {
  name: "get_lyrics",
  kind: "read",
  touches: "lyrics table (public domain + band originals only)",
  description: "Get lyrics for a song, only if the band has them on file (public-domain traditional songs and the band's originals). This is the ONLY allowed source of lyrics.",
  schema: z.object({ song: z.string() }),
  jsonSchema: obj({ song: { type: "string" } }, ["song"]),
  run({ song }, ctx) {
    const s = resolveSong(ctx.db, song);
    noteSong(ctx, s ?? { title: song });
    const row = s && ctx.db.prepare("SELECT text, rights FROM lyrics WHERE song_id = ?").get(s.id);
    if (!s || !row) {
      return `No lyrics on file for "${s?.title ?? song}". Do not quote lyrics from memory. Suggest the band upload their own lyric sheet, or use a licensed lyrics service.`;
    }
    ctx.allowedLyrics.push(String(row.text));
    return `Lyrics for ${s.title} (rights: ${row.rights}):\n${row.text}`;
  },
};

const findTab: ToolDef<z.ZodObject<{ song: z.ZodString; artist: z.ZodOptional<z.ZodString> }>> = {
  name: "find_tab",
  kind: "link",
  touches: "songbook + an Ultimate Guitar search link, no scraping",
  description: "Find guitar tabs/chords for a song: says whether the band has its own chart on file and gives an Ultimate Guitar search link. Roadie does not fetch or copy tabs from other sites.",
  schema: z.object({ song: z.string(), artist: z.string().optional() }),
  jsonSchema: obj({ song: { type: "string" }, artist: { type: "string" } }, ["song"]),
  run({ song, artist }, ctx) {
    const s = resolveSong(ctx.db, song);
    const title = s?.title ?? song;
    noteSong(ctx, s ?? { title: song, artist });
    const q = encodeURIComponent([title, artist ?? (s && s.artist !== "Traditional" ? s.artist : "")].filter(Boolean).join(" "));
    const url = `https://www.ultimate-guitar.com/search.php?search_type=title&value=${q}`;
    ctx.cards.push({ type: "tab_link", song: title, url, chart_on_file: Boolean(s) });
    return `${s ? `The band has its own chart for ${title} (use get_song to read it). ` : `No band chart on file for ${title}. `}Ultimate Guitar search link (opens in the browser; Roadie does not scrape it): ${url}`;
  },
};

const LookupSchema = z.object({ title: z.string().min(1).max(120), artist: z.string().max(120).optional() });
const lookupSongInfo: ToolDef<typeof LookupSchema> = {
  name: "lookup_song_info",
  kind: "web",
  touches: "web search on music-reference sites only",
  modelRole: "lookup",
  description:
    "Look up a recorded song's tempo (BPM), time signature, genre, key and closest drum groove on music-reference websites. Use for songs that aren't in the songbook, or when the songbook has no tempo. Returns facts with sources; it does not change the songbook.",
  schema: LookupSchema,
  jsonSchema: obj({ title: { type: "string" }, artist: { type: "string" } }, ["title"]),
  async run({ title, artist }, ctx) {
    const facts = await lookupSongFacts(ctx.llm, ctx.trace, title, artist);
    const existing = resolveSong(ctx.db, facts.title);
    noteSong(ctx, existing ?? { facts });
    ctx.cards.push({ type: "song_facts", facts, in_library: existing?.id ?? null });
    return `${facts.title} by ${facts.artist}: ${facts.bpm ?? "unknown"} BPM, ${facts.time_signature}, genre ${facts.genre || "unknown"}, key ${facts.key ?? "unknown"}, closest groove ${facts.groove} (confidence ${facts.confidence}). ${facts.note}\n${facts.searched ? `Sources: ${facts.sources.join(", ") || "search ran but returned no links"}` : "NOT verified: no web search ran, so this is the model's guess. Say so."}\n${existing ? `Already in the songbook as ${existing.title}.` : "Not in the songbook; the band can add it with the ADD TO SONGBOOK button under your reply."}`;
  },
};

const DrumSchema = z.object({ song: z.string().optional(), artist: z.string().optional(), style: z.enum(STYLES).optional(), bpm: z.number().optional(), bars: z.number().int().optional() });
const makeDrumTrackTool: ToolDef<typeof DrumSchema> = {
  name: "make_drum_track",
  kind: "builds data",
  touches: "saved patterns, songbook tempo, web lookup if needed",
  modelRole: "lookup",
  description: `Create a practice drum loop the band can play (and edit) in the browser. Give a song name, and/or an explicit style and bpm. For a songbook song it uses the band's saved pattern or the song's groove and tempo; for any other song it looks up the tempo and groove on the web first. Styles: ${STYLES.join(", ")}.`,
  schema: DrumSchema,
  jsonSchema: obj({
    song: { type: "string", description: "any song title; it doesn't have to be in the songbook" },
    artist: { type: "string", description: "helps the web lookup for songs outside the songbook" },
    style: { type: "string", enum: [...STYLES] },
    bpm: { type: "number", description: "40-240" },
    bars: { type: "integer", description: "loop length in bars, default 8" },
  }),
  async run({ song, artist, style, bpm, bars }, ctx) {
    const s = song ? resolveSong(ctx.db, song) : undefined;
    if (s) noteSong(ctx, s);

    // 1. The band's own saved pattern wins, unless they asked for a specific style/tempo.
    if (s && !style && !bpm) {
      const saved = patternForSong(ctx.db, s.id);
      if (saved) {
        ctx.cards.push({ type: "drum_track", track: saved });
        return `Loaded the band's saved pattern "${saved.name ?? s.title}": ${saved.style} at ${saved.bpm} BPM. It's on the card and can be edited there.`;
      }
    }

    // 2. Songbook song with a known tempo, or explicit settings.
    let source: string | undefined;
    let chosenStyle = style ?? (s ? styleFor(s.groove) : undefined);
    let chosenBpm = bpm ?? (s?.tempo_bpm || undefined);
    let label = s ? { id: s.id, title: s.title } : song ? { id: "", title: song } : undefined;

    // 3. Anything still unknown about a named song comes from the web lookup.
    if (song && (!chosenStyle || !chosenBpm)) {
      const facts = await lookupSongFacts(ctx.llm, ctx.trace, s?.title ?? song, artist ?? (s && s.artist !== "Unknown" ? s.artist : undefined));
      chosenStyle ??= facts.groove;
      chosenBpm ??= facts.bpm ?? undefined;
      label = { id: s?.id ?? "", title: `${facts.title} (${facts.artist})` };
      source = facts.searched
        ? `web lookup: ${facts.bpm ?? "?"} BPM, ${facts.genre || "genre unknown"}, ${facts.time_signature}${facts.sources[0] ? `, ${facts.sources[0]}` : ""}`
        : `not verified on the web (the model's best guess): ${facts.bpm ?? "?"} BPM, ${facts.genre || "genre unknown"}, ${facts.time_signature}`;
      ctx.cards.push({ type: "song_facts", facts, in_library: s?.id ?? null });
      if (!s) noteSong(ctx, { facts });
    }

    const track = makeDrumTrack({ style: chosenStyle ?? "rock", bpm: chosenBpm ?? 100, bars, song: label, source });
    ctx.cards.push({ type: "drum_track", track });
    return `Drum loop ready on the card: ${track.style} at ${track.bpm} BPM, ${track.beats_per_bar}/4 feel, ${track.bars} bars with a fill every ${track.fill_every}.${source ? ` Tempo and groove came from a ${source}.` : ""} The band can click steps on the card to edit it and save it.`;
  },
};

export const TOOLS: ToolDef<any>[] = [
  searchLibrary,
  getSong,
  listSongs,
  songHistory,
  planSetlistTool,
  saveSetlist,
  logShow,
  getLyrics,
  findTab,
  lookupSongInfo,
  makeDrumTrackTool,
];

/** Plain description of every tool, for the how-it-works page. */
export const TOOL_CATALOG = () =>
  TOOLS.map((t) => ({ name: t.name, description: t.description, kind: t.kind, touches: t.touches, model_role: t.modelRole ?? null }));

export const TOOL_SCHEMAS: BetaTool[] = TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: t.jsonSchema as BetaTool["input_schema"],
}));

export async function runTool(name: string, input: unknown, ctx: ToolContext): Promise<{ content: string; is_error: boolean }> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { content: `Unknown tool ${name}.`, is_error: true };
  const parsed = tool.schema.safeParse(input);
  if (!parsed.success) {
    return { content: `Invalid input for ${name}: ${parsed.error.issues.map((i: z.ZodIssue) => `${i.path.join(".")}: ${i.message}`).join("; ")}`, is_error: true };
  }
  try {
    const content = await ctx.trace.span("tool", name, () => tool.run(parsed.data, ctx), (out: string) => ({ input, output_preview: out.slice(0, 400) }));
    return { content, is_error: false };
  } catch (err) {
    // Expected failures (unknown song, bad payload) go back to the model so it can
    // recover; anything else is still reported as a tool error, and the trace keeps it.
    if (err instanceof ToolError || err instanceof z.ZodError) return { content: err.message, is_error: true };
    return { content: `Tool ${name} failed: ${err instanceof Error ? err.message : String(err)}`, is_error: true };
  }
}
