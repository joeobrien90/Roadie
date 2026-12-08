// Who may sign in to a band site. ALLOWED_EMAILS (set in Cloud Run) is the fixed
// list; everyone else is kept here, in the band's own database, so the admin can
// let bandmates in from the This site page instead of editing the service.
//
// Someone who signs in and isn't on either list is saved as 'pending'. The admin
// approves them (or turns them down, which just deletes the request) and they
// sign in again.

import type { DB } from "./db.ts";

export interface Member {
  email: string;
  name: string;
  status: "pending" | "approved";
  asked_at: string;
  approved_at: string | null;
}

/** Enough to stop a stranger flooding the list with requests. */
const MAX_PENDING = 50;

const clean = (email: string) => email.trim().toLowerCase();
export const looksLikeEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

export function isApprovedMember(db: DB, email: string): boolean {
  return !!db.prepare("SELECT 1 FROM site_members WHERE email = ? AND status = 'approved'").get(clean(email));
}

/** Records a request to join. Returns false when the list of waiting requests is full. */
export function askToJoin(db: DB, who: { email: string; name: string }, now = new Date()): boolean {
  const email = clean(who.email);
  const existing = db.prepare("SELECT status FROM site_members WHERE email = ?").get(email) as { status: string } | undefined;
  if (existing) return true;
  const waiting = (db.prepare("SELECT count(*) AS n FROM site_members WHERE status = 'pending'").get() as { n: number }).n;
  if (waiting >= MAX_PENDING) return false;
  db.prepare("INSERT INTO site_members (email, name, status, asked_at) VALUES (?, ?, 'pending', ?)").run(email, who.name.slice(0, 80), now.toISOString());
  return true;
}

/** Lets someone in: approves their request, or adds them straight away by email. */
export function approveMember(db: DB, email: string, name?: string, now = new Date()) {
  const e = clean(email);
  db.prepare(
    `INSERT INTO site_members (email, name, status, asked_at, approved_at) VALUES (?, ?, 'approved', ?, ?)
     ON CONFLICT(email) DO UPDATE SET status = 'approved', approved_at = excluded.approved_at`,
  ).run(e, (name || e.split("@")[0]).slice(0, 80), now.toISOString(), now.toISOString());
}

/** Turns down a request, or takes someone off the list. */
export function removeMember(db: DB, email: string): boolean {
  return Number(db.prepare("DELETE FROM site_members WHERE email = ?").run(clean(email)).changes) > 0;
}

export function listMembers(db: DB): Member[] {
  return db.prepare("SELECT email, name, status, asked_at, approved_at FROM site_members ORDER BY status DESC, asked_at").all() as unknown as Member[];
}
