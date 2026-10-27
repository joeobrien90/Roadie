// Gigs: a saved setlist is an upcoming gig (a name, maybe a venue and date);
// a show is a gig that was played. Marking a setlist as played logs it as a
// show, so "don't repeat the last show at this bar" sees it from then on.
//
// These functions are the band's own edits from the UI. The agent never calls
// them directly: its writes go through pending actions (actions.ts) and land
// here only after someone clicks Confirm.

import { z } from "zod";
import type { DB } from "./db.ts";
import { getSongById, recentShows } from "./db.ts";
import { SetlistDraftSchema } from "./setlist/validator.ts";

const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD");

export const SetlistInput = z.object({
  name: z.string().trim().min(1, "give the setlist a name").max(120),
  venue: z.preprocess(blankToUndefined, z.string().trim().max(120).optional()),
  gig_date: z.preprocess(blankToUndefined, IsoDate.optional()),
  setlist: SetlistDraftSchema,
});
export type SetlistInput = z.infer<typeof SetlistInput>;

export const SetlistDetails = SetlistInput.pick({ name: true, venue: true, gig_date: true });

export const ShowInput = z.object({
  date: IsoDate,
  venue: z.string().trim().min(1, "which venue?").max(120),
  notes: z.string().max(2000).default(""),
  sets: z
    .array(
      z.object({
        songs: z.array(z.object({ song_id: z.string(), segue_into_next: z.boolean().default(false), jam_minutes: z.number().nullable().optional() })).min(1),
      }),
    )
    .min(1)
    .max(4),
});
export type ShowInput = z.infer<typeof ShowInput>;

export const PlayedInput = z.object({
  date: IsoDate,
  venue: z.string().trim().min(1, "which venue?").max(120),
  notes: z.string().max(2000).default(""),
});

function checkSongs(db: DB, sets: { songs: { song_id: string }[] }[]) {
  const unknown = sets.flatMap((s) => s.songs).filter((s) => !getSongById(db, s.song_id));
  if (unknown.length) throw new Error(`Unknown songs: ${unknown.map((s) => s.song_id).join(", ")}`);
}

function inTransaction<T>(db: DB, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function insertSetlist(db: DB, raw: unknown): number {
  const p = SetlistInput.parse(raw);
  checkSongs(db, p.setlist.sets);
  return Number(
    db
      .prepare("INSERT INTO setlists (name, venue, gig_date, body, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(p.name, p.venue ?? null, p.gig_date ?? null, JSON.stringify(p.setlist), new Date().toISOString()).lastInsertRowid,
  );
}

/** Writes a played show and its songs. Callers wrap it in a transaction. */
export function insertShow(db: DB, raw: unknown): { id: number; songs: number } {
  const p = ShowInput.parse(raw);
  checkSongs(db, p.sets);
  const id = Number(db.prepare("INSERT INTO shows (date, venue, notes) VALUES (?, ?, ?)").run(p.date, p.venue, p.notes).lastInsertRowid);
  let position = 0;
  const add = db.prepare("INSERT INTO show_songs (show_id, position, set_number, song_id, segue_into_next, jam_minutes) VALUES (?, ?, ?, ?, ?, ?)");
  p.sets.forEach((set, i) => set.songs.forEach((s) => add.run(id, ++position, i + 1, s.song_id, s.segue_into_next ? 1 : 0, s.jam_minutes ?? null)));
  return { id, songs: position };
}

export function updateSetlistDetails(db: DB, id: number, raw: unknown): boolean {
  const p = SetlistDetails.parse(raw);
  return Number(db.prepare("UPDATE setlists SET name = ?, venue = ?, gig_date = ? WHERE id = ? AND played_show_id IS NULL").run(p.name, p.venue ?? null, p.gig_date ?? null, id).changes) > 0;
}

export function deleteSetlist(db: DB, id: number): boolean {
  return Number(db.prepare("DELETE FROM setlists WHERE id = ? AND played_show_id IS NULL").run(id).changes) > 0;
}

/** The band played this setlist: log it as a show, with their notes, and move it to "played". */
export function markSetlistPlayed(db: DB, id: number, raw: unknown): { show_id: number; songs: number } {
  const p = PlayedInput.parse(raw);
  const row = db.prepare("SELECT body, played_show_id FROM setlists WHERE id = ?").get(id);
  if (!row) throw new Error("No such setlist.");
  if (row.played_show_id != null) throw new Error("That setlist is already marked as played.");
  const body = SetlistDraftSchema.parse(JSON.parse(String(row.body)));
  return inTransaction(db, () => {
    const show = insertShow(db, { ...p, sets: body.sets });
    db.prepare("UPDATE setlists SET played_show_id = ? WHERE id = ?").run(show.id, id);
    return { show_id: show.id, songs: show.songs };
  });
}

export function updateShowNotes(db: DB, id: number, notes: unknown): boolean {
  const text = z.string().max(2000).parse(notes ?? "");
  return Number(db.prepare("UPDATE shows SET notes = ? WHERE id = ?").run(text, id).changes) > 0;
}

/** Upcoming gigs (saved setlists not yet played), soonest first, undated last; then gigs played, newest first. */
export function listGigs(db: DB) {
  const upcoming = db
    .prepare("SELECT * FROM setlists WHERE played_show_id IS NULL ORDER BY gig_date IS NULL, gig_date, created_at DESC")
    .all()
    .map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      venue: r.venue == null ? null : String(r.venue),
      gig_date: r.gig_date == null ? null : String(r.gig_date),
      created_at: String(r.created_at),
      setlist: SetlistDraftSchema.parse(JSON.parse(String(r.body))),
    }));
  const fromSetlist = new Map(
    db.prepare("SELECT played_show_id, name FROM setlists WHERE played_show_id IS NOT NULL").all().map((r) => [Number(r.played_show_id), String(r.name)]),
  );
  const played = recentShows(db, { limit: 200 }).map((s) => ({ ...s, setlist_name: fromSetlist.get(s.id) ?? null }));
  return { upcoming, played };
}
