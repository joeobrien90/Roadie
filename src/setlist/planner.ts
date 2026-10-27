// Setlist planner sub-agent.
//
// Orchestration pattern: propose -> verify -> repair.
//   1. The planner model drafts a setlist as structured JSON.
//   2. validateSetlist() checks it with plain code (durations, repeats, rules).
//   3. Hard violations go back to the planner as feedback, up to N attempts.
// The orchestrator only ever sees the final draft plus its validation report.

import type { DB, Song } from "../db.ts";
import { allSongs, knownSegues, recentShows } from "../db.ts";
import type { LLM } from "../llm.ts";
import { textOf } from "../llm.ts";
import type { Trace } from "../tracing.ts";
import { config } from "../config.ts";
import { readProfile, type SiteProfile } from "../site.ts";
import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import {
  SetlistDraftSchema,
  setTolerance,
  validateSetlist,
  type SetlistDraft,
  type SetlistRequest,
  type ValidationContext,
  type ValidationReport,
} from "./validator.ts";

// v1.3: the band line comes from the site profile, so the genre list that was
// hard-coded for the demo band is gone (the catalog has a genre column).
export const PLANNER_PROMPT_VERSION = "planner-v1.3";

const plannerSystem = (p: SiteProfile) => `You are the setlist planner for ${p.band_name}${p.about ? `, ${p.about}` : ""}.

You receive the band's song catalog, their recent show history, and a gig request. Return a setlist as JSON.

Hard rules (a setlist that breaks any of these is rejected):
- Use only song ids from the catalog. Each song at most once.
- Hit each set's target length within the stated tolerance. Use the duration_min column; segued songs still count at full length.
- Respect must_include, exclude, and songs to avoid because they were played recently at this venue.
- If asked, the last song of set 1 must be a jam vehicle.

Craft (what makes a set feel good):
- Open each set with energy 4 or 5. Close strong. Use a ballad to bring the room down before a big closer, not twice in a row.
- Favor smooth key flow between neighbours; the band's proven segues (listed below) are gold.
- Mark segue_into_next only for real musical transitions, usually between jam vehicles. Never on the last song of a set.
- Rotate lead singers; nobody sings three in a row.
- Lean on the band's higher-rated songs, and mix genres so a set doesn't feel samey.

In "rationale", explain the arc of each set in two or three sentences.`;

const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    sets: {
      type: "array",
      items: {
        type: "object",
        properties: {
          songs: {
            type: "array",
            items: {
              type: "object",
              properties: { song_id: { type: "string" }, segue_into_next: { type: "boolean" } },
              required: ["song_id", "segue_into_next"],
              additionalProperties: false,
            },
          },
        },
        required: ["songs"],
        additionalProperties: false,
      },
    },
    rationale: { type: "string" },
  },
  required: ["sets", "rationale"],
  additionalProperties: false,
} as const;

export interface PlanResult {
  draft: SetlistDraft | null;
  report: ValidationReport | null;
  attempts: number;
  history: { attempt: number; valid: boolean; hard: number; soft: number }[];
  error?: string;
}

export function buildValidationContext(db: DB, req: SetlistRequest): ValidationContext {
  const songs = new Map(allSongs(db).map((s) => [s.id, s]));
  const recentAtVenue = new Set<string>();
  if (req.venue && req.avoid_repeats_from_last_n_shows_at_venue) {
    for (const show of recentShows(db, { venue: req.venue, limit: req.avoid_repeats_from_last_n_shows_at_venue })) {
      for (const s of show.songs) recentAtVenue.add(s.song_id);
    }
  }
  return { songs, recentAtVenue };
}

function catalogTable(songs: Song[]): string {
  const rows = songs
    .filter((s) => s.status === "ready")
    .map((s) => [s.id, s.title, s.key, s.tempo_bpm || "?", s.duration_min, s.lead_vocal, s.energy, s.jam_vehicle ? "yes" : "no", s.groove, s.genre || "?", s.rating ?? "?"].join(" | "));
  return ["id | title | key | bpm | duration_min | lead_vocal | energy(1-5) | jam_vehicle | groove | genre | band_rating(1-5)", ...rows].join("\n");
}

export function buildPlannerPrompt(db: DB, req: SetlistRequest, ctx: ValidationContext): string {
  const segues = knownSegues(db).map((s) => `${s.from} > ${s.to} (played ${s.count}x)`);
  return [
    "## Catalog (ready songs only)",
    catalogTable([...ctx.songs.values()]),
    "",
    "## Proven segues",
    segues.join("\n") || "none yet",
    "",
    "## Gig request",
    JSON.stringify(req, null, 2),
    `Tolerance per set: ±${setTolerance(req.minutes_per_set)} minutes.`,
    ctx.recentAtVenue.size ? `Avoid (played recently at this venue): ${[...ctx.recentAtVenue].sort().join(", ")}` : "",
  ].join("\n");
}

export async function planSetlist(db: DB, llm: LLM, trace: Trace, req: SetlistRequest): Promise<PlanResult> {
  const ctx = buildValidationContext(db, req);
  const messages: BetaMessageParam[] = [{ role: "user", content: buildPlannerPrompt(db, req, ctx) }];
  const history: PlanResult["history"] = [];
  const system = plannerSystem(readProfile(db));
  let best: { draft: SetlistDraft; report: ValidationReport } | null = null;

  for (let attempt = 1; attempt <= config.plannerMaxAttempts; attempt++) {
    const response = await trace.llm(llm, `planner attempt ${attempt}`, {
      model: config.models.planner,
      max_tokens: 16000,
      system,
      messages,
      output_config: { effort: "high", format: { type: "json_schema", schema: OUTPUT_SCHEMA } },
    });
    if (response.stop_reason === "refusal") {
      return { draft: best?.draft ?? null, report: best?.report ?? null, attempts: attempt, history, error: "planner declined the request" };
    }
    // Append the full content (thinking blocks included) so history stays append-only.
    messages.push({ role: "assistant", content: response.content });

    let draft: SetlistDraft;
    try {
      draft = SetlistDraftSchema.parse(JSON.parse(textOf(response)));
    } catch (err) {
      history.push({ attempt, valid: false, hard: 1, soft: 0 });
      messages.push({ role: "user", content: `That was not valid JSON for the schema (${String(err).slice(0, 200)}). Return the full setlist again.` });
      continue;
    }

    const report = await trace.span("validator", `validate attempt ${attempt}`, () => validateSetlist(draft, req, ctx), (r) => ({
      valid: r.valid,
      score: r.score,
      violations: r.violations,
      set_minutes: r.set_minutes,
    }));
    const hard = report.violations.filter((x) => x.severity === "hard");
    history.push({ attempt, valid: report.valid, hard: hard.length, soft: report.violations.length - hard.length });
    if (!best || hardCount(report) < hardCount(best.report)) best = { draft, report };
    if (report.valid) return { draft, report, attempts: attempt, history };

    messages.push({
      role: "user",
      content: `The validator rejected this setlist:\n${hard.map((x) => `- ${x.message}`).join("\n")}\nSet lengths were ${report.set_minutes.join(", ")} minutes. Fix every problem and return the full setlist again.`,
    });
  }
  return { draft: best?.draft ?? null, report: best?.report ?? null, attempts: config.plannerMaxAttempts, history };
}

const hardCount = (r: ValidationReport) => r.violations.filter((x) => x.severity === "hard").length;
