// Who this copy of the app is for. Each database carries its own profile (app
// name, slogan, band), so switching databases switches the whole site: the demo
// band in one file, your own band in another. The prompts read the profile too,
// so the assistant knows whose band it works for.

import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import type { DB } from "./db.ts";
import { config } from "./config.ts";

export const SiteProfileSchema = z.object({
  app_name: z.string().trim().min(1).max(30),
  tagline: z.string().trim().max(80),
  band_name: z.string().trim().min(1).max(60),
  /** One line for the assistant: what kind of band, where they play. */
  about: z.string().trim().max(300),
  /** One member per line, "Name: what they play". */
  members: z.string().trim().max(1500),
  /** The listening club and practice poll pages: on for the Pigeons (demo and band site), off for other bands unless switched on. */
  extras: z.enum(["on", "off"]).default("off"),
});
export type SiteProfile = z.infer<typeof SiteProfileSchema>;

/** The demo band. A database with no profile saved (like one seeded before profiles existed) is this one. */
export const DEMO_PROFILE: SiteProfile = {
  app_name: "Roadie",
  tagline: "a Little City Pigeons assistant",
  band_name: "Little City Pigeons",
  about: "a five-piece cover band that plays jam-band staples, classic rock, 90s college rock and 2000s indie, plus traditional tunes and its own songs, in bars, breweries and small festivals",
  members: [
    "Dana: rhythm and acoustic guitar, vocals",
    "Sam: lead guitar, mandolin, vocals",
    "Priya: keys (piano, organ, clavinet), vocals",
    "Marcus: bass, vocals",
    "Theo: drums",
  ].join("\n"),
  extras: "on",
};

export function readProfile(db: DB): SiteProfile {
  const rows = db.prepare("SELECT key, value FROM site").all();
  const saved = Object.fromEntries(rows.map((r) => [String(r.key), String(r.value)]));
  return { ...DEMO_PROFILE, ...saved };
}

export function saveProfile(db: DB, input: unknown): SiteProfile {
  const profile = SiteProfileSchema.parse(input);
  const put = db.prepare("INSERT INTO site (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  for (const [key, value] of Object.entries(profile)) put.run(key, value);
  return profile;
}

// ---------- which database is open ----------
// Every *.db file in the data folder is a site. The one in use is remembered in
// data/site.json so a restart comes back to it; ROADIE_DB still wins if it's set.

const ACTIVE_FILE = () => join(config.dataDir, "site.json");
const DB_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function startupDbPath(): string {
  if (process.env.ROADIE_DB) return process.env.ROADIE_DB;
  try {
    const saved = JSON.parse(readFileSync(ACTIVE_FILE(), "utf8")) as { db?: string };
    if (saved.db && existsSync(saved.db)) return saved.db;
  } catch {
    /* no choice saved yet */
  }
  return config.dbPath;
}

export function rememberDbPath(path: string): void {
  writeFileSync(ACTIVE_FILE(), JSON.stringify({ db: path.replaceAll("\\", "/") }, null, 2) + "\n");
}

/** data/<name>.db for a name typed in the UI; throws on anything that isn't a plain file name. */
export function dbPathFor(name: string): string {
  if (!DB_NAME.test(name)) throw new Error("Database name: lowercase letters, numbers and dashes only (like my-band).");
  return join(config.dataDir, `${name}.db`);
}

export interface SiteSummary {
  name: string;
  path: string;
  open: boolean;
  profile: SiteProfile;
  songs: number;
  shows: number;
}

/** Every database in the data folder with its profile and size. The open one is read through its live connection. */
export function listSites(open: { path: string; db: DB }): SiteSummary[] {
  const files = existsSync(config.dataDir) ? readdirSync(config.dataDir).filter((f) => f.endsWith(".db")).sort() : [];
  const paths = files.map((f) => join(config.dataDir, f));
  if (!paths.some((p) => samePath(p, open.path))) paths.unshift(open.path);
  return paths.map((path) => {
    const live = samePath(path, open.path);
    const db = live ? open.db : new DatabaseSync(path);
    try {
      const count = (table: string) => {
        try {
          return Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);
        } catch {
          return 0;
        }
      };
      let profile = DEMO_PROFILE;
      try {
        profile = readProfile(db);
      } catch {
        /* a database from before profiles: it's the demo band */
      }
      return { name: basename(path, ".db"), path, open: live, profile, songs: count("songs"), shows: count("shows") };
    } finally {
      if (!live) db.close();
    }
  });
}

const norm = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
export const samePath = (a: string, b: string) => norm(a) === norm(b);
