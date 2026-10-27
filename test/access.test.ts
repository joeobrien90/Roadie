import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { requirePassword } from "../src/access.ts";

function gatedApp() {
  const app = new Hono();
  requirePassword(app, "sesame", { appName: () => "Roadie" });
  app.get("/", (c) => c.text("home"));
  app.get("/api/songs", (c) => c.json([]));
  return app;
}
const login = (app: Hono, password: string, ip = "1.2.3.4") =>
  app.request("/api/login", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ password }) });

test("without the password, pages go to the login page and the API refuses", async () => {
  const app = gatedApp();
  const home = await app.request("/");
  assert.equal(home.status, 302);
  assert.equal(home.headers.get("location"), "/login");
  assert.equal((await app.request("/api/songs")).status, 401);
  const page = await app.request("/login");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>Roadie<\/title>/);
});

test("the right password sets a cookie that opens everything; a wrong one doesn't", async () => {
  const app = gatedApp();
  const wrong = await login(app, "Sesame");
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get("set-cookie"), null);

  const right = await login(app, "sesame");
  assert.equal(right.status, 200);
  const cookie = right.headers.get("set-cookie")!;
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Max-Age=2592000/);
  const pass = cookie.split(";")[0];
  assert.equal(await (await app.request("/", { headers: { cookie: pass } })).text(), "home");
  assert.equal((await app.request("/api/songs", { headers: { cookie: pass } })).status, 200);
  assert.equal((await app.request("/api/songs", { headers: { cookie: "roadie_pass=forged" } })).status, 401);
});

test("too many wrong guesses from one address are slowed down, and others aren't", async () => {
  const app = gatedApp();
  for (let i = 0; i < 10; i++) assert.equal((await login(app, "nope")).status, 401);
  assert.equal((await login(app, "sesame")).status, 429, "even the right password waits");
  assert.equal((await login(app, "sesame", "5.6.7.8")).status, 200);
});
