// Deterministic setlist checker. The LLM proposes, this code disposes:
// hard rules must pass before a setlist is shown as valid; soft rules lower
// the score and are reported to the band as suggestions.

import { z } from "zod";
import type { Song } from "../db.ts";
import { keyRelation } from "../music.ts";

export const SetlistRequestSchema = z.object({
  venue: z.string().optional(),
  gig_date: z.string().optional(),
  sets: z.number().int().min(1).max(3),
  minutes_per_set: z.number().int().min(15).max(120),
  must_include: z.array(z.string()).optional(),
  exclude: z.array(z.string()).optional(),
  avoid_repeats_from_last_n_shows_at_venue: z.number().int().min(0).max(5).optional(),
  end_set1_with_jam_vehicle: z.boolean().optional(),
  notes: z.string().optional(),
});
export type SetlistRequest = z.infer<typeof SetlistRequestSchema>;

export const SetlistDraftSchema = z.object({
  sets: z.array(
    z.object({
      songs: z.array(z.object({ song_id: z.string(), segue_into_next: z.boolean().default(false) })),
    }),
  ),
  rationale: z.string().default(""),
});
export type SetlistDraft = z.infer<typeof SetlistDraftSchema>;

export interface Violation {
  rule: string;
  severity: "hard" | "soft";
  message: string;
}

export interface ValidationReport {
  valid: boolean;
  score: number;
  violations: Violation[];
  set_minutes: number[];
}

export interface ValidationContext {
  songs: Map<string, Song>;
  /** Song ids played in the last N shows at this venue. */
  recentAtVenue: Set<string>;
}

export function setTolerance(minutes: number): number {
  return Math.max(5, Math.round(minutes * 0.1));
}

export function validateSetlist(draft: SetlistDraft, req: SetlistRequest, ctx: ValidationContext): ValidationReport {
  const v: Violation[] = [];
  const hard = (rule: string, message: string) => v.push({ rule, severity: "hard", message });
  const soft = (rule: string, message: string) => v.push({ rule, severity: "soft", message });
  const name = (id: string) => ctx.songs.get(id)?.title ?? id;

  if (draft.sets.length !== req.sets) hard("set_count", `Asked for ${req.sets} set(s) but got ${draft.sets.length}.`);

  const seen = new Set<string>();
  const setMinutes: number[] = [];
  const tolerance = setTolerance(req.minutes_per_set);

  draft.sets.forEach((set, i) => {
    const label = `Set ${i + 1}`;
    let minutes = 0;
    set.songs.forEach((entry, j) => {
      const song = ctx.songs.get(entry.song_id);
      if (!song) return hard("unknown_song", `${label}: "${entry.song_id}" is not in the library.`);
      minutes += song.duration_min;
      if (song.status !== "ready") hard("not_ready", `${label}: ${song.title} is marked "${song.status}", not ready to gig.`);
      if (seen.has(song.id)) hard("duplicate", `${song.title} appears more than once.`);
      seen.add(song.id);
      if (ctx.recentAtVenue.has(song.id)) hard("recent_repeat", `${song.title} was played at ${req.venue} recently.`);

      const next = set.songs[j + 1] && ctx.songs.get(set.songs[j + 1].song_id);
      if (next) {
        const { relation } = keyRelation(song.key, next.key);
        if (relation === "jump") soft("key_jump", `${label}: ${song.title} (${song.key}) to ${next.title} (${next.key}) is a big key jump.`);
        if (entry.segue_into_next && relation === "jump") soft("segue_key_clash", `${label}: segue ${song.title} > ${next.title} crosses distant keys.`);
      } else if (entry.segue_into_next) {
        soft("segue_out_of_set", `${label}: the last song can't segue into the set break.`);
      }
    });
    setMinutes.push(minutes);
    if (Math.abs(minutes - req.minutes_per_set) > tolerance) {
      hard("set_length", `${label} runs ${minutes} min; target is ${req.minutes_per_set} ± ${tolerance} min.`);
    }

    const songs = set.songs.map((e) => ctx.songs.get(e.song_id)).filter((s): s is Song => Boolean(s));
    if (songs[0] && songs[0].energy < 4) soft("weak_opener", `${label} opens with ${songs[0].title}, which is low energy.`);
    let streak = 1;
    for (let j = 1; j < songs.length; j++) {
      const singer = songs[j].lead_vocal;
      const shared = singer === songs[j - 1].lead_vocal && !["Everyone", "Instrumental"].includes(singer);
      streak = shared ? streak + 1 : 1;
      if (streak === 3) soft("singer_streak", `${label}: ${singer} sings three in a row.`);
      if (songs[j].energy <= 2 && songs[j - 1].energy <= 2) soft("energy_sag", `${label}: two slow songs back to back (${songs[j - 1].title}, ${songs[j].title}).`);
    }
  });

  for (const want of req.must_include ?? []) {
    if (!seen.has(want)) hard("missing_request", `Requested song ${name(want)} is missing.`);
  }
  for (const banned of req.exclude ?? []) {
    if (seen.has(banned)) hard("excluded", `${name(banned)} was excluded but appears.`);
  }
  if (req.end_set1_with_jam_vehicle && draft.sets[0]) {
    const last = draft.sets[0].songs.at(-1);
    const song = last && ctx.songs.get(last.song_id);
    if (!song?.jam_vehicle) hard("set1_closer", `Set 1 should end on a jam vehicle; it ends on ${song?.title ?? "nothing"}.`);
  }

  const hardCount = v.filter((x) => x.severity === "hard").length;
  const softCount = v.length - hardCount;
  return {
    valid: hardCount === 0,
    score: hardCount ? 0 : Math.max(0, 100 - softCount * 10),
    violations: v,
    set_minutes: setMinutes,
  };
}
