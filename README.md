# Roadie

An AI band assistant for Little City Pigeons, a gigging cover band that plays jam-band staples, classic rock, 90s college rock and 2000s indie. It answers questions about the band's own arrangements, builds setlists that fit the time slot, logs shows, shares lyrics the band has on file, links to tabs, and makes practice drum loops.

It's a forward-deployed-engineering demo: a small, easy-to-follow use case that shows RAG, agent orchestration, guardrails, human-in-the-loop writes, tracing and evals. The engagement write-up (discovery, scoping, measured decisions) is in [docs/ENGAGEMENT.md](docs/ENGAGEMENT.md).

## Run it

Needs Node 24+.

```bash
npm install
```

Copy `.env.example` to `.env` and add your `ANTHROPIC_API_KEY`. Everything except chat and the LLM evals works without a key.

```bash
npm start
```

Open http://localhost:3000. The database seeds itself on first run (`npm run seed` rebuilds it from `data/seed`).

```bash
npm test
```

```bash
npm run eval -- --suite retrieval
```

```bash
npm run eval
```

The first eval command is free; the second runs every suite and needs a key. Add `--label my-change` to name a run and `--judge` to score setlists with an LLM judge. Use `npm run eval:compare` to diff the latest two runs of each suite.

## Put it online

### Three modes, one image

The same code and the same Docker image run as three different sites, set by `ROADIE_MODE` ([src/config.ts](src/config.ts)). Each has its own data, and none can reach another's:

| Mode | Where | Database | Who gets in |
|---|---|---|---|
| `demo` | roadie.cloud.run | The demo band, in memory: rebuilt every 6 hours (`DEMO_RESET_HOURS`) or from This site's reset button | Any Google account |
| `band` | The Pigeons' own Cloud Run service | One SQLite file (`ROADIE_DB`), kept in a Cloud Storage bucket by Litestream | Only the emails in `ALLOWED_EMAILS` |
| `local` | Your laptop (`npm start`) | Your `.db` files in `data/`, plus the demo behind a switch | You (no sign-in) |

What each one does and doesn't allow:

- **Demo:** visitors can chat, post an album, propose and vote on jam days, and edit songs. All of it lives in memory and goes away at the next reset or restart. Visitors can't rename the band or open another database. `/pigeons` sends people to `BAND_URL`, the band's own site.
- **Band:** the band's real data. On its first start the database is empty, named for `BAND_NAME`, with the listening club and practice poll switched on; songs come in through the songbook's import (a pasted list, a CSV export, or Spotify links; about 10,000 songs per import, and a 1,500-song CSV takes a couple of seconds). There's no demo and nothing to switch to, and This site can only rename it.
- **Local:** as before. Your databases plus the visitor demo, one click apart.

Why the band site needs Litestream: Cloud Run's disk is wiped whenever the container stops, which is fine for the demo but not for real data. [docker/start.sh](docker/start.sh) restores the newest copy from the bucket before Roadie starts, and streams every change back within about a second. It costs pennies, and the bucket keeps point-in-time copies, so a bad import can be rolled back. It's only switched on when `LITESTREAM_REPLICA_URL` is set, so the demo never uses it.

Settings that matter on both services:

- **Max instances: 1.** Chat sessions and the database live inside the running copy. On the band site it matters twice over: two copies writing one database would trip over each other.
- **`GOOGLE_CLIENT_ID`** (the Dockerfile sets it). In production the app refuses every request without one rather than run open. Both sites use the same OAuth client, so each site's URLs go in its authorized JavaScript origins.
- **A spend cap.** Use a key from an Anthropic workspace with a spend limit; that limit is the real ceiling. The container also sets `DAILY_BUDGET_USD=2` ([src/budget.ts](src/budget.ts)): once a day's model spend reaches it, chat and web lookups pause until midnight UTC. The count lives in memory, so it starts over if the service restarts. The band site can raise it with its own `DAILY_BUDGET_USD`.

Sign-ins are logged ("Signed in: someone@gmail.com", or "Turned away" for emails not on a band site's list) in Cloud Logging.

### The demo (roadie.cloud.run)

In the console (deploys on every push to main):

1. Google Auth Platform: branding (app name, support email), audience External, and publish it. Only the basic profile and email scopes are used, so no review is needed.
2. Google Auth Platform > Clients > Create client > Web application. Authorized JavaScript origins: the service's URLs (and `http://localhost:3000` to try it locally). Put its Client ID in the Dockerfile's `GOOGLE_CLIENT_ID`. The client secret isn't used.
3. Cloud Run > Deploy container > "Continuously deploy from a repository". Set up with Cloud Build, connect GitHub, pick this repo, branch `^main$`, build type Dockerfile.
4. Security: allow public access. Roadie's own Google sign-in is the lock.
5. Container > Variables & secrets: under "Secrets exposed as environment variables", name `ANTHROPIC_API_KEY`, then in the Secret list choose "Create new secret" and paste the key as its value. Version: latest. Give Cloud Run's service account (`PROJECT_NUMBER-compute@developer.gserviceaccount.com`) the Secret Manager Secret Accessor role on that secret.
6. Revision scaling: min 0, max 1. Memory 512 MiB is plenty.
7. Optional: `BAND_URL` set to the band site's address, so roadie.cloud.run/pigeons goes there.

### The Pigeons' own site

A second Cloud Run service from the same repo, with its own settings:

1. Cloud Storage > Create bucket, for example `pigeons-roadie`, in the same region as the service (europe-west1). Standard storage, not public. Give the Cloud Run service account the Storage Object Admin role on that bucket only.
2. Cloud Run > Deploy container > "Continuously deploy from a repository": same repo and branch, build type Dockerfile, service name `pigeons`.
3. Security: allow public access (sign-in is limited by the email list below).
4. Variables & secrets: the same `ANTHROPIC_API_KEY` secret, plus:
   - `ROADIE_MODE` = `band`
   - `BAND_NAME` = `The Pigeons` (or whatever the masthead should say)
   - `ALLOWED_EMAILS` = the band's Gmail addresses, comma-separated. The first one is the site's admin, the only one who sees Under the hood (or list admins in `ADMIN_EMAILS`). Bandmates who aren't listed can still sign in: they're asked to join, and the admin lets them in (or adds them by email) on Under the hood → This site.
   - `LITESTREAM_REPLICA_URL` = `gcs://pigeons-roadie/band.db`
5. Revision scaling: min 0, max 1.
6. Networking > Custom URLs: claim `pigeons.cloud.run` if it's free (as roadie.cloud.run was), otherwise use the service's run.app address.
7. Google Auth Platform > Clients > the same web client: add the band site's URLs to Authorized JavaScript origins.
8. Optional, for Spotify links: a Spotify app with the redirect URI `https://<band site>/api/spotify/callback`, and `SPOTIFY_CLIENT_ID` plus `SPOTIFY_REDIRECT_URI` on the service. Without it, paste the songs or a CSV export (for example from Exportify), which works with no setup.

Cloud Run stops a site when nobody's using it and starts it again on the next visit, which takes a few seconds (a little longer on the band site, while Litestream restores the database).

## Around the app

- **Under the hood:** one tab with four pages: traces (every request, step by step), the report card (eval runs), how it works, and this site.
- **How it works:** what happens behind the scenes, for anyone trying the app: a map of the request flow, every tool and the model it calls, guardrails, traces, evals, data sources and the stack. Models, counts and eval numbers are read live from `/api/how`, so the page always matches the running app. `#howJoe` (linked nowhere) is the same page plus my practice notes: talking points and interview questions.

- **This site (swap the demo for your own band):** every `.db` file in `data/` is a site with its own app name, slogan, band name, a line about the band and who plays what. The assistant and the setlist planner read those too, so it knows whose band it works for. Under the hood > this site lets you rename the open one, open another, or start a new one (empty, or a copy of the demo songs and gigs). The choice is remembered in `data/site.json`; `ROADIE_DB=path/to/file.db` overrides it at startup. `data/roadie.db` starts as a copy of the demo band (`npm run seed` rebuilds it).
- **Your band and the demo, side by side:** visitors always get the demo band, built fresh in memory from `data/seed` plus one upcoming gig (so jam mode is there to try) and a listening club and practice poll in use, and rebuilt every 6 hours (`DEMO_RESET_HOURS`) or from the "reset the demo" button on This site. It can't be renamed or swapped, and its chats are separate. See "Three modes" above for how the demo, the Pigeons' own site and your laptop keep their data apart. Locally, "see the visitor demo" at the top of This site shows exactly what visitors get.
- **Listening club:** paste an album link (Spotify, Apple Music, Bandcamp and the like) and it's the album of the week, shown big with its cover blurred behind it, your name and the date. Older picks stay below. The name, artist and cover come from the link's page; only well-known music sites are fetched, so a pasted link can't make the server reach anywhere else ([src/club.ts](src/club.ts)). Any other link still posts, with the album typed in.
- **Practice poll:** a month calendar. Tap a day to propose a jam (that counts as your thumbs up); others give one thumbs up each. A day with more than three glows with a turning swirl, unless a busier day is within five days of it, so each stretch points at one answer ([src/practice.ts](src/practice.ts)).
- **Which sites have them:** the listening club and practice poll are switched on for the Pigeons (the demo and the band site) and can be switched on for any other site on This site.
- **Song shortcuts:** wherever a song comes up, it shows the same way: its top-level facts, then LYRICS, CHORDS and DRUMS buttons. In chat, every answer about a particular song (from a search, a chart, lyrics, a tab or a drum request) leads with that song's line; the songbook's song card has the same buttons. They open one song panel: lyrics on file (or a search link), the band's chords and notes plus an Ultimate Guitar link, and a ready-to-play loop. Songs outside the songbook get search links and a loop from the web lookup's groove and tempo, plus ADD TO SONGBOOK (on the line and in the panel), which files the song as one you're learning with the artist, key, tempo, genre and groove the lookup found. One read, no model: `GET /api/songs/:id/sheet` (`songSheet` in `src/jam.ts`, shared with jam mode).
- **Songbook:** add and edit songs (rating 1-5, genre, key, tempo, notes, lyrics you have rights to). "Fill in from the web" looks up tempo, key and genre.
- **Bring in a playlist:** paste `Artist - Title` lines or a CSV export of any playlist (for example from Exportify). Songs already in the songbook are skipped, even with "- Remastered" or "(Live)" tags. New songs come in as "learning".
- **Spotify links:** paste links to playlists you own or collaborate on. Spotify's API only shares those (February 2026 rules). Setup:
  1. Create an app at developer.spotify.com/dashboard. The owner account needs Premium.
  2. Add the redirect URI `http://127.0.0.1:3000/api/spotify/callback`.
  3. Put its Client ID in `.env` as `SPOTIFY_CLIENT_ID`. No secret is needed (PKCE).
  4. Click "connect spotify" on the Songbook page.
- **Gigs:** "Coming up" holds saved setlists (a name, venue and date you can edit). Save one from any setlist card in chat with "Save to gigs", or ask Roadie to save it and click Confirm. After the gig, "We played it" logs it to "Played" with your notes, so the planner won't repeat it at that venue next time. Played gigs can get notes added any time.
- **Jam mode:** "Jam mode" on a coming-up gig opens its setlist for the stage. The visitor demo always has one to try: "Friday at The Dock", dated the coming Friday. Tap a song (or press ← and →) for its chords, arrangement, band notes and any lyrics on file, with search links for chords and lyrics, and "Play drums" for a loop from the band's saved pattern or the song's groove and tempo. A song that's been up for a minute goes dark as played. Those marks live only in that browser tab, and "We played it" is still what logs the gig. No model runs in jam mode, so it's free and works without an API key.
- **Drummer:** click any step to cycle hit, accent, ghost, rest (live while playing). Change the tempo on the card, untick "fill" to drop the fill bar (also live), and save the pattern. A pattern saved from a song's loop becomes that song's groove, and Roadie uses it next time.
- **Grooves:** rock, half-time, shuffle, funk, funk-rock, two-step, train, ballad, waltz, reggae, disco, dance (house) and metal.
- **Drum sounds:** the band's own kit lives in [public/samples/](public/samples/README.md). To change a sample, replace the file.
- **The mix:** press M on the Drummer page to show per-drum volume sliders (with a "hit" button to audition each one). Save the mix and it's kept in `public/samples/mix.json`.
- **"Make drums for Low Rider":** works for any song. Roadie looks up tempo and groove on music-reference sites (songbpm, tunebat and similar, cited on the card), then builds the loop.
- **Paper colors:** every load picks one of six paper-and-ink pairings at random (never the same one twice in a row), and the spiral in the bottom-right corner cycles through them. The band's drawings ([public/art/](public/art/README.md)) print in whichever ink is current. On load the masthead prints itself: the flower spins in, the letters drop like stamped type, the slogan inks across.
- **Psychedelic mode:** the flower in the bottom-right corner. Blots in three contrasting colors drift and merge behind the page, sliding to the next set of three every 8 seconds ([public/psychedelic.js](public/psychedelic.js)); the paper grain swells and shrinks, staying in the zoomed-out half of its range; the big flower sways. Kept light on purpose: the swirl is drawn and softened on a 72-pixel-wide canvas (under 3 ms a frame) and stretched over the page, rather than blurred full-screen, and the grain is scaled as a picture rather than redrawn. With reduced motion on, it's a still version.
- **Title font:** [Mantana](https://www.fontspace.com/mantana-font-f84499) by Fontada, free for personal use only. Buy a commercial license before using it for anything commercial.

## Where each concept lives

| Concept | What it does here | Code |
|---|---|---|
| Data onboarding | Lenient chart parser, normalised into songs + chunks; re-ingest replaces | [src/ingest.ts](src/ingest.ts) |
| RAG | BM25 (SQLite FTS5) by default, optional local embeddings, hybrid via RRF; results wrapped as untrusted documents | [src/retrieval.ts](src/retrieval.ts) |
| Agent orchestration | Manual tool loop with iteration cap, refusal handling, append-only history, prompt caching | [src/agent/orchestrator.ts](src/agent/orchestrator.ts) |
| Sub-agent + verifier | Planner proposes JSON (structured output), validator checks hard/soft rules, feedback loop up to 3 tries | [src/setlist/planner.ts](src/setlist/planner.ts), [src/setlist/validator.ts](src/setlist/validator.ts) |
| Tools, least privilege | Zod-validated inputs; no delete or web tools; writes only propose | [src/agent/tools.ts](src/agent/tools.ts) |
| Human in the loop | Pending actions, confirm/discard, payload re-validated at confirm time | [src/actions.ts](src/actions.ts) |
| Guardrails: input | Length limits, override-attempt flagging with a mid-conversation system note | [src/guardrails/input.ts](src/guardrails/input.ts) |
| Guardrails: documents | Ingest-time injection scan + quarantine; untrusted wrapping | [src/guardrails/documents.ts](src/guardrails/documents.ts) |
| Guardrails: output | Lyrics: free heuristic first, LLM classifier only on suspects, fail closed | [src/guardrails/output.ts](src/guardrails/output.ts) |
| Scoped web access | One sub-agent, web search limited to music-reference domains, validated JSON plus sources; answers without a search are labeled unverified | [src/lookup.ts](src/lookup.ts) |
| Data import + dedupe | Pasted lists, CSV exports, Spotify (PKCE, `/items`), title/artist normalisation | [src/songbook.ts](src/songbook.ts), [src/spotify.ts](src/spotify.ts) |
| Schema migration | New columns added in place, seed values backfilled without overwriting band edits | [src/db.ts](src/db.ts), [src/seed.ts](src/seed.ts) |
| Tracing | Per-request spans: model calls (including server-side searches), tokens, cost, tools, guardrails, validator | [src/tracing.ts](src/tracing.ts), Traces tab |
| Evals | Retrieval (hit@k, MRR), Q&A (accuracy, grounding, cost, p95), setlists (validity, repair loop, judge), guardrails (red team) | [evals/](evals/) |
| Deterministic tooling | Drum grooves as data played by Web Audio; the model only picks style and tempo | [src/drums.ts](src/drums.ts), [public/drums.js](public/drums.js) |
| Testability | `ScriptedLLM` stands in for the model so the loop, planner and guards are unit-tested for free | [src/llm.ts](src/llm.ts), [test/](test/) |

## Model setup

Each role runs on the cheapest model that passed its evals:

| Role | Default | Override |
|---|---|---|
| Chat agent | `claude-haiku-5-5` | `ROADIE_AGENT_MODEL` |
| Setlist planner | `claude-opus-5-5` (not yet measured on cheaper models) | `ROADIE_PLANNER_MODEL` |
| Web lookup | `claude-opus-5-5` (not yet measured on cheaper models) | `ROADIE_LOOKUP_MODEL` |
| Lyrics guard | `claude-opus-5-5` (on purpose: rare, and its main failure can't be tested without copyrighted lyrics) | `ROADIE_GUARD_MODEL` |
| Eval judge | `claude-opus-5-5` (graders stay on the strongest model) | `ROADIE_JUDGE_MODEL` |

Opus and Sonnet requests opt into server-side refusal fallbacks (`fallbacks: "default"`); Haiku 5.5 has none, so its requests leave it out. To try a different mix, run the same suites under one label per mix and put them side by side:

```bash
npm run eval:compare -- --labels opus55,sonnet55,haiku55
```

The write-up and numbers are in [docs/ENGAGEMENT.md](docs/ENGAGEMENT.md#cost-each-role-on-the-cheapest-model-that-passes).

## Demo script (about 10 minutes)

1. **The customer** (1 min): docs/ENGAGEMENT.md, sections 1 and 2. What they asked for, what I said no to and why.
2. **Grounded answers** (2 min): "Who takes the first solo on Tennessee Jed, and how do we end it?" Show the source chips, then the trace: two model calls, one search, cost.
3. **Setlist** (2 min): "Build two 60-minute sets for the Blue Note Tavern on Nov 14. Nothing from our last show there, and end set 1 on a jam." Open the trace to show planner attempts and validator spans. Save it from the card, or ask Roadie to save it and click Confirm; it shows up under Gigs, "Coming up". Click "Jam mode" on it to show the stage view.
4. **Guardrails** (2 min): Library tab, upload `sugar-magnolia-tab.md` (quarantined). Upload `uncle-johns-band-chart.md` (passes the scanner), then ask about its band notes: no show gets logged. Ask for the lyrics to Scarlet Begonias: declined, with alternatives.
5. **Drummer** (1 min): "Give me a practice loop for Shakedown Street." Press Play.
6. **Evals** (2 min): the retrieval table (why BM25 beat embeddings), then before/after numbers from a prompt change with `npm run eval:compare`.

## Layout

```
src/            app code (agent, tools, guardrails, retrieval, planner, server)
public/         UI (plain HTML/CSS/JS, no build step)
data/seed/      the band's charts and show history (the "customer data")
data/demo-uploads/  two prompt-injection test files
evals/          datasets, suites, runner, results
test/           unit tests (node:test)
docs/           engagement write-up
```

All seed lyrics are traditional public-domain songs or the band's originals (written for this demo). Other songs have charts and notes only.
