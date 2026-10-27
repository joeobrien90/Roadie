// Practice drum patterns. The model only picks the parameters (style, tempo);
// the groove itself is plain data played by the browser. LLMs are bad at
// keeping time; code is good at it. Patterns can be hand-edited in the UI and
// saved, optionally attached to a song.

import { z } from "zod";
import type { DB } from "./db.ts";

export const STYLES = ["rock", "half-time", "shuffle", "funk", "funk-rock", "two-step", "train", "ballad", "waltz", "reggae", "disco", "dance", "metal"] as const;
export type DrumStyle = (typeof STYLES)[number];

/** Kit pieces, in display order. Each one can use an uploaded sample (public/samples/<piece>.*). */
export const PIECES = ["crash", "open_hat", "hat", "snare", "kick"] as const;
export type Piece = (typeof PIECES)[number];

// One bar per pattern. X = accent, x = normal hit, g = ghost note, . = rest.
interface PatternDef {
  beats: number;
  stepsPerBeat: number;
  kick: string;
  snare: string;
  hat: string;
  open_hat?: string;
  crash?: string;
  fill: string; // replaces the snare on the last bar of each phrase
}

const PATTERNS: Record<DrumStyle, PatternDef> = {
  rock:       { beats: 4, stepsPerBeat: 4, kick: "x.......x.x.....", snare: "....X.......X...", hat: "x.x.x.x.x.x.x.x.", fill: "....X...XxXxXXXX" },
  "half-time":{ beats: 4, stepsPerBeat: 4, kick: "x.........x.....", snare: "........X.......", hat: "x.x.x.x.x.x.x.x.", fill: "........XxXxXXXX" },
  shuffle:    { beats: 4, stepsPerBeat: 3, kick: "x.....x.x...",     snare: "...X.....X..",     hat: "x.xx.xx.xx.x",     fill: "...X..XxXXXX" },
  funk:       { beats: 4, stepsPerBeat: 4, kick: "x..x..x...x..x..", snare: "....X..g.g..X..g", hat: "XxXxXxXxXxXxXx..", open_hat: "..............x.", fill: "....X..gXgXgXXXX" },
  "two-step": { beats: 4, stepsPerBeat: 4, kick: "x.......x.......", snare: "....x.......x...", hat: "x.x.x.x.x.x.x.x.", fill: "....x...xxxxXXXX" },
  train:      { beats: 4, stepsPerBeat: 4, kick: "x.......x.......", snare: "gxgXgxgXgxgXgxgX", hat: "................", fill: "gxgXgxgXXXXXXXXX" },
  ballad:     { beats: 4, stepsPerBeat: 4, kick: "x.......x.......", snare: "........x.......", hat: "x...x...x...x...", fill: "........x.x.xxxx" },
  waltz:      { beats: 3, stepsPerBeat: 4, kick: "x...........",     snare: "....x...x...",     hat: "x...x...x...",     fill: "....x...xxxx" },
  reggae:     { beats: 4, stepsPerBeat: 4, kick: "........x.......", snare: "........X.......", hat: "x.x.x.x.x.x.x.x.", open_hat: "..x.......x.....", fill: "........XxXxXXXX" },
  // Chili Peppers-style: hard backbeat, ghost notes on the "e" and "a", syncopated kick doubles.
  "funk-rock":{ beats: 4, stepsPerBeat: 4, kick: "x.x....x..xx....", snare: "...gX..g.g..X..g", hat: "XxXxXxXxXxXxXx..", open_hat: "..............X.", fill: "...gX..gXgXgXXXX" },
  // Four on the floor; 16th hats that open on every "and".
  disco:      { beats: 4, stepsPerBeat: 4, kick: "x...x...x...x...", snare: "....X.......X..g", hat: "Xg.gXg.gXg.gXg.g", open_hat: "..x...x...x...x.", fill: "....X...XgXgXXXX" },
  // House: four on the floor, clap on 2 and 4, open hat between the kicks.
  dance:      { beats: 4, stepsPerBeat: 4, kick: "X...X...X...X...", snare: "....x.......x...", hat: "g...g...g...g...", open_hat: "..X...X...X...X.", fill: "....x...x.x.xxXX" },
  // Double-bass 16ths under a backbeat, crash on the one.
  metal:      { beats: 4, stepsPerBeat: 4, kick: "XxxxXxxxXxxxXxxx", snare: "....X.......X...", hat: "X.x.X.x.X.x.X.x.", crash: "x...............", fill: "....X...XXXXXXXX" },
};

const GROOVE_ALIASES: Record<string, DrumStyle> = {
  bluegrass: "two-step",
  country: "two-step",
  "slow-rock": "half-time",
  blues: "shuffle",
  "rock-funk": "funk-rock",
  house: "dance",
  techno: "dance",
  edm: "dance",
  electronic: "dance",
  "heavy-metal": "metal",
  thrash: "metal",
};

export function styleFor(groove: string): DrumStyle {
  const g = groove.trim().toLowerCase().replace(/\s+/g, "-");
  if ((STYLES as readonly string[]).includes(g)) return g as DrumStyle;
  return GROOVE_ALIASES[g] ?? "rock";
}

const Row = z.array(z.number().min(0).max(1));

export const DrumTrackSchema = z.object({
  style: z.string().max(40),
  bpm: z.number().min(40).max(240),
  beats_per_bar: z.number().int().min(2).max(7),
  steps_per_beat: z.number().int().min(2).max(6),
  bars: z.number().int().min(1).max(64),
  fill_every: z.number().int().min(0).max(16),
  tracks: z.object({ kick: Row, snare: Row, hat: Row, open_hat: Row, crash: Row, fill: Row }),
  song: z.object({ id: z.string(), title: z.string() }).optional(),
  source: z.string().max(300).optional(),
  name: z.string().max(80).optional(),
});
export type DrumTrack = z.infer<typeof DrumTrackSchema>;

const toVelocities = (row: string | undefined, steps: number) =>
  [...(row ?? ".".repeat(steps))].map((c) => (c === "X" ? 1 : c === "x" ? 0.7 : c === "g" ? 0.25 : 0));

export function makeDrumTrack(opts: { style: DrumStyle; bpm: number; bars?: number; song?: { id: string; title: string }; source?: string }): DrumTrack {
  const p = PATTERNS[opts.style];
  const steps = p.beats * p.stepsPerBeat;
  return {
    style: opts.style,
    bpm: Math.round(Math.min(240, Math.max(40, opts.bpm))),
    beats_per_bar: p.beats,
    steps_per_beat: p.stepsPerBeat,
    bars: Math.min(64, Math.max(1, opts.bars ?? 8)),
    fill_every: 4,
    tracks: {
      kick: toVelocities(p.kick, steps),
      snare: toVelocities(p.snare, steps),
      hat: toVelocities(p.hat, steps),
      open_hat: toVelocities(p.open_hat, steps),
      crash: toVelocities(p.crash, steps),
      fill: toVelocities(p.fill, steps),
    },
    song: opts.song,
    source: opts.source,
  };
}

// ---------- saved patterns ----------

export function savePattern(db: DB, name: string, raw: unknown, songId?: string | null): number {
  const track = DrumTrackSchema.parse(raw);
  const steps = track.beats_per_bar * track.steps_per_beat;
  for (const [piece, row] of Object.entries(track.tracks)) {
    if (row.length !== steps) throw new Error(`${piece} has ${row.length} steps; expected ${steps}`);
  }
  const info = db
    .prepare("INSERT INTO drum_patterns (name, song_id, track, created_at) VALUES (?, ?, ?, ?)")
    .run(name.slice(0, 80), songId ?? null, JSON.stringify({ ...track, name }), new Date().toISOString());
  return Number(info.lastInsertRowid);
}

export function listPatterns(db: DB) {
  return db
    .prepare("SELECT id, name, song_id, track, created_at FROM drum_patterns ORDER BY created_at DESC")
    .all()
    .map((r) => ({ id: Number(r.id), name: String(r.name), song_id: r.song_id == null ? null : String(r.song_id), created_at: String(r.created_at), track: JSON.parse(String(r.track)) as DrumTrack }));
}

/** The newest saved pattern for a song, if the band has made one. */
export function patternForSong(db: DB, songId: string): DrumTrack | undefined {
  const row = db.prepare("SELECT track FROM drum_patterns WHERE song_id = ? ORDER BY created_at DESC LIMIT 1").get(songId);
  return row ? (JSON.parse(String(row.track)) as DrumTrack) : undefined;
}

/** A loop for a songbook song with no model involved: the band's saved pattern, else the song's own groove and tempo. */
export function drumsForSong(db: DB, song: { id: string; title: string; groove: string; tempo_bpm: number }): { track: DrumTrack; source: string } {
  const saved = patternForSong(db, song.id);
  if (saved) return { track: saved, source: `the band's saved pattern "${saved.name ?? song.title}"` };
  const bpm = song.tempo_bpm > 0 ? song.tempo_bpm : 100;
  const track = makeDrumTrack({ style: styleFor(song.groove), bpm, song: { id: song.id, title: song.title } });
  return { track, source: song.tempo_bpm > 0 ? "the songbook's groove and tempo" : "the songbook's groove; no tempo on file, so it starts at 100 BPM" };
}

export function deletePattern(db: DB, id: number): boolean {
  return Number(db.prepare("DELETE FROM drum_patterns WHERE id = ?").run(id).changes) > 0;
}
