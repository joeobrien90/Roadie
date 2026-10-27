// Builds the database from the seed folder: chart files plus show history.
// Run with `npm run seed`. Safe to re-run; it starts from an empty database.

import { readdirSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { openDb, type DB } from "./db.ts";
import { ingestChart, parseChart } from "./ingest.ts";
import { config } from "./config.ts";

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
