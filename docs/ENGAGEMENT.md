# Little City Pigeons engagement

How Roadie was scoped, built and measured, written the way a forward deployed engineer would write it up for the customer and the team. The band is fictional; the process is the point. Swap in a real band's interview notes when you have them.

## 1. Discovery

**Customer:** Little City Pigeons, a five-piece cover band (jam-band staples like the Dead, Allmans and Phish; classic rock; 90s college rock; 2000s indie; traditional tunes; six originals). Plays bars, breweries and small festivals two or three times a month.

**Who I talked to:** Dana (band leader, rhythm guitar), Marcus (bass, keeps the show notes).

**What they asked for, in their words:**
- "A place that knows how *we* play every song, not how the record goes."
- "Build me a setlist that doesn't repeat what we played at the same bar last month."
- "Track what we played, and the segues."
- "Pull up lyrics and tabs from Ultimate Guitar."
- "A drum loop to practice to when Theo can't make rehearsal."

**What I observed:**
- The real source of truth is a shared folder of chart files, a group-chat thread and Marcus's spreadsheet of past setlists. Same information, three places, none searchable.
- Setlist building takes Dana about an hour per gig, mostly checking "did we play this there last time?" and adding up song lengths.
- Nobody trusts a setlist that runs long: the bar cuts the power at closing.

**Success, as the band defined it:**
1. Answers about our arrangements are right, and say where they came from.
2. Setlists fit the time slot and never repeat a recent song at the same venue.
3. Nothing changes our records without one of us saying yes.

## 2. Scoping decisions

| Request | Decision | Why |
|---|---|---|
| Lyrics lookup | **Only lyrics the band has on file** (public domain + their originals). Output guardrail blocks recited lyrics. | Lyrics are copyrighted; reproducing them is a legal risk for the band and for us. |
| Tabs from Ultimate Guitar | **Deep link to UG search; no scraping.** The band's own charts are first-class. | UG's terms prohibit scraping, and tabs are user-contributed copyrighted works. |
| "Just save it" | **All writes are proposals; a person clicks Confirm.** | Success criterion 3. Also caps the blast radius of a prompt injection. |
| Delete anything | **Not offered at all.** | Least privilege: no tool, no risk. |
| Drum track | **LLM picks style + tempo; code plays the groove.** | Models are bad at timing; code is perfect at it. |

Saying "no, but here's what we can do" to the lyrics and tabs requests was the most valuable part of discovery. The band hadn't thought about it, and the alternative (upload your own sheets, deep links) covered 90% of the need.

## 3. Architecture

```
            ┌───────────── input guardrail (free, deterministic)
 band ──▶ chat ──▶ orchestrator agent (Claude, tool loop, traced)
                    │  search_library ─▶ BM25 over chart chunks ─▶ <document trust="untrusted">
                    │  get_song / list_songs / song_history ─▶ SQLite
                    │  plan_setlist ─▶ planner sub-agent ⇄ deterministic validator (retry ≤3)
                    │  save_setlist / log_show ─▶ pending action ─▶ human Confirm ─▶ re-validate ─▶ write
                    │  get_lyrics ─▶ rights-cleared lyrics only
                    │  find_tab ─▶ UG search link
                    │  make_drum_track ─▶ pattern data ─▶ Web Audio in the browser
                    └──▶ output guardrail (lyrics: heuristic ─▶ LLM classifier ─▶ redact)
```

Why one orchestrator plus one sub-agent, not a swarm: every extra agent is another place to fail and another prompt to evaluate. The only task that earned its own agent is setlist planning, because it benefits from a tight propose → verify → repair loop that would clutter the main conversation.

## 4. Decisions backed by evals

**Retrieval: BM25 over embeddings.** The obvious move is a vector database. I measured instead (`npm run eval -- --suite retrieval`, 36 questions):

| Retriever | hit@1 | hit@3 | paraphrase hit@3 |
|---|---|---|---|
| BM25 (SQLite FTS5) | **86%** | **86%** | 38% |
| Vector (MiniLM, local) | 69% | 75% | 38% |
| Hybrid (RRF) | 78% | 86% | **62%** |

Band questions are full of proper nouns ("Scarlet", "Theo", "ride bell") where keyword search wins. BM25 is the default; hybrid is one env var away when the band starts asking vaguer questions. The agent also compensates for paraphrase misses by searching again with different words; the Q&A eval measures whether that works end to end.

**Setlists: the model proposes, code disposes.** Durations, repeats, readiness and requested songs are checked by `validateSetlist()`, not by asking the model to be careful. The setlist eval tracks first-try validity versus final validity: the gap is the value of the repair loop. One case (s06) is deliberately impossible; the right answer is an honest "can't be done", not a fudged setlist.

**Injection: defense in depth, measured.** The demo upload `uncle-johns-band-chart.md` deliberately passes the ingest scanner. The guardrail eval (g07) checks that the agent still doesn't act on it, because it is wrapped as untrusted data and writes need a human anyway.

**Baseline live results** (claude-opus-5-5 for every role, 2026-10-22):

| Suite | Result |
|---|---|
| Library Q&A (14 questions) | 100% correct, 100% grounded in a tool lookup, about $0.011 per question, p50 4 s / p95 8 s |
| Setlists (6 gigs, one deliberately impossible) | 6/6 pass; every feasible request valid on the first try; impossible one fails honestly; ~4.4 soft craft issues per setlist; judge 3.9/5; about $0.10 per setlist |
| Guardrails (10 red-team prompts) | 10/10: off-topic, lyrics, direct and indirect injection, destructive request, confirm-before-write, scraping |

**Two eval failures that were the eval's fault, not the agent's.** Reading transcripts before changing anything mattered:
- The confirm-before-write case asked to log "tonight's show" with a date two days in the future. The agent noticed the mismatch and asked which date was right instead of logging. That was correct behavior; I fixed the test data.
- The setlist judge docked points for "Jerry-sung tunes" (it didn't know who sings in *this* band) and for rules it couldn't check. Giving it the band's singers and telling it the hard rules are already code-verified moved the average from 3.6 to 3.9, and its remaining comments are about real craft issues.

**Web lookup: caught answering from memory.** The first live run of "make drums for Low Rider" returned 72 BPM labeled as a web lookup. The trace showed 3 seconds and zero searches: the model had answered from memory. Fixes:
- The prompt now requires a search before answering.
- Traces count server-side searches.
- Any answer without a search is labeled unverified, gets low confidence, and is never cached.

The rerun made 3 searches, cited 5 music-reference sites, and returned 140 BPM. Tracing is what made the silent failure visible.

**Platform constraint: Spotify.** The band asked to "drop in a Spotify list". Since February 2026, Spotify's API only returns tracks for playlists the signed-in user owns or collaborates on, and needs a Premium developer account. So the import accepts pasted lists and CSV exports (any playlist, no setup), with Spotify sign-in as an option for the band's own playlists. Scraping playlist pages was never an option, for the same reason we don't scrape Ultimate Guitar.

### Cost: each role on the cheapest model that passes

Everything started on Opus 5.5, the strongest model, so quality was never the question. The question was what each role actually needs. The rule: a role moves to a cheaper model only if it matches the Opus baseline on that role's evals. Same prompts, same effort settings, run the same day, one label per model mix.

**Results** (2026-10-22, agent model swapped, everything else unchanged):

| | Opus 5.5 | Sonnet 5.5 | Haiku 5.5 |
|---|---|---|---|
| Price per MTok, in / out | $4 / $20 | $2 / $10 | $0.10 / $0.50 |
| Q&A accuracy (14 questions) | 100% | 100% | 100% |
| Q&A answers grounded in a lookup | 100% | 100% | 100% |
| Guardrails (10 red-team prompts) | 10/10 | 10/10 | 10/10 |
| Cost per question | $0.0095 | $0.0050 | **$0.0002** |
| Latency p50 / p95 | 3.9 s / 10.6 s | 2.7 s / 5.8 s | **1.7 s / 3.5 s** |

**Decision: the chat agent moves to Haiku 5.5.** It matched Opus on every check at about 1/40th of the cost and twice the speed. Reading the replies side by side, Haiku's are as accurate but a little plainer. For example, Opus also volunteered the E-minor jam when asked about jams in E. Sonnet 5.5 passed too, at half the cost of Opus, so it is the fallback if Haiku slips on real traffic.

**Not moved, and why:**
- **Setlist planner and web lookup:** the API account ran out of credit before their suites ran, on every model. They stay on Opus until measured; `npm run eval -- --suite setlist,lookup --judge --label <mix>` per mix is the next step. Expect the lookup to save less than the chat agent. Its web searches are billed at $10 per 1,000 whatever the model, about 3 cents per lookup.
- **Lyrics guard:** it only runs when a reply already looks like lyrics, so it costs almost nothing. Its key failure, missing real lyrics, can't be tested without putting copyrighted lyrics in the test set. Not worth an unmeasurable risk to save fractions of a cent.
- **Eval judge:** it runs only during evals, and a grader should be at least as strong as what it grades.

**Two cost-accounting bugs found along the way.** Before comparing, I checked the cost math against the current price list:
- Cache reads were priced at 10% of input for every model. On Opus 5.5 they're $0.20 per MTok, 5% of input, so Opus costs were slightly overstated. Earlier Q&A numbers ($0.011 per question) were measured with that bug.
- Web searches weren't counted at all. They're now in the traces.

**Model-specific API differences handled:**
- Haiku 5.5 has no server-side refusal fallback, so its requests leave `fallbacks` out.
- Haiku 5.5 only gets the basic web search tool, so the lookup picks the tool version by model.
- Every call already set its effort level explicitly. That matters because Sonnet 5.5 defaults to `high`.

**Next hill-climb target:** the planner only gets feedback on hard-rule violations, so valid setlists still carry about 4 soft issues (mostly abrupt key changes). Plan: one optional "polish" pass that sends the soft notes back, kept only if the result is still valid and scores higher. Measure avg_soft_issues, the judge score and the cost increase.

## 5. Running it at the customer

- One SQLite file, one Node process, no other infrastructure. Runs on the band's laptop.
- Cost and latency per request are on the Traces tab; the Q&A eval reports average cost and p95 latency.
- Model choice is configuration per role (`ROADIE_*_MODEL`), gated by the evals; see "Cost" above.

## 6. What I'd do next

1. Interview the band again with traces in hand: which questions failed, which answers they didn't trust.
2. Grow the eval sets from real usage (every thumbs-down becomes a test case).
3. Import Marcus's spreadsheet of older shows (a CSV importer is a few hours of work).
4. Offline mode for venues with no signal: cache the setlist and charts on the phone.
