// The demo password. With DEMO_PASSWORD set (the live site), a visitor types it
// once on /login and gets a signed cookie good for 30 days; until then every
// page and API call is refused. Unset (local runs), nothing changes. The spend
// ceiling itself is the budget on the Anthropic workspace the key belongs to.

import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Context, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";

const COOKIE = "roadie_pass";
const DAYS = 30;
/** Wrong guesses allowed per address before a 15-minute wait. */
const MAX_TRIES = 10;
const WINDOW_MS = 15 * 60_000;

/** What the login page itself needs, open to everyone. */
const OPEN = ["/login", "/api/login", "/styles.css", "/fonts/", "/art/"];

/** The cookie proves the password without containing it. Changing the password signs everyone out. */
export const passToken = (password: string) => createHmac("sha256", password).update("roadie-demo-pass").digest("base64url");

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// Behind a host's proxy every request comes from the proxy, so use the client's address it forwards.
const clientOf = (c: Context) => c.req.header("x-forwarded-for")?.split(",")[0].trim() || "local";
const isHttps = (c: Context) => c.req.header("x-forwarded-proto") === "https" || new URL(c.req.url).protocol === "https:";

export function requirePassword(app: Hono, password: string, opts: { appName: () => string }) {
  const token = passToken(password);
  const misses = new Map<string, { count: number; until: number }>();

  app.use("*", async (c, next) => {
    const path = c.req.path;
    if (OPEN.some((p) => (p.endsWith("/") ? path.startsWith(p) : path === p))) return next();
    if (same(getCookie(c, COOKIE) ?? "", token)) return next();
    if (path.startsWith("/api/")) return c.json({ error: "Type the demo password first.", login: "/login" }, 401);
    return c.redirect("/login");
  });

  const page = readFileSync(new URL("./login.html", import.meta.url), "utf8");
  app.get("/login", (c) => c.html(page.replaceAll("{{app}}", escapeHtml(opts.appName()))));

  app.post("/api/login", async (c) => {
    const who = clientOf(c);
    const now = Date.now();
    const record = misses.get(who);
    if (record && record.until > now && record.count >= MAX_TRIES) {
      return c.json({ error: "Too many wrong guesses. Try again in a few minutes." }, 429);
    }
    const body = await c.req.json<{ password?: unknown }>().catch(() => ({ password: "" }));
    if (!same(String(body.password ?? ""), password)) {
      const fresh = !record || record.until <= now;
      misses.set(who, { count: fresh ? 1 : record.count + 1, until: fresh ? now + WINDOW_MS : record.until });
      return c.json({ error: "That's not it." }, 401);
    }
    misses.delete(who);
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Lax", secure: isHttps(c), path: "/", maxAge: DAYS * 24 * 3600 });
    return c.json({ ok: true });
  });
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
