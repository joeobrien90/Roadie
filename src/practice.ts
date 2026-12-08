// Practice poll: anyone signed in proposes jam dates on the calendar, and the
// others give a thumbs up if they can make it. One thumbs up per person per day
// (the jam_votes primary key), and proposing a day counts as yours.
//
// Heat: a day with more than three thumbs up glows. When several glowing days
// fall within five days of each other, only the most popular of them glows
// (ties go to the earlier day), so the calendar points at one answer per week.

import type { DB } from "./db.ts";
import type { User } from "./access.ts";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const HOT_AT = 4; // "more than three"
const NEAR_DAYS = 5;

export interface PollDay {
  date: string;
  proposed_by_name: string;
  voters: string[];
  count: number;
  /** Whether the person asking already gave it a thumbs up. */
  mine: boolean;
  /** 0 for no glow; otherwise how hot, up to 1. */
  heat: number;
}

const todayIso = (now = new Date()) => new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const dayNumber = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86_400_000;

function checkDate(date: string, now: Date) {
  if (!ISO_DATE.test(date) || Number.isNaN(dayNumber(date))) throw new Error("That isn't a date.");
  if (date < todayIso(now)) throw new Error("That day's already gone. Pick one from today on.");
  if (dayNumber(date) - dayNumber(todayIso(now)) > 366) throw new Error("That's more than a year out.");
}

/** Puts a day up for a jam, with the proposer's own thumbs up. Proposing a day that's already up just adds yours. */
export function proposeDate(db: DB, user: User, date: string, now = new Date()): void {
  checkDate(date, now);
  const at = now.toISOString();
  db.prepare("INSERT OR IGNORE INTO jam_dates (date, proposed_by_email, proposed_by_name, proposed_at) VALUES (?, ?, ?, ?)").run(date, user.email, user.name, at);
  db.prepare("INSERT OR IGNORE INTO jam_votes (date, voter_email, voter_name, voted_at) VALUES (?, ?, ?, ?)").run(date, user.email, user.name, at);
}

/** One thumbs up per person per day. */
export function voteFor(db: DB, user: User, date: string, now = new Date()): void {
  checkDate(date, now);
  if (!db.prepare("SELECT 1 FROM jam_dates WHERE date = ?").get(date)) throw new Error("Nobody's proposed that day yet. Propose it instead.");
  const added = db.prepare("INSERT OR IGNORE INTO jam_votes (date, voter_email, voter_name, voted_at) VALUES (?, ?, ?, ?)").run(date, user.email, user.name, now.toISOString());
  if (Number(added.changes) === 0) throw new Error("You're already in for that day.");
}

/** Which days glow, and how much (see the top of this file). */
export function heatOf(days: { date: string; count: number }[]): Map<string, number> {
  const hot = days.filter((d) => d.count >= HOT_AT).sort((a, b) => b.count - a.count || a.date.localeCompare(b.date));
  const picked: typeof hot = [];
  for (const day of hot) {
    if (picked.some((p) => Math.abs(dayNumber(p.date) - dayNumber(day.date)) <= NEAR_DAYS)) continue;
    picked.push(day);
  }
  return new Map(picked.map((d) => [d.date, Math.min(1, 0.5 + 0.15 * (d.count - HOT_AT))]));
}

/** Every proposed day from `from` on (by default, the last month and everything ahead), with who's in. */
export function listPoll(db: DB, user: User, from = todayIso(new Date(Date.now() - 31 * 86_400_000))): PollDay[] {
  const rows = db
    .prepare(
      `SELECT d.date, d.proposed_by_name, v.voter_name, v.voter_email
       FROM jam_dates d LEFT JOIN jam_votes v ON v.date = d.date
       WHERE d.date >= ? ORDER BY d.date, v.voted_at`,
    )
    .all(from);
  const days = new Map<string, PollDay>();
  for (const r of rows) {
    const date = String(r.date);
    const day = days.get(date) ?? { date, proposed_by_name: String(r.proposed_by_name), voters: [], count: 0, mine: false, heat: 0 };
    if (r.voter_name != null) {
      day.voters.push(String(r.voter_name));
      day.count++;
      if (String(r.voter_email) === user.email) day.mine = true;
    }
    days.set(date, day);
  }
  const list = [...days.values()];
  const heat = heatOf(list);
  for (const day of list) day.heat = heat.get(day.date) ?? 0;
  return list;
}
