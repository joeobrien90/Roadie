// HTTP API + static UI. `npm start`, then open http://localhost:3000

import { Hono, type Context } from "hono";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { openDb, allSongs, getSongById, playsForSong, recentShows, type DB } from "./db.ts";
import { dbPathFor, DEMO_PROFILE, listSites, readProfile, rememberDbPath, samePath, saveProfile, SiteProfileSchema, startupDbPath, type SiteProfile } from "./site.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { getCookie, setCookie } from "hono/cookie";
import { addDemoClubAndPoll, addDemoGig, backfillFromSeed, seedDatabase, seededMemoryDb } from "./seed.ts";
import { config, hasCredentials, PRICING, WEB_SEARCH_USD } from "./config.ts";
import { AnthropicLLM } from "./llm.ts";
import { newSession, runAgent, type Session } from "./agent/orchestrator.ts";
import { PROMPT_VERSION } from "./agent/prompts.ts";
import { PLANNER_PROMPT_VERSION } from "./setlist/planner.ts";
import { TOOL_CATALOG } from "./agent/tools.ts";
import { ingestChart } from "./ingest.ts";
import { listPendingActions, resolveAction } from "./actions.ts";
import { getTrace, listTraces, Trace } from "./tracing.ts";
import { deletePattern, listPatterns, makeDrumTrack, PIECES, savePattern, STYLES, type DrumStyle } from "./drums.ts";
import { importTracks, isTrackCsv, parseTrackList, saveSong, songForEditing, type ImportTrack } from "./songbook.ts";
import { lookupSongFacts, LOOKUP_DOMAINS } from "./lookup.ts";
import { deleteSetlist, insertSetlist, listGigs, markSetlistPlayed, updateSetlistDetails, updateShowNotes } from "./gigs.ts";
import { jamSheet, songSheet } from "./jam.ts";
import * as spotify from "./spotify.ts";
import { overBudget } from "./budget.ts";
import { isAdmin, requireGoogleSignIn, userOf } from "./access.ts";
import { approveMember, askToJoin, isApprovedMember, listMembers, looksLikeEmail, removeMember } from "./members.ts";
import { listAlbums, postAlbum } from "./club.ts";
import { listPoll, proposeDate, voteFor } from "./practice.ts";

const sessions = new Map<string, Session>();

// Which databases are open depends on the mode (config.mode, README "Three modes"):
// - demo (roadie.cloud.run): only the demo band, in memory, rebuilt every few
//   hours or from its Reset button, so a visitor always meets a clean copy.
//   Nothing of anyone's is on it.
// - band (the Pigeons' own site): one database file and nothing else. No demo,
//   no switching. On Cloud Run, Litestream keeps it in a Cloud Storage bucket.
// - local (your machine): your database files, switchable on Under the Hood >
//   This site, plus the demo, which a switch shows you as a visitor would see it.
// Routes read `db` as they run, which points at the site this request is viewing.
type View = "mine" | "demo";
let dbPath = config.mode === "band" ? config.bandDbPath : startupDbPath();
let mine: DB | null = config.mode === "demo" ? null : config.mode === "band" ? openBandSite(dbPath) : openSite(dbPath);
let demo: { db: DB; builtAt: number } | null = config.mode === "band" ? null : { db: buildDemo(), builtAt: Date.now() };
const viewingNow = new AsyncLocalStorage<View>();
const viewing = (): View => viewingNow.getStore() ?? (config.mode === "demo" ? "demo" : "mine");

/** The seeded demo band plus an upcoming gig (so jam mode is there to try) and a listening club and practice poll in use. */
function buildDemo(): DB {
  const fresh = seededMemoryDb();
  addDemoGig(fresh);
  addDemoClubAndPoll(fresh);
  return fresh;
}
function demoDb(): DB {
  if (!demo || Date.now() - demo.builtAt > config.demoResetHours * 3_600_000) resetDemo();
  return demo!.db;
}
function resetDemo() {
  // The old copy isn't closed: a chat still running on it finishes, then it's dropped.
  demo = { db: buildDemo(), builtAt: Date.now() };
  for (const key of sessions.keys()) if (key.startsWith("demo:")) sessions.delete(key);
  console.log("Demo rebuilt from the seed.");
}
const db: DB = new Proxy({} as DB, {
  get(_target, key) {
    const real = viewing() === "demo" ? demoDb() : mine!;
    const value = Reflect.get(real, key, real);
    return typeof value === "function" ? value.bind(real) : value;
  },
});

function openSite(path: string, start?: { seed: boolean; profile?: SiteProfile }): DB {
  const firstRun = !existsSync(path);
  const opened = openDb(path);
  if (firstRun && (start?.seed ?? true)) {
    const counts = seedDatabase(opened);
    console.log(`New database ${path}: seeded ${counts.songs} songs and ${counts.shows} shows.`);
  } else if (!start && readProfile(opened).band_name === DEMO_PROFILE.band_name) {
    // Only the demo band's songs come from the seed folder.
    const filled = backfillFromSeed(opened);
    if (filled) console.log(`Backfilled genre and rating for ${filled} songs.`);
  }
  if (start?.profile) saveProfile(opened, start.profile);
  return opened;
}

/**
 * Band mode: the band's one database. The first start makes it empty (no demo
 * songs), named for BAND_NAME, with the listening club and practice poll on;
 * songs come in through the songbook's import.
 */
function openBandSite(path: string): DB {
  const firstRun = !existsSync(path);
  const opened = openDb(path);
  if (firstRun) {
    saveProfile(opened, { app_name: "Roadie", tagline: `a ${config.bandName} assistant`, band_name: config.bandName, about: "", members: "", extras: "on" });
    console.log(`New band database ${path} for ${config.bandName}: empty, ready for an import.`);
  }
  return opened;
}

function switchSite(path: string, start?: { seed: boolean; profile?: SiteProfile }) {
  if (samePath(path, dbPath)) return;
  const next = openSite(path, start);
  mine!.close();
  mine = next;
  dbPath = path;
  // Chats and their drafts belong to the band they were about.
  for (const key of sessions.keys()) if (key.startsWith("mine:")) sessions.delete(key);
  rememberDbPath(path);
  console.log(`Switched to ${path}`);
}
const llm = hasCredentials() ? new AnthropicLLM() : null;
const app = new Hono();
// The demo points anyone looking for the band's own site there, before asking them to sign in.
if (config.mode === "demo" && config.bandUrl) app.get("/:band{[Pp]igeons}", (c) => c.redirect(config.bandUrl!));
// A band site lets in ALLOWED_EMAILS plus whoever its admin approves on the This site page;
// anyone else who signs in is saved as asking to join.
const bandMembers =
  config.mode === "band"
    ? { isMember: (email: string) => isApprovedMember(db, email), askToJoin: (user: { email: string; name: string }) => askToJoin(db, user) }
    : undefined;
requireGoogleSignIn(app, {
  clientId: config.googleClientId,
  production: process.env.NODE_ENV === "production",
  appName: () => readProfile(db).app_name,
  members: bandMembers,
  prompt: config.mode === "band" ? `sign in, ${config.bandName} only` : undefined,
});

const VIEW_COOKIE = "roadie_view";
app.use("*", (c, next) =>
  viewingNow.run(config.mode === "demo" ? "demo" : config.mode === "band" ? "mine" : getCookie(c, VIEW_COOKIE) === "demo" ? "demo" : "mine", next),
);
// Who's signed in, for the listening club and practice poll.
app.get("/api/me", (c) => c.json({ ...userOf(c), mode: config.mode, admin: isAdmin(userOf(c)) }));

// Under the hood is the admin's on a band site: traces, the report card, how it
// works, and changing the site's name and lineup. Reading the profile stays open,
// since every page's masthead needs it.
const ADMIN_ONLY = "Under the hood is only open to this site's admin.";
const adminOnly = async (c: Context, next: () => Promise<void>) => (isAdmin(userOf(c)) ? next() : c.json({ error: ADMIN_ONLY }, 403));
for (const path of ["/api/traces", "/api/traces/*", "/api/evals", "/api/how"]) app.use(path, adminOnly);
app.use("/api/site", async (c, next) => (c.req.method === "GET" ? next() : adminOnly(c, next)));
app.use("/api/members", adminOnly);
app.use("/api/members/*", adminOnly);

// ---------- who's in the band site: requests to join, and letting people in ----------
if (config.mode === "band") {
  const memberState = () => ({
    // Set in Cloud Run (ALLOWED_EMAILS); shown so the admin sees everyone, but changed there.
    fixed: config.allowedEmails,
    members: listMembers(db).filter((m) => !config.allowedEmails.includes(m.email)),
  });
  app.get("/api/members", (c) => c.json(memberState()));
  app.post("/api/members", async (c) => {
    const body = await c.req.json<{ email?: unknown; name?: unknown }>().catch(() => ({}) as { email?: unknown; name?: unknown });
    const email = String(body.email ?? "").trim();
    if (!looksLikeEmail(email)) return c.json({ error: "That doesn't look like an email address." }, 400);
    approveMember(db, email, typeof body.name === "string" ? body.name : undefined);
    return c.json(memberState());
  });
  app.delete("/api/members/:email", (c) => {
    const email = decodeURIComponent(c.req.param("email"));
    if (config.allowedEmails.includes(email.toLowerCase())) return c.json({ error: "That address is set in Cloud Run (ALLOWED_EMAILS), so it's changed there." }, 400);
    removeMember(db, email);
    return c.json(memberState());
  });
}

app.get("/api/status", (c) =>
  c.json({ llm_configured: Boolean(llm), models: config.models, retriever: config.retriever, prompt_version: PROMPT_VERSION }),
);

// ---------- this site: which database is open, and the names on it ----------
const siteState = () =>
  viewing() === "demo"
    ? {
        view: "demo",
        open: "the demo (in memory)",
        profile: readProfile(db),
        sites: [],
        demo: { built_at: new Date(demoBuiltAt()).toISOString(), resets_every_hours: config.demoResetHours, public: config.mode === "demo" },
        mode: config.mode,
      }
    : { view: "mine", open: dbPath, profile: readProfile(db), sites: config.mode === "band" ? [] : listSites({ path: dbPath, db: mine! }), demo: null, mode: config.mode };
const demoBuiltAt = () => {
  demoDb();
  return demo!.builtAt;
};
app.get("/api/site", (c) => c.json(siteState()));

// The demo's name, lineup and database stay put; visitors can reset it instead.
const DEMO_LOCKED = "The demo band can't be renamed or swapped for another database. Reset it to start fresh.";
app.use("/api/site", async (c, next) => (c.req.method !== "GET" && viewing() === "demo" ? c.json({ error: DEMO_LOCKED }, 403) : next()));
// Opening or making another database: only locally. A band site has exactly one.
const ONE_DB = "This band's site has one database. Rename it here; there's nothing to switch to.";
const switchLock = async (c: Context, next: () => Promise<void>) =>
  viewing() === "demo" ? c.json({ error: DEMO_LOCKED }, 403) : config.mode === "band" ? c.json({ error: ONE_DB }, 403) : next();
// Only the open-another route: a plain save to /api/site is a rename, which band sites may do.
app.use("/api/site/open", switchLock);
app.use("/api/sites", switchLock);

app.post("/api/demo/reset", (c) => {
  if (viewing() !== "demo") return c.json({ error: "Switch to the demo first." }, 400);
  resetDemo();
  return c.json(siteState());
});
// Locally: look at the demo as a visitor would, and back. The live site is always the demo.
app.post("/api/view", async (c) => {
  if (config.mode !== "local") return c.json({ error: "Only on your own machine." }, 403);
  const view: View = (await c.req.json<{ view?: string }>().catch(() => ({ view: "" }))).view === "demo" ? "demo" : "mine";
  setCookie(c, VIEW_COOKIE, view, { path: "/", sameSite: "Lax", httpOnly: true });
  return viewingNow.run(view, () => c.json(siteState()));
});

app.put("/api/site", async (c) => {
  try {
    saveProfile(db, await c.req.json());
    return c.json(siteState());
  } catch (err) {
    return c.json({ error: errorMessage(err) }, 400);
  }
});
app.post("/api/site/open", async (c) => {
  const body = await c.req.json<{ name?: string }>();
  const target = listSites({ path: dbPath, db: mine! }).find((s) => s.name === body.name);
  if (!target) return c.json({ error: "No database by that name in the data folder." }, 404);
  switchSite(target.path);
  return c.json(siteState());
});
app.post("/api/sites", async (c) => {
  const body = await c.req.json<{ name?: string; start?: string; profile?: unknown }>();
  try {
    const path = dbPathFor(String(body.name ?? ""));
    if (existsSync(path)) throw new Error(`There's already a database called ${body.name}. Open it instead, or pick another name.`);
    switchSite(path, { seed: body.start === "demo", profile: SiteProfileSchema.parse(body.profile) });
    return c.json(siteState());
  } catch (err) {
    return c.json({ error: errorMessage(err) }, 400);
  }
});

// ---------- listening club and practice poll ----------
// Only on sites that switch them on (This site > "listening club and practice
// poll"): the Pigeons' demo and band site. Posts and votes go under whoever's
// signed in, and live in the site's own database, so the demo's reset clears them
// and the band's stay put.
const extrasOn = () => readProfile(db).extras === "on";
const extrasGate = async (c: Context, next: () => Promise<void>) =>
  extrasOn() ? next() : c.json({ error: "The listening club and practice poll aren't switched on for this site." }, 404);
app.use("/api/club", extrasGate);
app.use("/api/practice", extrasGate);
app.use("/api/practice/*", extrasGate);
app.get("/api/club", (c) => c.json(listAlbums(db)));
app.post("/api/club", async (c) => {
  try {
    await postAlbum(db, userOf(c), await c.req.json());
    return c.json(listAlbums(db));
  } catch (err) {
    return c.json({ error: errorMessage(err) }, 400);
  }
});
app.get("/api/practice", (c) => c.json(listPoll(db, userOf(c))));
const pollAction = (act: typeof proposeDate) => (c: Context) => {
  try {
    act(db, userOf(c), c.req.param("date") ?? "");
    return c.json(listPoll(db, userOf(c)));
  } catch (err) {
    return c.json({ error: errorMessage(err) }, 400);
  }
};
app.post("/api/practice/:date/propose", pollAction(proposeDate));
app.post("/api/practice/:date/vote", pollAction(voteFor));

// What the agent is doing right now in each session, polled by the chat while it waits.
const progress = new Map<string, { type: string; name: string }>();

app.post("/api/chat", async (c) => {
  const body = await c.req.json<{ session_id?: string; message?: string }>();
  if (!llm) {
    return c.json({ reply: "No API key configured. Add ANTHROPIC_API_KEY to the .env file and restart the server. Everything else (songbook, gigs, drummer, evals) works without it.", cards: [] });
  }
  const over = overBudget(config.dailyBudgetUsd);
  if (over) return c.json({ session_id: body.session_id, reply: over, cards: [] });
  const sessionId = body.session_id || crypto.randomUUID();
  // A chat belongs to the site it started on: yours and the demo never share one.
  const key = `${viewing()}:${sessionId}`;
  const session = sessions.get(key) ?? newSession(sessionId);
  sessions.set(key, session);
  const onStep = (type: string, name: string) => progress.set(sessionId, { type, name });
  try {
    const result = await runAgent({ db, llm, session, onStep }, String(body.message ?? ""));
    return c.json({ session_id: sessionId, ...result });
  } catch (err) {
    console.error(err);
    return c.json({ session_id: sessionId, reply: `Something went wrong talking to the model: ${err instanceof Error ? err.message : String(err)}`, cards: [] }, 500);
  } finally {
    progress.delete(sessionId);
  }
});
app.get("/api/chat/progress/:session", (c) => c.json(progress.get(c.req.param("session")) ?? null));

app.get("/api/songs", (c) => c.json(allSongs(db)));
app.get("/api/songs/:id", (c) => {
  const song = getSongById(db, c.req.param("id"));
  if (!song) return c.json({ error: "not found" }, 404);
  const sections = db.prepare("SELECT section, text FROM chunks WHERE song_id = ? ORDER BY id").all(song.id);
  const lyrics = db.prepare("SELECT rights FROM lyrics WHERE song_id = ?").get(song.id);
  return c.json({ song, sections, plays: playsForSong(db, song.id), lyrics_on_file: lyrics ? String(lyrics.rights) : null });
});

// One song's lyrics, chords and drums, for the song panel that chat and the songbook open.
app.get("/api/songs/:id/sheet", (c) => {
  const sheet = songSheet(db, c.req.param("id"));
  return sheet.song ? c.json(sheet) : c.json({ error: "not found" }, 404);
});

// ---------- songbook editing ----------
const errorMessage = (err: unknown) =>
  err instanceof z.ZodError ? err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") : err instanceof Error ? err.message : String(err);

app.get("/api/songs/:id/edit", (c) => {
  const song = songForEditing(db, c.req.param("id"));
  return song ? c.json(song) : c.json({ error: "not found" }, 404);
});
app.post("/api/songs", async (c) => {
  try {
    return c.json(saveSong(db, await c.req.json(), { mode: "create" }));
  } catch (err) {
    return c.json({ status: "rejected", reasons: [errorMessage(err)] }, 400);
  }
});
app.put("/api/songs/:id", async (c) => {
  try {
    return c.json(saveSong(db, await c.req.json(), { mode: "update", id: c.req.param("id") }));
  } catch (err) {
    return c.json({ status: "rejected", reasons: [errorMessage(err)] }, 400);
  }
});

// Web lookup for the song form's "fill from the web" button. Traced like chat requests.
app.post("/api/lookup", async (c) => {
  if (!llm) return c.json({ error: "Web lookup needs ANTHROPIC_API_KEY in .env." }, 400);
  const over = overBudget(config.dailyBudgetUsd);
  if (over) return c.json({ error: over }, 429);
  const body = await c.req.json<{ title?: string; artist?: string }>();
  if (!body.title?.trim()) return c.json({ error: "title is required" }, 400);
  const trace = new Trace(null, `lookup: ${body.title}`);
  try {
    const facts = await lookupSongFacts(llm, trace, body.title.trim(), body.artist?.trim() || undefined);
    trace.save(db, JSON.stringify(facts));
    return c.json(facts);
  } catch (err) {
    trace.save(db, `failed: ${errorMessage(err)}`);
    return c.json({ error: `Couldn't find that song's details: ${errorMessage(err)}` }, 502);
  }
});

// ---------- import (pasted list, CSV, or Spotify links) ----------
const MAX_IMPORT_CHARS = 5_000_000;
app.post("/api/import", async (c) => {
  const body = await c.req.json<{ text?: string }>();
  const text = String(body.text ?? "");
  // A CSV export runs a few hundred characters a song; this fits about 10,000 songs.
  // Past it, say so rather than quietly importing only the top of the list.
  if (text.length > MAX_IMPORT_CHARS) {
    return c.json({ error: `That's more than one import can take (about 10,000 songs). Split the list or CSV in two and import each half.` }, 413);
  }
  // A CSV export (Exportify) lists each song's Spotify ID; the rows already hold the songs, so nothing to fetch.
  const links = isTrackCsv(text) ? { playlists: [], tracks: [] } : spotify.parseSpotifyLinks(text);
  const tracks: ImportTrack[] = parseTrackList(text);
  if (links.playlists.length || links.tracks.length) {
    if (!spotify.spotifyConfigured()) {
      return c.json({ error: "Spotify links need SPOTIFY_CLIENT_ID in .env (see the README). You can paste the track list or a CSV export instead." }, 400);
    }
    try {
      tracks.push(...(await spotify.fetchSpotifyTracks(links)));
    } catch (err) {
      return c.json({ error: errorMessage(err) }, err instanceof spotify.SpotifyError ? 400 : 502);
    }
  }
  if (!tracks.length) return c.json({ error: "Didn't find any songs in that. Paste one per line as 'Artist - Title', a CSV export, or Spotify links." }, 400);
  return c.json({ found: tracks.length, ...importTracks(db, tracks) });
});

app.get("/api/spotify/status", (c) =>
  c.json({ configured: spotify.spotifyConfigured(), connected: spotify.spotifyConnected(), redirect_uri: spotify.redirectUri() }),
);
app.get("/api/spotify/login", (c) => {
  if (!spotify.spotifyConfigured()) return c.text("Add SPOTIFY_CLIENT_ID to .env and restart Roadie first.", 400);
  return c.redirect(spotify.loginUrl());
});
app.get("/api/spotify/callback", async (c) => {
  try {
    if (c.req.query("error")) throw new Error(`Spotify said: ${c.req.query("error")}`);
    await spotify.handleCallback(c.req.query("code"), c.req.query("state"));
    return c.redirect("/?spotify=connected#library");
  } catch (err) {
    return c.text(`Spotify connection failed: ${errorMessage(err)}`, 400);
  }
});

// ---------- drum patterns and samples ----------
app.get("/api/drum-patterns", (c) => c.json(listPatterns(db)));
app.post("/api/drum-patterns", async (c) => {
  const body = await c.req.json<{ name?: string; song_id?: string | null; track?: unknown }>();
  if (!body.name?.trim()) return c.json({ error: "give the pattern a name" }, 400);
  if (body.song_id && !getSongById(db, body.song_id)) return c.json({ error: "unknown song" }, 400);
  try {
    return c.json({ id: savePattern(db, body.name.trim(), body.track, body.song_id || null) });
  } catch (err) {
    return c.json({ error: errorMessage(err) }, 400);
  }
});
app.delete("/api/drum-patterns/:id", (c) => c.json({ ok: deletePattern(db, Number(c.req.param("id"))) }));

const SAMPLE_DIR = "public/samples";
const SAMPLE_EXTS = ["wav", "mp3", "ogg"];
const sampleFiles = () => (existsSync(SAMPLE_DIR) ? readdirSync(SAMPLE_DIR) : []);
app.get("/api/samples", (c) =>
  c.json(
    Object.fromEntries(
      PIECES.map((p) => [p, sampleFiles().find((f) => SAMPLE_EXTS.some((e) => f === `${p}.${e}`)) ?? null]).map(([p, f]) => [p, f ? `samples/${f}` : null]),
    ),
  ),
);
// Volume per piece (0-2, 1 = as recorded) plus a master level, kept next to the samples.
const MIX_FILE = join(SAMPLE_DIR, "mix.json");
const MixSchema = z.object({ master: z.number().min(0).max(2), ...Object.fromEntries(PIECES.map((p) => [p, z.number().min(0).max(2)])) }).strict();
const DEFAULT_MIX = { master: 1, ...Object.fromEntries(PIECES.map((p) => [p, 1])) };
app.get("/api/mix", (c) => {
  try {
    return c.json({ ...DEFAULT_MIX, ...JSON.parse(readFileSync(MIX_FILE, "utf8")) });
  } catch {
    return c.json(DEFAULT_MIX);
  }
});
app.put("/api/mix", async (c) => {
  const parsed = MixSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ error: "each level must be a number from 0 to 2" }, 400);
  writeFileSync(MIX_FILE, JSON.stringify(parsed.data, null, 2) + "\n");
  return c.json(parsed.data);
});

// ---------- gigs: upcoming (saved setlists) and played (shows) ----------
// These are the band's own clicks, so they write directly; the agent's writes
// still go through pending actions and Confirm.
const gigRoute = (fn: (id: number, body: unknown) => unknown) => async (c: Context) => {
  const body = c.req.method === "DELETE" ? {} : await c.req.json().catch(() => ({}));
  try {
    return c.json({ ok: true, result: fn(Number(c.req.param("id")), body) });
  } catch (err) {
    return c.json({ ok: false, error: errorMessage(err) }, 400);
  }
};
app.get("/api/gigs", (c) => c.json(listGigs(db)));
app.post("/api/setlists", gigRoute((_id, body) => ({ id: insertSetlist(db, body) })));
app.put("/api/setlists/:id", gigRoute((id, body) => updateSetlistDetails(db, id, body)));
app.delete("/api/setlists/:id", gigRoute((id) => deleteSetlist(db, id)));
app.post("/api/setlists/:id/played", gigRoute((id, body) => markSetlistPlayed(db, id, body)));
app.put("/api/shows/:id/notes", gigRoute((id, body) => updateShowNotes(db, id, (body as { notes?: unknown }).notes)));
// Jam mode: the whole setlist with charts, lyrics on file, links and a drum loop per song. Read-only, no model.
app.get("/api/jam/:id", (c) => {
  const sheet = jamSheet(db, Number(c.req.param("id")));
  return sheet ? c.json(sheet) : c.json({ error: "No such setlist." }, 404);
});

app.get("/api/shows", (c) => c.json(recentShows(db, { limit: 50 })));
app.get("/api/setlists", (c) =>
  c.json(db.prepare("SELECT * FROM setlists ORDER BY created_at DESC").all().map((r) => ({ ...r, body: JSON.parse(String(r.body)) }))),
);

app.get("/api/actions", (c) => c.json(listPendingActions(db)));
app.post("/api/actions/:id/:decision", (c) => {
  const decision = c.req.param("decision");
  if (decision !== "confirm" && decision !== "reject") return c.json({ ok: false, message: "decision must be confirm or reject" }, 400);
  return c.json(resolveAction(db, c.req.param("id"), decision));
});

app.post("/api/upload", async (c) => {
  const body = await c.req.json<{ filename?: string; content?: string }>();
  if (!body.content || body.content.length > 100_000) return c.json({ status: "rejected", reasons: ["empty or too large"] }, 400);
  return c.json(ingestChart(db, String(body.filename ?? "upload.md").slice(0, 120), body.content));
});
app.get("/api/uploads", (c) =>
  c.json(db.prepare("SELECT * FROM uploads WHERE filename NOT IN (SELECT source_file FROM songs WHERE source_file IS NOT NULL) OR status != 'indexed' ORDER BY created_at DESC LIMIT 20").all()),
);
app.get("/api/demo-uploads", (c) => {
  const dir = "data/demo-uploads";
  return c.json(readdirSync(dir).map((f) => ({ filename: f, content: readFileSync(join(dir, f), "utf8") })));
});

app.get("/api/drums", (c) => {
  const style = (c.req.query("style") ?? "rock") as DrumStyle;
  if (!STYLES.includes(style)) return c.json({ error: `style must be one of ${STYLES.join(", ")}` }, 400);
  return c.json(makeDrumTrack({ style, bpm: Number(c.req.query("bpm") ?? 100), bars: Number(c.req.query("bars") ?? 8) }));
});

app.get("/api/traces", (c) => c.json(listTraces(db)));
app.get("/api/traces/:id", (c) => {
  const trace = getTrace(db, c.req.param("id"));
  return trace ? c.json(trace) : c.json({ error: "not found" }, 404);
});

app.get("/api/evals", (c) => {
  const dir = "evals/results";
  if (!existsSync(dir)) return c.json([]);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort().reverse().slice(0, 20);
  return c.json(files.map((f) => ({ file: f, ...JSON.parse(readFileSync(join(dir, f), "utf8")) })));
});

// Everything the how-it-works page shows, read from the running app so it can't drift.
app.get("/api/how", (c) => {
  const count = (table: string) => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);
  const datasets = Object.fromEntries(
    readdirSync("evals/datasets")
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => [f.replace(".jsonl", ""), readFileSync(join("evals/datasets", f), "utf8").split("\n").filter((l) => l.trim()).length]),
  );
  // Every run's summary (oldest first), so the page can quote real numbers for the current setup.
  const evalRuns = existsSync("evals/results")
    ? readdirSync("evals/results")
        .filter((f) => f.endsWith(".json"))
        .sort()
        .map((f) => {
          const run = JSON.parse(readFileSync(join("evals/results", f), "utf8"));
          return { suite: run.suite, label: run.label, started_at: run.started_at, summary: run.summary, models: run.models ?? null };
        })
    : [];
  return c.json({
    models: config.models,
    pricing: PRICING,
    web_search_usd: WEB_SEARCH_USD,
    prompt_versions: { agent: PROMPT_VERSION, planner: PLANNER_PROMPT_VERSION },
    retriever: config.retriever,
    limits: { agent_max_iterations: config.agentMaxIterations, planner_max_attempts: config.plannerMaxAttempts, max_input_chars: config.maxInputChars },
    tools: TOOL_CATALOG(),
    data: {
      songs: count("songs"),
      chunks: count("chunks"),
      lyrics: count("lyrics"),
      shows: count("shows"),
      drum_patterns: count("drum_patterns"),
      traces: count("traces"),
      quarantined_uploads: Number(db.prepare("SELECT count(*) AS n FROM uploads WHERE status = 'quarantined'").get()!.n),
    },
    lookup_domains: LOOKUP_DOMAINS,
    drum_styles: STYLES,
    datasets,
    eval_runs: evalRuns,
  });
});

// The page and its code are fetched fresh on every load (they're small), so after
// a deploy nobody runs yesterday's app.js against today's server. Drum samples,
// art and fonts rarely change and keep the browser's normal caching.
app.use("/*", async (c, next) => {
  await next();
  if (c.res.ok && /^\/$|\.(html|js|css)$/.test(c.req.path)) c.res.headers.set("cache-control", "no-cache");
});
app.use("/*", serveStatic({ root: "./public" }));

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`Roadie running at http://localhost:${info.port}  (LLM ${llm ? "configured" : "NOT configured: add ANTHROPIC_API_KEY to .env"})`);
});
