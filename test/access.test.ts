import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { requireGoogleSignIn, type VerifyToken } from "../src/access.ts";

// Stands in for Google: "good-token" belongs to a verified account, anything else fails.
const fakeGoogle: VerifyToken = async (credential) => {
  if (credential !== "good-token") throw new Error("bad token");
  return "fan@example.com";
};

function gatedApp(opts: { clientId?: string | null; production?: boolean } = {}) {
  const app = new Hono();
  requireGoogleSignIn(app, { clientId: opts.clientId === undefined ? "client-123" : opts.clientId, production: opts.production ?? true, appName: () => "Roadie", verify: fakeGoogle });
  app.get("/", (c) => c.text("home"));
  app.get("/api/songs", (c) => c.json([]));
  return app;
}
const login = (app: Hono, credential: string) =>
  app.request("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential }) });

test("before signing in, pages go to the Google button and the API refuses", async () => {
  const app = gatedApp();
  const home = await app.request("/");
  assert.equal(home.status, 302);
  assert.equal(home.headers.get("location"), "/login");
  assert.equal((await app.request("/api/songs")).status, 401);
  const page = await (await app.request("/login")).text();
  assert.match(page, /<title>Roadie<\/title>/);
  assert.match(page, /data-client_id="client-123"/);
});

test("a token Google accepts sets a cookie that opens everything; a bad one or a forged cookie doesn't", async () => {
  const app = gatedApp();
  const bad = await login(app, "made-up");
  assert.equal(bad.status, 401);
  assert.equal(bad.headers.get("set-cookie"), null);

  const good = await login(app, "good-token");
  assert.equal(good.status, 200);
  const cookie = good.headers.get("set-cookie")!;
  assert.match(cookie, /HttpOnly/);
  const session = cookie.split(";")[0];
  assert.equal(await (await app.request("/", { headers: { cookie: session } })).text(), "home");
  assert.equal((await app.request("/api/songs", { headers: { cookie: session } })).status, 200);

  // Same email, own signature: rejected.
  const [name, value] = session.split("=");
  const forged = `${name}=${value.split(".")[0]}.AAAA`;
  assert.equal((await app.request("/api/songs", { headers: { cookie: forged } })).status, 401);
});

test("without a client ID: open locally, locked in production", async () => {
  assert.equal(await (await gatedApp({ clientId: null, production: false }).request("/")).text(), "home");
  assert.equal((await gatedApp({ clientId: null, production: true }).request("/")).status, 503);
});
