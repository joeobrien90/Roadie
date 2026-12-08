// Sign in with Google for the live sites. With GOOGLE_CLIENT_ID set, any Google
// account can get in (the demo), or only the emails in ALLOWED_EMAILS (a band's
// own site): the login page's Google button hands back an ID token,
// Google's library checks it, and a signed cookie remembers the visitor. Until
// then every page and API call is refused. Locally (unset) nothing changes; in
// production (NODE_ENV=production) a missing client ID locks everything instead
// of leaving the site open. Spend is capped separately (src/budget.ts).
//
// The signed-in person's name and email go with every request (userOf), so the
// listening club and practice poll know who posted and who voted. Locally there's
// no sign-in, and everything goes under OWNER_NAME.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Context, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { OAuth2Client } from "google-auth-library";
import { config } from "./config.ts";

export interface User {
  email: string;
  name: string;
}

/** Who's making this request. Locally (no sign-in) that's you. */
export function userOf(c: Context): User {
  return ((c as unknown as { get(key: string): unknown }).get("user") as User | undefined) ?? { email: "local", name: config.localName };
}
/**
 * Whether this person sees Under the hood. On a band site that's the admin emails
 * (config.adminEmails); on the demo and on your own machine, everyone.
 */
export function isAdmin(user: User): boolean {
  if (config.mode !== "band" || user.email === "local") return true;
  return config.adminEmails.includes(user.email.toLowerCase());
}

/** Anyone, when the list is empty (the demo); otherwise only the emails on it (a band's own site). */
const allowedBy = (list: string[]) => (email: string) => list.length === 0 || list.includes(email.toLowerCase());

/** A band site's own member list (src/members.ts), on top of ALLOWED_EMAILS. */
export interface MemberList {
  isMember(email: string): boolean;
  /** Saves a request to join; false when too many are already waiting. */
  askToJoin(user: User): boolean;
}

const COOKIE = "roadie_session";
const DAYS = 30;

/** What the login page itself needs, open to everyone. */
const OPEN = ["/login", "/api/login", "/styles.css", "/fonts/", "/art/"];

/** Checks a Google ID token and returns the verified person, or throws. */
export type VerifyToken = (credential: string) => Promise<User>;

export function googleVerifier(clientId: string): VerifyToken {
  const client = new OAuth2Client();
  return async (credential) => {
    const payload = (await client.verifyIdToken({ idToken: credential, audience: clientId })).getPayload();
    if (!payload?.email || !payload.email_verified) throw new Error("Google didn't confirm an email for this account.");
    return { email: payload.email, name: payload.given_name || payload.name || payload.email.split("@")[0] };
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

function readSession(key: Buffer, value: string | undefined, allowed: (email: string) => boolean, now = Date.now()): User | null {
  const [body, mac] = (value ?? "").split(".");
  if (!body || !mac) return null;
  const want = Buffer.from(sign(key, body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const { email, name, exp } = JSON.parse(Buffer.from(body, "base64url").toString()) as { email: string; name?: string; exp: number };
  // A cookie from before the allowlist changed doesn't outlive it.
  return exp > now && allowed(email) ? { email, name: name || email.split("@")[0] } : null;
}

const isHttps = (c: Context) => c.req.header("x-forwarded-proto") === "https" || new URL(c.req.url).protocol === "https:";

export function requireGoogleSignIn(
  app: Hono,
  opts: { clientId: string | null; production: boolean; appName: () => string; verify?: VerifyToken; allowedEmails?: string[]; members?: MemberList; prompt?: string },
) {
  const { clientId, members } = opts;
  const fixed = (opts.allowedEmails ?? config.allowedEmails).map((e) => e.toLowerCase());
  const onFixedList = allowedBy(fixed);
  // An empty fixed list means anyone (the demo), so the member list only matters when there is one.
  const allowed = (email: string) => onFixedList(email) || (fixed.length > 0 && !!members?.isMember(email));
  if (!clientId) {
    if (opts.production) app.use("*", async (c) => c.text("Sign-in isn't set up: add GOOGLE_CLIENT_ID to the service.", 503));
    return;
  }
  const verify = opts.verify ?? googleVerifier(clientId);
  const key = sessionKey();

  app.use("*", async (c, next) => {
    const path = c.req.path;
    if (OPEN.some((p) => (p.endsWith("/") ? path.startsWith(p) : path === p))) return next();
    const user = readSession(key, getCookie(c, COOKIE), allowed);
    if (user) {
      (c as unknown as { set(key: string, value: unknown): void }).set("user", user);
      return next();
    }
    if (path.startsWith("/api/")) return c.json({ error: "Sign in first.", login: "/login" }, 401);
    return c.redirect("/login");
  });

  const page = readFileSync(new URL("./login.html", import.meta.url), "utf8");
  app.get("/login", (c) => c.html(
      page
        .replaceAll("{{app}}", escapeHtml(opts.appName()))
        .replaceAll("{{prompt}}", escapeHtml(opts.prompt ?? "sign in to try the demo"))
        .replaceAll("{{client_id}}", escapeHtml(clientId)),
    ),
  );

  app.post("/api/login", async (c) => {
    const body = await c.req.json<{ credential?: unknown }>().catch(() => ({ credential: "" }));
    let user: User;
    try {
      user = await verify(String(body.credential ?? ""));
    } catch {
      return c.json({ error: "Google sign-in didn't go through. Try again." }, 401);
    }
    const { email, name } = user;
    if (!allowed(email)) {
      if (members?.askToJoin(user)) {
        console.log(`Asked to join: ${email}`);
        return c.json({ error: `Thanks, ${name}. You've asked to join as ${email}. Once the band's admin lets you in, sign in again.`, asked: true }, 403);
      }
      console.log(`Turned away (not on the list): ${email}`);
      return c.json({ error: `This is a private band site, and ${email} isn't on its list. Ask the band to add you.` }, 403);
    }
    const cookieBody = Buffer.from(JSON.stringify({ email, name, exp: Date.now() + DAYS * 86_400_000 })).toString("base64url");
    setCookie(c, COOKIE, `${cookieBody}.${sign(key, cookieBody)}`, { httpOnly: true, sameSite: "Lax", secure: isHttps(c), path: "/", maxAge: DAYS * 86_400 });
    // Shows up in Cloud Logging, so you can see who's been trying the demo.
    console.log(`Signed in: ${email}`);
    return c.json({ ok: true });
  });
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
