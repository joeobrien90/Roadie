// Builds the database from the seed folder: chart files plus show history.
// Run with `npm run seed`. Safe to re-run; it starts from an empty database.

import { readdirSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { openDb, type DB } from "./db.ts";
import { ingestChart, parseChart } from "./ingest.ts";
import { config } from "./config.ts";
import { insertSetlist } from "./gigs.ts";
import { proposeDate, voteFor } from "./practice.ts";

interface SeedShow {
  date: string;
  venue: string;
  notes: string;
  sets: string[][];
  jams?: Record<string, number>;
}

export function seedDatabase(db: DB, seedDir = config.seedDir): { songs: number; shows: number } {
  const songDir = join(seedDir, "songs");
  const files = readdirSync(songDir).filter((f) => f.endsWith(".md")).sort();
  for (const file of files) {
    const result = ingestChart(db, file, readFileSync(join(songDir, file), "utf8"));
    if (result.status !== "indexed") throw new Error(`Seed chart ${file} was ${result.status}: ${result.reasons.join("; ")}`);
  }

  const shows: SeedShow[] = JSON.parse(readFileSync(join(seedDir, "shows.json"), "utf8"));
  for (const show of shows) {
    const info = db.prepare("INSERT INTO shows (date, venue, notes) VALUES (?, ?, ?)").run(show.date, show.venue, show.notes);
    const showId = Number(info.lastInsertRowid);
    let position = 0;
    show.sets.forEach((set, setIdx) => {
      for (const entry of set) {
        const segue = entry.endsWith(">");
        const songId = segue ? entry.slice(0, -1) : entry;
        position += 1;
        db.prepare(
          "INSERT INTO show_songs (show_id, position, set_number, song_id, segue_into_next, jam_minutes) VALUES (?, ?, ?, ?, ?, ?)",
        ).run(showId, position, setIdx + 1, songId, segue ? 1 : 0, show.jams?.[songId] ?? null);
      }
    });
  }
  return { songs: files.length, shows: shows.length };
}

/**
 * Fills genre/rating for seed songs in a database created before those columns
 * existed. Only touches songs where both are still empty, so band edits win.
 */
export function backfillFromSeed(db: DB, seedDir = config.seedDir): number {
  const songDir = join(seedDir, "songs");
  if (!existsSync(songDir)) return 0;
  let updated = 0;
  for (const file of readdirSync(songDir).filter((f) => f.endsWith(".md"))) {
    const { meta } = parseChart(readFileSync(join(songDir, file), "utf8"));
    if (!meta.id || (!meta.genre && !meta.rating)) continue;
    const info = db
      .prepare("UPDATE songs SET genre = ?, rating = ? WHERE id = ? AND genre = '' AND rating IS NULL")
      .run(String(meta.genre ?? ""), Number(meta.rating) || null, String(meta.id));
    updated += Number(info.changes);
  }
  return updated;
}

/**
 * The visitor demo's one upcoming gig, so Gigs > "Coming up" has something on it
 * and its JAM MODE button is there to try. Dated the next Friday at least two
 * days out, so it's always ahead. Only the demo gets it: tests and evals start
 * with no upcoming gigs.
 */
export function addDemoGig(db: DB, today = new Date()): number {
  const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 2));
  day.setUTCDate(day.getUTCDate() + ((5 - day.getUTCDay() + 7) % 7));
  const set = (ids: string[]) => ({ songs: ids.map((id) => ({ song_id: id.replace(/>$/, ""), segue_into_next: id.endsWith(">") })) });
  return insertSetlist(db, {
    name: "Friday at The Dock",
    venue: "The Dock Brewery",
    gig_date: day.toISOString().slice(0, 10),
    setlist: {
      sets: [
        set(["jack-straw", "brown-eyed-women", "sugaree", "deal", "shady-grove", "scarlet-begonias>", "fire-on-the-mountain"]),
        set(["feel-like-a-stranger", "cissy-strut", "peggy-o", "dear-prudence", "eyes-of-the-world>", "going-down-the-road", "casey-jones"]),
      ],
      rationale: "Open bright, jam into set break with Scarlet > Fire, and close on a singalong.",
    },
  });
}

/**
 * The demo's listening club and practice poll, so both pages have something on
 * them: five weeks of album picks, and jam days ahead with the band's thumbs up.
 * The 6th and 8th are both busy and two days apart, so only the 6th glows; the
 * 17th glows on its own. Dates are counted from today, so they're always ahead.
 */
export function addDemoClubAndPoll(db: DB, today = new Date()): void {
  const day = (offset: number) => {
    const d = new Date(today);
    d.setDate(d.getDate() + offset);
    return d;
  };
  const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const band = ["Dana", "Sam", "Priya", "Marcus", "Theo"].map((name) => ({ name, email: `${name.toLowerCase()}@pigeons.demo` }));
  const [dana, sam, priya, marcus, theo] = band;
  const search = (q: string) => `https://open.spotify.com/search/${encodeURIComponent(q)}`;
  const picks: [typeof dana, number, string, string, string][] = [
    [theo, -29, "Waiting for Columbus", "Little Feat", "Listen to the groove on Dixie Chicken before we try it slower."],
    [marcus, -22, "It Still Moves", "My Morning Jacket", "One Big Holiday is the encore. Learn the riff."],
    [dana, -15, "Workingman's Dead", "Grateful Dead", "Cumberland Blues harmonies: who takes the high part?"],
    [priya, -8, "Doolittle", "Pixies", "Where Is My Mind and Here Comes Your Man for the Lantern Room."],
    [sam, -1, "Crooked Rain, Crooked Rain", "Pavement", "That Cut Your Hair guitar tone. Also Range Life, we're still learning it."],
  ];
  const post = db.prepare(
    "INSERT INTO album_posts (url, title, artist, image_url, source, note, posted_by_email, posted_by_name, posted_at) VALUES (?, ?, ?, NULL, 'Spotify', ?, ?, ?, ?)",
  );
  for (const [who, offset, title, artist, note] of picks) post.run(search(`${title} ${artist}`), title, artist, note, who.email, who.name, day(offset).toISOString());

  const days: [number, typeof band][] = [
    [6, [sam, dana, priya, marcus, theo]],
    [8, [dana, priya, marcus, theo]],
    [13, [marcus, theo]],
    [17, [priya, sam, dana, theo]],
    [24, [theo]],
  ];
  for (const [offset, people] of days) {
    const [proposer, ...rest] = people;
    proposeDate(db, proposer, isoDay(day(offset)), today);
    for (const who of rest) voteFor(db, who, isoDay(day(offset)), today);
  }
}

/** A fresh, fully seeded in-memory database. Tests and evals use one per case for isolation. */
export function seededMemoryDb(): DB {
  const db = openDb(":memory:");
  seedDatabase(db);
  return db;
}

if (import.meta.main) {
  if (existsSync(config.dbPath)) rmSync(config.dbPath);
  for (const suffix of ["-wal", "-shm"]) if (existsSync(config.dbPath + suffix)) rmSync(config.dbPath + suffix);
  const db = openDb(config.dbPath);
  const counts = seedDatabase(db);
  console.log(`Seeded ${counts.songs} songs and ${counts.shows} shows into ${config.dbPath}`);
}
