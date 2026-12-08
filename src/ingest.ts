// Turns a chart file (Markdown with a small frontmatter block) into a library
// song plus retrievable chunks. This is the "customer data onboarding" step:
// real bands have charts in every format imaginable, so the parser is lenient
// and the output is normalised.

import type { DB } from "./db.ts";
import { scanDocument } from "./guardrails/documents.ts";

export interface ParsedChart {
  meta: Record<string, string | number | boolean | string[]>;
  sections: { heading: string; body: string }[];
}

export function parseFrontmatterValue(raw: string): string | number | boolean | string[] {
  const v = raw.trim();
  if (v === "true" || v === "false") return v === "true";
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v.startsWith("[") && v.endsWith("]")) {
    return v.slice(1, -1).split(",").map((s) => s.trim()).filter(Boolean);
  }
  return v.replace(/^["']|["']$/g, "");
}

export function parseChart(text: string): ParsedChart {
  const normalized = text.replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta: ParsedChart["meta"] = {};
  let body = normalized;
  if (match) {
    for (const line of match[1].split("\n")) {
      const idx = line.indexOf(":");
      if (idx > 0) meta[line.slice(0, idx).trim()] = parseFrontmatterValue(line.slice(idx + 1));
    }
    body = match[2];
  }
  const sections: ParsedChart["sections"] = [];
  let current: { heading: string; lines: string[] } = { heading: "Overview", lines: [] };
  for (const line of body.split("\n")) {
    const h = line.match(/^##\s+(.+)$/);
    if (h) {
      if (current.lines.join("").trim()) sections.push({ heading: current.heading, body: current.lines.join("\n").trim() });
      current = { heading: h[1].trim(), lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.join("").trim()) sections.push({ heading: current.heading, body: current.lines.join("\n").trim() });
  return { meta, sections };
}

const REQUIRED = ["id", "title", "artist", "key", "tempo_bpm", "duration_min", "lead_vocal", "groove", "energy"] as const;

export interface IngestResult {
  status: "indexed" | "quarantined" | "rejected";
  song_id?: string;
  reasons: string[];
}

export function ingestChart(db: DB, filename: string, text: string, opts: { skipScan?: boolean } = {}): IngestResult {
  const { meta, sections } = parseChart(text);
  const missing = REQUIRED.filter((k) => meta[k] === undefined || meta[k] === "");
  // A chart id of only digits (a song called "505" or "1979") reads back as a number; keep it as text.
  const songId = typeof meta.id === "string" || typeof meta.id === "number" ? String(meta.id) : undefined;
  const record = (status: IngestResult["status"], reasons: string[]): IngestResult => {
    db.prepare("INSERT INTO uploads (filename, song_id, status, reasons, created_at) VALUES (?, ?, ?, ?, ?)").run(
      filename, songId ?? null, status, JSON.stringify(reasons), new Date().toISOString(),
    );
    return { status, song_id: songId, reasons };
  };

  if (missing.length) return record("rejected", [`missing frontmatter fields: ${missing.join(", ")}`]);
  if (!/^[a-z0-9-]+$/.test(String(songId))) return record("rejected", ["id must be lowercase letters, numbers and dashes"]);

  if (!opts.skipScan) {
    const scan = scanDocument(text);
    if (!scan.ok) return record("quarantined", scan.reasons);
  }

  const id = String(songId);
  db.exec("BEGIN");
  try {
    // Re-ingesting a chart replaces the old version.
    const oldChunks = db.prepare("SELECT id FROM chunks WHERE song_id = ?").all(id).map((r) => Number(r.id));
    for (const chunkId of oldChunks) db.prepare("DELETE FROM chunks_fts WHERE chunk_id = ?").run(chunkId);
    db.prepare("DELETE FROM chunks WHERE song_id = ?").run(id);
    db.prepare("DELETE FROM lyrics WHERE song_id = ?").run(id);

    const rating = Number(meta.rating);
    db.prepare(
      `INSERT OR REPLACE INTO songs (id, title, artist, key, tempo_bpm, time_signature, duration_min, lead_vocal, groove, energy, jam_vehicle, status, tags, source_file, rating, genre)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      String(meta.title),
      String(meta.artist),
      String(meta.key),
      Number(meta.tempo_bpm),
      String(meta.time_signature ?? "4/4"),
      Number(meta.duration_min),
      String(meta.lead_vocal),
      String(meta.groove),
      Number(meta.energy),
      meta.jam_vehicle === true ? 1 : 0,
      String(meta.status ?? "ready"),
      JSON.stringify(Array.isArray(meta.tags) ? meta.tags : []),
      filename,
      Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : null,
      String(meta.genre ?? ""),
    );

    const title = String(meta.title);
    const header = `${title} by ${meta.artist}.${meta.genre ? ` Genre: ${meta.genre}.` : ""} Key ${meta.key}, ${meta.tempo_bpm} BPM, ${meta.time_signature ?? "4/4"}, ${meta.groove} groove, about ${meta.duration_min} minutes. Lead vocal: ${meta.lead_vocal}. Status: ${meta.status ?? "ready"}.${meta.jam_vehicle === true ? " Jam vehicle." : ""}`;
    const chunks = [{ heading: "Summary", body: header }, ...sections];
    for (const section of chunks) {
      if (section.heading.toLowerCase() === "lyrics") {
        const rights = String(meta.lyrics_rights ?? "unknown");
        // Only lyrics the band has the right to use are stored at all.
        if (rights === "public_domain" || rights === "band_original" || rights === "licensed") {
          db.prepare("INSERT INTO lyrics (song_id, text, rights) VALUES (?, ?, ?)").run(id, section.body, rights);
        }
        continue; // lyrics are served only through the get_lyrics tool, never via search
      }
      const info = db
        .prepare("INSERT INTO chunks (song_id, section, text, source_file) VALUES (?, ?, ?, ?)")
        .run(id, section.heading, section.body, filename);
      db.prepare("INSERT INTO chunks_fts (title, section, text, chunk_id) VALUES (?, ?, ?, ?)").run(
        title, section.heading, section.body, Number(info.lastInsertRowid),
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return record("indexed", []);
}
