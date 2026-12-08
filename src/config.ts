// Central configuration. Everything a customer deployment would want to tune
// lives here and can be overridden with environment variables.

export const config = {
  /** The demo database. Other sites' databases live beside it; src/site.ts picks which one opens. */
  dbPath: process.env.ROADIE_DB ?? "data/roadie.db",
  dataDir: process.env.ROADIE_DATA_DIR ?? "data",
  seedDir: process.env.ROADIE_SEED_DIR ?? "data/seed",
  port: Number(process.env.PORT ?? 3000),
  /**
   * Which copy of the app this is (README, "Three modes"):
   * - "demo": the public demo, roadie.cloud.run. Only the demo band, in memory, reset on a timer.
   * - "band": a real band's own site (the Pigeons). One database file, kept by Litestream; no demo.
   * - "local": your machine. Your database files, plus a switch to view the demo.
   */
  mode: siteMode(),
  /** Band mode: the one database file (Litestream backs it up to Cloud Storage on Cloud Run). */
  bandDbPath: process.env.ROADIE_DB ?? "data/band.db",
  /** Band mode, first start: the name on the new, empty site. Editable afterwards on This site. */
  bandName: process.env.BAND_NAME ?? "Little City Pigeons",
  /** Who may sign in (comma-separated emails). Empty means any Google account, as on the demo. */
  allowedEmails: (process.env.ALLOWED_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean),
  /**
   * Band mode: who sees Under the hood (traces, report card, how it works, site
   * settings). Comma-separated; unset means the first email in ALLOWED_EMAILS.
   */
  adminEmails: (process.env.ADMIN_EMAILS ?? process.env.ALLOWED_EMAILS?.split(",")[0] ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean),
  /** Demo mode: where /pigeons sends people, the band's own site. */
  bandUrl: process.env.BAND_URL || null,
  /** Locally there's no sign-in; posts and votes go under this name. */
  localName: process.env.OWNER_NAME ?? "You",
  /** How often the demo is rebuilt from the seed. */
  demoResetHours: Number(process.env.DEMO_RESET_HOURS) || 6,
  /** Live demo: Sign in with Google (src/access.ts). Unset locally means no sign-in. */
  googleClientId: process.env.GOOGLE_CLIENT_ID || null,
  /** Live demo: chat and web lookups pause for the day once model spend reaches this (src/budget.ts). Unset means no cap. */
  dailyBudgetUsd: Number(process.env.DAILY_BUDGET_USD) || null,
  models: {
    // Each role runs on the cheapest model that passed its evals (docs/ENGAGEMENT.md,
    // "Cost"). The agent moved to Haiku 5.5 after matching Opus 5.5 on Q&A and
    // guardrails at about 1/40th of the cost. The planner and lookup stay on Opus
    // until their suites are run on the cheaper models; the guard and judge stay on
    // Opus on purpose.
    agent: process.env.ROADIE_AGENT_MODEL ?? "claude-haiku-5-5",
    planner: process.env.ROADIE_PLANNER_MODEL ?? "claude-opus-5-5",
    guard: process.env.ROADIE_GUARD_MODEL ?? "claude-opus-5-5",
    judge: process.env.ROADIE_JUDGE_MODEL ?? "claude-opus-5-5",
    lookup: process.env.ROADIE_LOOKUP_MODEL ?? "claude-opus-5-5",
  },
  retriever: (process.env.ROADIE_RETRIEVER ?? "bm25") as RetrieverName,
  agentMaxIterations: 8,
  plannerMaxAttempts: 3,
  maxInputChars: 4000,
};

export type RetrieverName = "bm25" | "vector" | "hybrid";
export type SiteMode = "demo" | "band" | "local";

function siteMode(): SiteMode {
  const mode = process.env.ROADIE_MODE;
  if (mode === "demo" || mode === "band" || mode === "local") return mode;
  // The live demo was first set up with this flag.
  return process.env.ROADIE_PUBLIC_DEMO === "1" ? "demo" : "local";
}

// USD per million tokens, used by tracing to show cost per request. Cache writes
// (5-minute) are 1.25x input on all three. Haiku's rates are for prompts up to
// 100K tokens, which every Roadie request is.
export const PRICING: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.2 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
};

/** Server-side web search is billed per search, on top of tokens, whatever the model. */
export const WEB_SEARCH_USD = 10 / 1000;

/** Haiku 5.5 has no server-side refusal fallback and only the basic web search tool. */
export const isHaiku = (model: string) => model.startsWith("claude-haiku");

export function hasCredentials(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}
