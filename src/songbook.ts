// Songbook editing: add/edit songs from the UI, and bulk import with dedupe.
// Every write goes back through ingestChart(), so edited and imported songs are
// indexed, scanned and stored exactly like charts dropped in the seed folder.

import { z } from "zod";
import type { DB, Song } from "./db.ts";
import { allSongs, getSongById } from "./db.ts";
import { ingestChart, type IngestResult } from "./ingest.ts";
import { STYLES } from "./drums.ts";

export const SongInputSchema = z.object({
  title: z.string().trim().min(1).max(120),
  artist: z.string().trim().min(1).max(120),
  genre: z.string().trim().max(60).default(""),
  rating: z.number().int().min(1).max(5).nullable().default(null),
  key: z.string().trim().max(8).default("?"),
  tempo_bpm: z.number().int().min(0).max(300).default(0),
  time_signature: z.string().regex(/^\d{1,2}\/\d{1,2}$/).default("4/4"),
  duration_min: z.number().min(0.5).max(60).default(5),
  lead_vocal: z.string().trim().max(60).default("TBD"),
  groove: z.enum(STYLES).default("rock"),
  energy: z.number().int().min(1).max(5).default(3),
  jam_vehicle: z.boolean().default(false),
  status: z.enum(["ready", "learning", "shelved"]).default("learning"),
  tags: z.array(z.string().trim().max(30)).max(12).default([]),
  sections: z
    .object({ arrangement: z.string().max(4000).default(""), chords: z.string().max(4000).default(""), band_notes: z.string().max(4000).default("") })
    .default({}),
  lyrics: z.string().max(8000).default(""),
  lyrics_rights: z.enum(["none", "public_domain", "band_original", "licensed"]).default("none"),
});
export type SongInput = z.infer<typeof SongInputSchema>;

// ---------- normalising and dedupe ----------

const STRIP_SUFFIXES = [
  /\s*[-–]\s*(\d{4}\s+)?(remaster(ed)?|live|mono|stereo|single|radio edit|album version|demo|edit|version|mix|remix)\b.*$/i,
  /\s*[([](\d{4}\s+)?(remaster(ed)?|live|mono|stereo|single|radio edit|album version|demo|feat\.?|ft\.?|with)\b[^)\]]*[)\]]/gi,
];

export function normalizeTitle(title: string): string {
  let t = title;
  for (const re of STRIP_SUFFIXES) t = t.replace(re, "");
  return t
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/^the /, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeArtist(artist: string): string {
  return artist
    .toLowerCase()
    .split(/,|;| feat\.? | ft\.? | & | and | x /)[0]
    .replace(/\(.*?\)/g, "")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/^the /, "")
    .replace(/\s+/g, " ")
    .trim();
}

const WILDCARD_ARTISTS = new Set(["", "traditional", "unknown", "various artists"]);

/** Same song = same normalised title, and same lead artist unless one side is unknown/traditional. */
export function findDuplicate(songs: Pick<Song, "id" | "title" | "artist">[], title: string, artist: string) {
  const t = normalizeTitle(title);
  const a = normalizeArtist(artist);
  return songs.find((s) => {
    if (normalizeTitle(s.title) !== t) return false;
    const sa = normalizeArtist(s.artist);
    return sa === a || WILDCARD_ARTISTS.has(sa) || WILDCARD_ARTISTS.has(a) || sa.includes(a) || a.includes(sa);
  });
}

export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/['’]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "song"
  );
}

function uniqueId(db: DB, base: string): string {
  let id = base;
  for (let n = 2; getSongById(db, id); n++) id = `${base}-${n}`;
  return id;
}

// ---------- chart files ----------

const q = (v: string) => `"${v.replace(/"/g, "'").replace(/[\r\n]+/g, " ")}"`;

export function buildChartMarkdown(id: string, s: SongInput): string {
  const lines = [
    "---",
    `id: ${q(id)}`,
    `title: ${q(s.title)}`,
    `artist: ${q(s.artist)}`,
    `key: ${q(s.key || "?")}`,
    `tempo_bpm: ${s.tempo_bpm}`,
    `time_signature: ${s.time_signature}`,
    `duration_min: ${s.duration_min}`,
    `lead_vocal: ${q(s.lead_vocal || "TBD")}`,
    `groove: ${s.groove}`,
    `genre: ${q(s.genre)}`,
    ...(s.rating ? [`rating: ${s.rating}`] : []),
    `energy: ${s.energy}`,
    `jam_vehicle: ${s.jam_vehicle}`,
    `status: ${s.status}`,
    `tags: [${s.tags.map((t) => t.replace(/[,\[\]]/g, "")).join(", ")}]`,
    ...(s.lyrics.trim() && s.lyrics_rights !== "none" ? [`lyrics_rights: ${s.lyrics_rights}`] : []),
    "---",
  ];
  // A line starting with "## " inside a section would split it; demote it.
  const body = (text: string) => text.replace(/\r\n/g, "\n").replace(/^##\s/gm, "### ").trim();
  const sections: [string, string][] = [
    ["Arrangement", s.sections.arrangement],
    ["Chords", s.sections.chords],
    ["Band notes", s.sections.band_notes],
    ...(s.lyrics.trim() && s.lyrics_rights !== "none" ? ([["Lyrics", s.lyrics]] as [string, string][]) : []),
  ];
  for (const [heading, text] of sections) if (text.trim()) lines.push(`## ${heading}`, body(text), "");
  return lines.join("\n") + "\n";
}

export interface SaveResult extends IngestResult {
  duplicate_of?: { id: string; title: string };
}

/** Create a song (mode "create") or replace an existing one's chart (mode "update"). */
export function saveSong(
  db: DB,
  raw: unknown,
  /** known: the songbook as the caller already has it, so a big import doesn't re-read it for every song. */
  opts: { mode: "create"; known?: Pick<Song, "id" | "title" | "artist">[] } | { mode: "update"; id: string },
): SaveResult {
  const input = SongInputSchema.parse(raw);
  let id: string;
  if (opts.mode === "create") {
    const dup = findDuplicate(opts.known ?? allSongs(db), input.title, input.artist);
    if (dup) return { status: "rejected", reasons: [`already in the songbook as "${dup.title}"`], duplicate_of: { id: dup.id, title: dup.title } };
    id = uniqueId(db, slugify(input.title));
  } else {
    if (!getSongById(db, opts.id)) return { status: "rejected", reasons: [`no song with id ${opts.id}`] };
    id = opts.id;
  }
  return ingestChart(db, `${id}.md`, buildChartMarkdown(id, input));
}

/** Everything the edit form needs to round-trip a song without losing data. */
export function songForEditing(db: DB, id: string) {
  const song = getSongById(db, id);
  if (!song) return undefined;
  const sections = Object.fromEntries(
    db.prepare("SELECT section, text FROM chunks WHERE song_id = ? AND section != 'Summary'").all(id).map((r) => [String(r.section).toLowerCase().replace(" ", "_"), String(r.text)]),
  );
  const lyrics = db.prepare("SELECT text, rights FROM lyrics WHERE song_id = ?").get(id);
  return {
    ...song,
    sections: { arrangement: sections.arrangement ?? "", chords: sections.chords ?? "", band_notes: sections.band_notes ?? "" },
    lyrics: lyrics ? String(lyrics.text) : "",
    lyrics_rights: lyrics ? String(lyrics.rights) : "none",
  };
}

// ---------- bulk import ----------

export interface ImportTrack {
  title: string;
  artist: string;
  duration_ms?: number;
  /** Filled from a CSV export's audio-feature columns (Exportify has them) when present. */
  key?: string;
  tempo_bpm?: number;
  time_signature?: string;
  genre?: string;
  energy?: number;
}

export interface ImportReport {
  added: { id: string; title: string; artist: string }[];
  duplicates: { title: string; artist: string; existing: string }[];
  failed: { title: string; reason: string }[];
}

export function importTracks(db: DB, tracks: ImportTrack[], defaults: Partial<SongInput> = {}): ImportReport {
  const report: ImportReport = { added: [], duplicates: [], failed: [] };
  // Read the songbook once and add to it as songs go in, so the list dedupes itself
  // without re-reading the database per song (a 1,500-song playlist went from ~15 s to seconds).
  const known: Pick<Song, "id" | "title" | "artist">[] = allSongs(db);
  for (const raw of tracks) {
    // "Scarlet Begonias - Live at Barton Hall…" or "- 2013 Remaster" goes in as just the song.
    const plain = STRIP_SUFFIXES.reduce((t, re) => t.replace(re, ""), raw.title).trim();
    const track = { ...raw, title: plain || raw.title };
    const dup = findDuplicate(known, track.title, track.artist);
    if (dup) {
      report.duplicates.push({ title: track.title, artist: track.artist, existing: dup.title });
      continue;
    }
    try {
      const minutes = track.duration_ms ? Math.max(1, Math.round(track.duration_ms / 60000)) : 5;
      const result = saveSong(
        db,
        {
          title: track.title,
          artist: track.artist || "Unknown",
          duration_min: minutes,
          status: "learning",
          tags: ["imported"],
          ...(track.key && { key: track.key }),
          ...(track.tempo_bpm && { tempo_bpm: track.tempo_bpm }),
          ...(track.time_signature && { time_signature: track.time_signature }),
          ...(track.genre && { genre: track.genre }),
          ...(track.energy && { energy: track.energy }),
          ...defaults,
        },
        { mode: "create", known },
      );
      if (result.status === "indexed") {
        report.added.push({ id: result.song_id!, title: track.title, artist: track.artist });
        known.push({ id: result.song_id!, title: track.title, artist: track.artist || "Unknown" });
      }
      else report.failed.push({ title: track.title, reason: result.reasons.join("; ") });
    } catch (err) {
      report.failed.push({ title: track.title, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return report;
}

const PITCHES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

function splitLines(text: string): string[] {
  return text.replace(/^﻿/, "").replace(/\r\n/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean);
}

function csvHeader(lines: string[]) {
  const header = lines.length ? splitCsv(lines[0]).map((h) => h.trim().toLowerCase()) : [];
  const col = (...names: string[]) => header.findIndex((h) => names.includes(h));
  return {
    title: col("track name", "title", "name", "song", "track"),
    artist: col("artist name(s)", "artist", "artists", "artist name"),
    duration: header.findIndex((h) => h.startsWith("duration")),
    tempo: col("tempo", "bpm"),
    key: col("key"),
    mode: col("mode"),
    timeSig: col("time signature"),
    genres: col("genres", "genre"),
    energy: col("energy"),
  };
}

/** True when the text is a CSV with a song-title column, such as an Exportify export. */
export function isTrackCsv(text: string): boolean {
  return csvHeader(splitLines(text.slice(0, 5000))).title >= 0;
}

/** Parses pasted lists: "Artist - Title" lines, "Title by Artist", or CSV with a header row (e.g. an Exportify export). */
export function parseTrackList(text: string): ImportTrack[] {
  const lines = splitLines(text);
  if (!lines.length) return [];
  const h = csvHeader(lines);
  if (h.title >= 0) {
    const num = (cells: string[], i: number) => (i >= 0 && cells[i]?.trim() ? Number(cells[i]) : NaN);
    return lines.slice(1).flatMap((line) => {
      const cells = splitCsv(line);
      const title = cells[h.title]?.trim();
      if (!title) return [];
      const track: ImportTrack = { title, artist: h.artist >= 0 ? (cells[h.artist] ?? "").split(/[,;]/)[0].trim() : "" };
      const ms = num(cells, h.duration);
      if (ms > 1000) track.duration_ms = ms;
      const bpm = Math.round(num(cells, h.tempo));
      if (bpm > 0 && bpm <= 300) track.tempo_bpm = bpm;
      // Spotify gives key as a pitch class (0 = C, -1 = unknown) and mode as 1 = major, 0 = minor.
      const pitch = num(cells, h.key);
      const written = h.key >= 0 ? (cells[h.key] ?? "").trim() : "";
      if (Number.isInteger(pitch) && pitch >= 0 && pitch < 12) track.key = PITCHES[pitch] + (num(cells, h.mode) === 0 ? "m" : "");
      else if (/^[A-G][#b]?m?$/.test(written)) track.key = written;
      const beats = num(cells, h.timeSig);
      if (Number.isInteger(beats) && beats >= 1 && beats <= 12) track.time_signature = `${beats}/4`;
      const genre = h.genres >= 0 ? (cells[h.genres] ?? "").split(",")[0].trim().slice(0, 60) : "";
      if (genre) track.genre = genre;
      const energy = num(cells, h.energy);
      if (energy >= 0 && energy <= 1) track.energy = Math.min(5, Math.max(1, Math.ceil(energy * 5)));
      return [track];
    });
  }
  return lines.flatMap((line) => {
    if (/^https?:\/\/|^spotify:/i.test(line)) return []; // links are handled by the Spotify importer
    const cleaned = line.replace(/^\d+[.)]\s*/, "");
    const by = cleaned.match(/^(.+?)\s+by\s+(.+)$/i);
    if (by) return [{ title: by[1].trim(), artist: by[2].trim() }];
    const dash = cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    if (dash) return [{ artist: dash[1].trim(), title: dash[2].trim() }];
    return [{ title: cleaned, artist: "" }];
  });
}

function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') (cur += '"'), i++;
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") out.push(cur), (cur = "");
    else cur += c;
  }
  out.push(cur);
  return out;
}
