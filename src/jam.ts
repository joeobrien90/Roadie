// Jam mode: everything the band needs on stage for one saved setlist, in a
// single read. No model is involved: charts come from the songbook, lyrics
// only from the lyrics table (public domain and band originals), and anything
// else is a search link the band opens themselves.

import type { DB, Song } from "./db.ts";
import { getSongById } from "./db.ts";
import { drumsForSong, type DrumTrack } from "./drums.ts";
import { SetlistDraftSchema } from "./setlist/validator.ts";

export interface JamSong {
  song_id: string;
  segue_into_next: boolean;
  song: Song | null;
  /** Chart sections in the order they were written (Arrangement, Chords, Band notes, ...). */
  sections: { heading: string; text: string }[];
  lyrics: { text: string; rights: string } | null;
  links: { chords: string; lyrics: string };
  drums: { track: DrumTrack; source: string } | null;
}

export interface JamSheet {
  id: number;
  name: string;
  venue: string | null;
  gig_date: string | null;
  played: boolean;
  sets: JamSong[][];
}

const query = (song: Song | null, id: string) =>
  encodeURIComponent([song?.title ?? id, song && !["Traditional", "Unknown"].includes(song.artist) ? song.artist : ""].filter(Boolean).join(" "));

export function searchLinks(song: Song | null, id: string) {
  const q = query(song, id);
  return {
    chords: `https://www.ultimate-guitar.com/search.php?search_type=title&value=${q}`,
    lyrics: `https://www.google.com/search?q=${q}%20lyrics`,
  };
}

/**
 * One song's sheet: chart sections, lyrics on file, search links and its drum loop.
 * Jam mode shows one per setlist slot; chat and the songbook open one on its own.
 */
export function songSheet(db: DB, songId: string, segue = false): JamSong {
  const song = getSongById(db, songId) ?? null;
  const lyrics = song ? db.prepare("SELECT text, rights FROM lyrics WHERE song_id = ?").get(song.id) : undefined;
  return {
    song_id: songId,
    segue_into_next: segue,
    song,
    sections: song
      ? db.prepare("SELECT section, text FROM chunks WHERE song_id = ? AND section != 'Summary' ORDER BY id").all(song.id).map((r) => ({ heading: String(r.section), text: String(r.text) }))
      : [],
    lyrics: lyrics ? { text: String(lyrics.text), rights: String(lyrics.rights) } : null,
    links: searchLinks(song, songId),
    drums: song ? drumsForSong(db, song) : null,
  };
}

export function jamSheet(db: DB, setlistId: number): JamSheet | undefined {
  const row = db.prepare("SELECT * FROM setlists WHERE id = ?").get(setlistId);
  if (!row) return undefined;
  const body = SetlistDraftSchema.parse(JSON.parse(String(row.body)));
  return {
    id: Number(row.id),
    name: String(row.name),
    venue: row.venue == null ? null : String(row.venue),
    gig_date: row.gig_date == null ? null : String(row.gig_date),
    played: row.played_show_id != null,
    sets: body.sets.map((set) => set.songs.map((s) => songSheet(db, s.song_id, Boolean(s.segue_into_next)))),
  };
}
