// Sign in with Google for the live demo. With GOOGLE_CLIENT_ID set, any Google
// account can get in: the login page's Google button hands back an ID token,
// Google's library checks it, and a signed cookie remembers the visitor. Until
// then every page and API call is refused. Locally (unset) nothing changes; in
// production (NODE_ENV=production) a missing client ID locks everything instead
// of leaving the site open. Spend is capped separately (src/budget.ts).

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Context, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { OAuth2Client } from "google-auth-library";

const COOKIE = "roadie_session";
const DAYS = 30;

/** What the login page itself needs, open to everyone. */
const OPEN = ["/login", "/api/login", "/styles.css", "/fonts/", "/art/"];

/** Checks a Google ID token and returns the verified email, or throws. */
export type VerifyToken = (credential: string) => Promise<string>;

export function googleVerifier(clientId: string): VerifyToken {
  const client = new OAuth2Client();
  return async (credential) => {
    const payload = (await client.verifyIdToken({ idToken: credential, audience: clientId })).getPayload();
    if (!payload?.email || !payload.email_verified) throw new Error("Google didn't confirm an email for this account.");
    return payload.email;
  };
}

// The cookie is the email and an expiry, signed. The key comes from the API key
// (already a server-only secret) so sessions survive restarts; rotating the key
// signs everyone out. Without one, a random key lasts until the next restart.
function sessionKey(): Buffer {
  const seed = process.env.ANTHROPIC_API_KEY;
  return seed ? createHmac("sha256", seed).update("roadie-session").digest() : randomBytes(32);
}

const sign = (key: Buffer, body: string) => createHmac("sha256", key).update(body).digest("base64url");

function readSession(key: Buffer, value: string | undefined, now = Date.now()): string | null {
  const [body, mac] = (value ?? "").split(".");
  if (!body || !mac) return null;
  const want = Buffer.from(sign(key, body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const { email, exp } = JSON.parse(Buffer.from(body, "base64url").toString()) as { email: string; exp: number };
  return exp > now ? email : null;
}

const isHttps = (c: Context) => c.req.header("x-forwarded-proto") === "https" || new URL(c.req.url).protocol === "https:";

export function requireGoogleSignIn(app: Hono, opts: { clientId: string | null; production: boolean; appName: () => string; verify?: VerifyToken }) {
  const { clientId } = opts;
  if (!clientId) {
    if (opts.production) app.use("*", async (c) => c.text("Sign-in isn't set up: add GOOGLE_CLIENT_ID to the service.", 503));
    return;
  }
  const verify = opts.verify ?? googleVerifier(clientId);
  const key = sessionKey();

  app.use("*", async (c, next) => {
    const path = c.req.path;
    if (OPEN.some((p) => (p.endsWith("/") ? path.startsWith(p) : path === p))) return next();
    if (readSession(key, getCookie(c, COOKIE))) return next();
    if (path.startsWith("/api/")) return c.json({ error: "Sign in first.", login: "/login" }, 401);
    return c.redirect("/login");
  });

  const page = readFileSync(new URL("./login.html", import.meta.url), "utf8");
  app.get("/login", (c) => c.html(page.replaceAll("{{app}}", escapeHtml(opts.appName())).replaceAll("{{client_id}}", escapeHtml(clientId))));

  app.post("/api/login", async (c) => {
    const body = await c.req.json<{ credential?: unknown }>().catch(() => ({ credential: "" }));
    let email: string;
    try {
      email = await verify(String(body.credential ?? ""));
    } catch {
      return c.json({ error: "Google sign-in didn't go through. Try again." }, 401);
    }
    const cookieBody = Buffer.from(JSON.stringify({ email, exp: Date.now() + DAYS * 86_400_000 })).toString("base64url");
    setCookie(c, COOKIE, `${cookieBody}.${sign(key, cookieBody)}`, { httpOnly: true, sameSite: "Lax", secure: isHttps(c), path: "/", maxAge: DAYS * 86_400 });
    // Shows up in Cloud Logging, so you can see who's been trying the demo.
    console.log(`Signed in: ${email}`);
    return c.json({ ok: true });
  });
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
