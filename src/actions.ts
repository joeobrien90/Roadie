// Human-in-the-loop writes. The agent can only *propose* changes to the band's
// data; a person clicks Confirm in the UI before anything is written. The
// payload is re-validated at confirm time, because it came from the model.

import { randomBytes } from "node:crypto";
import type { DB } from "./db.ts";
import { insertSetlist, insertShow, SetlistInput, ShowInput } from "./gigs.ts";

// The payload shapes are the same ones the band's own edits use (gigs.ts).
export const SaveSetlistPayload = SetlistInput;
export const LogShowPayload = ShowInput;

export type ActionKind = "save_setlist" | "log_show";

export interface PendingAction {
  id: string;
  kind: ActionKind;
  summary: string;
  payload: unknown;
  status: "pending" | "confirmed" | "rejected";
  created_at: string;
}

export function proposeAction(db: DB, kind: ActionKind, summary: string, payload: unknown): PendingAction {
  const action: PendingAction = {
    id: randomBytes(4).toString("hex"),
    kind,
    summary,
    payload,
    status: "pending",
    created_at: new Date().toISOString(),
  };
  db.prepare("INSERT INTO pending_actions (id, kind, summary, payload, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)").run(
    action.id, kind, summary, JSON.stringify(payload), action.created_at,
  );
  return action;
}

export function listPendingActions(db: DB): PendingAction[] {
  return db
    .prepare("SELECT * FROM pending_actions WHERE status = 'pending' ORDER BY created_at DESC")
    .all()
    .map((r) => ({ ...r, payload: JSON.parse(String(r.payload)) }) as unknown as PendingAction);
}

export function resolveAction(db: DB, id: string, decision: "confirm" | "reject"): { ok: boolean; message: string } {
  const row = db.prepare("SELECT * FROM pending_actions WHERE id = ?").get(id);
  if (!row) return { ok: false, message: "No such action." };
  if (row.status !== "pending") return { ok: false, message: `Action already ${row.status}.` };
  const now = new Date().toISOString();
  if (decision === "reject") {
    db.prepare("UPDATE pending_actions SET status = 'rejected', resolved_at = ? WHERE id = ?").run(now, id);
    return { ok: true, message: "Discarded." };
  }

  const payload = JSON.parse(String(row.payload));
  let message: string;
  db.exec("BEGIN");
  try {
    if (row.kind === "save_setlist") {
      const p = SaveSetlistPayload.parse(payload);
      insertSetlist(db, p);
      message = `Saved setlist "${p.name}". It's on the Gigs page.`;
    } else if (row.kind === "log_show") {
      const p = LogShowPayload.parse(payload);
      const show = insertShow(db, p);
      message = `Logged the ${p.date} show at ${p.venue} (${show.songs} songs).`;
    } else {
      throw new Error(`Unknown action kind ${row.kind}`);
    }
    db.prepare("UPDATE pending_actions SET status = 'confirmed', resolved_at = ? WHERE id = ?").run(now, id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    return { ok: false, message: String(err instanceof Error ? err.message : err) };
  }
  return { ok: true, message };
}
