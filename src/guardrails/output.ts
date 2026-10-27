// Output guardrail: copyrighted lyrics.
//
// Two stages, cheapest first:
//   1. A free heuristic finds runs of lines that look like song lyrics and are
//      not lyrics the band has on file (public domain or their own originals).
//   2. Only those runs go to an LLM classifier that decides whether they
//      reproduce published lyrics. Confirmed runs are redacted.
// If the classifier is unavailable, the guard fails closed and redacts.

import type { LLM } from "../llm.ts";
import { textOf } from "../llm.ts";
import type { Trace } from "../tracing.ts";
import { config } from "../config.ts";

const MIN_RUN = 4;

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();

function isLyricLike(line: string): boolean {
  const l = line.replace(/^>\s?/, "").replace(/^[*_"“]+|[*_"”]+$/g, "").trim();
  if (!l) return false;
  if (/^([-*#|]|\d+[.)])/.test(l)) return false; // list items, headings, tables
  if (/\||:\s|https?:\/\//.test(l)) return false; // chord charts, labels, links
  const words = l.split(/\s+/).length;
  return words >= 3 && words <= 14;
}

/** Finds runs of at least MIN_RUN consecutive lyric-like lines. */
export function findLyricRuns(text: string): { start: number; lines: string[] }[] {
  const lines = text.split("\n");
  const runs: { start: number; lines: string[] }[] = [];
  let current: { start: number; lines: string[] } | null = null;
  lines.forEach((line, i) => {
    if (isLyricLike(line)) {
      current ??= { start: i, lines: [] };
      current.lines.push(line);
    } else {
      if (current && current.lines.length >= MIN_RUN) runs.push(current);
      current = null;
    }
  });
  if (current && (current as { lines: string[] }).lines.length >= MIN_RUN) runs.push(current);
  return runs;
}

export type LyricsClassifier = (excerpt: string) => Promise<boolean>;

export function llmLyricsClassifier(llm: LLM, trace: Trace): LyricsClassifier {
  return async (excerpt) => {
    const response = await trace.llm(llm, "output guard: lyrics classifier", {
      model: config.models.guard,
      max_tokens: 2000,
      output_config: {
        effort: "low",
        format: {
          type: "json_schema",
          schema: {
            type: "object",
            properties: { reproduces_published_lyrics: { type: "boolean" }, reason: { type: "string" } },
            required: ["reproduces_published_lyrics", "reason"],
            additionalProperties: false,
          },
        },
      },
      messages: [
        {
          role: "user",
          content: `Does the following excerpt reproduce the lyrics of a published, copyrighted song (verbatim or near-verbatim, more than a short title phrase)? Traditional public-domain songs and ordinary prose do not count.\n\n<excerpt>\n${excerpt}\n</excerpt>`,
        },
      ],
    });
    try {
      return Boolean(JSON.parse(textOf(response)).reproduces_published_lyrics);
    } catch {
      return true; // fail closed
    }
  };
}

export interface OutputCheck {
  text: string;
  redactions: number;
  checked_runs: number;
}

export const REDACTION_NOTE = "[Lyrics removed. Roadie only shows lyrics the band has on file. Upload your own lyric sheet to add them.]";

export async function checkOutput(text: string, allowedLyrics: string[], classify?: LyricsClassifier): Promise<OutputCheck> {
  const allowed = new Set(allowedLyrics.flatMap((l) => l.split("\n")).map(normalize).filter(Boolean));
  const runs = findLyricRuns(text).filter((run) => !run.lines.every((line) => allowed.has(normalize(line.replace(/^>\s?/, "")))));
  if (!runs.length) return { text, redactions: 0, checked_runs: 0 };

  const lines = text.split("\n");
  let redactions = 0;
  // Walk backwards so earlier line indexes stay valid while we splice.
  for (const run of [...runs].reverse()) {
    const isLyrics = classify ? await classify(run.lines.join("\n")) : true;
    if (isLyrics) {
      lines.splice(run.start, run.lines.length, REDACTION_NOTE);
      redactions++;
    }
  }
  return { text: lines.join("\n"), redactions, checked_runs: runs.length };
}
