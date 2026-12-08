import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type DB = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS songs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  key TEXT NOT NULL,
  tempo_bpm INTEGER NOT NULL,
  time_signature TEXT NOT NULL DEFAULT '4/4',
  duration_min REAL NOT NULL,
  lead_vocal TEXT NOT NULL,
  groove TEXT NOT NULL,
  energy INTEGER NOT NULL,
  jam_vehicle INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ready',
  tags TEXT NOT NULL DEFAULT '[]',
  source_file TEXT
);

CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  song_id TEXT NOT NULL,
  section TEXT NOT NULL,
  text TEXT NOT NULL,
  source_file TEXT NOT NULL,
  embedding TEXT
);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  title, section, text, chunk_id UNINDEXED, tokenize = 'porter unicode61'
);

CREATE TABLE IF NOT EXISTS lyrics (
  song_id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  rights TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  venue TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS show_songs (
  show_id INTEGER NOT NULL,
  position INTEGER NOT NULL,
  set_number INTEGER NOT NULL,
  song_id TEXT NOT NULL,
  segue_into_next INTEGER NOT NULL DEFAULT 0,
  jam_minutes REAL,
  PRIMARY KEY (show_id, position)
);

CREATE TABLE IF NOT EXISTS setlists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  venue TEXT,
  gig_date TEXT,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS uploads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  song_id TEXT,
  status TEXT NOT NULL,
  reasons TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pending_actions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS traces (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  started_at TEXT NOT NULL,
  user_message TEXT NOT NULL,
  final_text TEXT,
  total_ms INTEGER,
  total_cost REAL,
  body TEXT NOT NULL
);

-- Who this database is for: app name, slogan and band (src/site.ts).
CREATE TABLE IF NOT EXISTS site (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drum_patterns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  song_id TEXT,
  track TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Listening club (src/club.ts): the newest post is the album of the week.
CREATE TABLE IF NOT EXISTS album_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  source TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  posted_by_email TEXT NOT NULL,
  posted_by_name TEXT NOT NULL,
  posted_at TEXT NOT NULL
);

-- Practice poll (src/practice.ts): proposed jam dates and who's in. One vote per
-- person per date, by the primary key.
CREATE TABLE IF NOT EXISTS jam_dates (
  date TEXT PRIMARY KEY,
  proposed_by_email TEXT NOT NULL,
  proposed_by_name TEXT NOT NULL,
  proposed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jam_votes (
  date TEXT NOT NULL REFERENCES jam_dates(date) ON DELETE CASCADE,
  voter_email TEXT NOT NULL,
  voter_name TEXT NOT NULL,
  voted_at TEXT NOT NULL,
  PRIMARY KEY (date, voter_email)
);
-- Who may sign in to a band site, beyond ALLOWED_EMAILS (src/members.ts).
-- 'pending' is someone who signed in, wasn't on the list, and asked to join.
CREATE TABLE IF NOT EXISTS site_members (
  email TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved')),
  asked_at TEXT NOT NULL,
  approved_at TEXT
);
`;

// Columns added after the first release. openDb() adds any that are missing, so
// an existing roadie.db upgrades in place instead of needing a reseed.
const MIGRATIONS: { table: string; column: string; ddl: string }[] = [
  { table: "songs", column: "rating", ddl: "ALTER TABLE songs ADD COLUMN rating INTEGER" },
  { table: "songs", column: "genre", ddl: "ALTER TABLE songs ADD COLUMN genre TEXT NOT NULL DEFAULT ''" },
  { table: "setlists", column: "played_show_id", ddl: "ALTER TABLE setlists ADD COLUMN played_show_id INTEGER" },
];

export function openDb(path: string): DB {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA);
  for (const m of MIGRATIONS) {
    const columns = db.prepare(`PRAGMA table_info(${m.table})`).all().map((c) => String(c.name));
    if (!columns.includes(m.column)) db.exec(m.ddl);
  }
  return db;
}

export interface Song {
  id: string;
  title: string;
  artist: string;
  key: string;
  tempo_bpm: number;
  time_signature: string;
  duration_min: number;
  lead_vocal: string;
  groove: string;
  energy: number;
  jam_vehicle: boolean;
  status: "ready" | "learning" | "shelved";
  tags: string[];
  /** The band's own 1-5 rating; null until someone rates it. */
  rating: number | null;
  genre: string;
}

type Row = Record<string, unknown>;

export function rowToSong(row: Row): Song {
  return {
    id: String(row.id),
    title: String(row.title),
    artist: String(row.artist),
    key: String(row.key),
    tempo_bpm: Number(row.tempo_bpm),
    time_signature: String(row.time_signature),
    duration_min: Number(row.duration_min),
    lead_vocal: String(row.lead_vocal),
    groove: String(row.groove),
    energy: Number(row.energy),
    jam_vehicle: Boolean(row.jam_vehicle),
    status: String(row.status) as Song["status"],
    tags: JSON.parse(String(row.tags)),
    rating: row.rating == null ? null : Number(row.rating),
    genre: String(row.genre ?? ""),
  };
}

export function allSongs(db: DB): Song[] {
  return db.prepare("SELECT * FROM songs ORDER BY title").all().map(rowToSong);
}

export function getSongById(db: DB, id: string): Song | undefined {
  const row = db.prepare("SELECT * FROM songs WHERE id = ?").get(id);
  return row ? rowToSong(row) : undefined;
}

const normalize = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

/** Resolve a loosely typed song name ("tenn jed", "Scarlet") to a library song. */
export function resolveSong(db: DB, name: string): Song | undefined {
  const songs = allSongs(db);
  const q = normalize(name);
  if (!q) return undefined;
  const exact = songs.find((s) => s.id === name || normalize(s.title) === q);
  if (exact) return exact;
  const contains = songs.find((s) => normalize(s.title).includes(q) || q.includes(normalize(s.title)));
  if (contains) return contains;
  // Token overlap as a last resort; require more than half the query tokens to match
  // (exactly half lets "Sugar Magnolia" match "Sugaree").
  // Tokens under 3 letters ("to", the "s" in "Franklin's") would prefix-match almost anything.
  const meaningful = (s: string) => s.split(" ").filter((t) => t.length >= 3);
  const qTokens = meaningful(q);
  if (!qTokens.length) return undefined;
  let best: { song: Song; score: number } | undefined;
  for (const song of songs) {
    const tTokens = meaningful(normalize(song.title));
    const hits = qTokens.filter((t) => tTokens.some((tt) => tt.startsWith(t) || t.startsWith(tt))).length;
    const score = hits / qTokens.length;
    if (score > 0.5 && (!best || score > best.score)) best = { song, score };
  }
  return best?.song;
}

export interface PlayedSong {
  show_id: number;
  date: string;
  venue: string;
  set_number: number;
  position: number;
  song_id: string;
  segue_into_next: boolean;
  jam_minutes: number | null;
}

export function playsForSong(db: DB, songId: string): PlayedSong[] {
  return db
    .prepare(
      `SELECT ss.*, s.date, s.venue FROM show_songs ss JOIN shows s ON s.id = ss.show_id
       WHERE ss.song_id = ? ORDER BY s.date DESC`,
    )
    .all(songId)
    .map(toPlayed);
}

export function recentShows(db: DB, opts: { venue?: string; limit?: number } = {}) {
  const shows = opts.venue
    ? db.prepare("SELECT * FROM shows WHERE lower(venue) = lower(?) ORDER BY date DESC LIMIT ?").all(opts.venue, opts.limit ?? 10)
    : db.prepare("SELECT * FROM shows ORDER BY date DESC LIMIT ?").all(opts.limit ?? 10);
  return shows.map((show) => ({
    id: Number(show.id),
    date: String(show.date),
    venue: String(show.venue),
    notes: String(show.notes),
    songs: db
      .prepare(
        `SELECT ss.*, s.date, s.venue FROM show_songs ss JOIN shows s ON s.id = ss.show_id
         WHERE ss.show_id = ? ORDER BY ss.position`,
      )
      .all(Number(show.id))
      .map(toPlayed),
  }));
}

function toPlayed(row: Row): PlayedSong {
  return {
    show_id: Number(row.show_id),
    date: String(row.date),
    venue: String(row.venue),
    set_number: Number(row.set_number),
    position: Number(row.position),
    song_id: String(row.song_id),
    segue_into_next: Boolean(row.segue_into_next),
    jam_minutes: row.jam_minutes == null ? null : Number(row.jam_minutes),
  };
}

/** Segue pairs the band has actually played, with counts. Used by the planner. */
export function knownSegues(db: DB): { from: string; to: string; count: number }[] {
  return db
    .prepare(
      `SELECT a.song_id AS "from", b.song_id AS "to", count(*) AS count
       FROM show_songs a JOIN show_songs b ON a.show_id = b.show_id AND b.position = a.position + 1
       WHERE a.segue_into_next = 1 GROUP BY a.song_id, b.song_id ORDER BY count DESC`,
    )
    .all()
    .map((r) => ({ from: String(r.from), to: String(r.to), count: Number(r.count) }));
}
