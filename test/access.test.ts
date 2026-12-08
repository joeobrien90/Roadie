import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { requireGoogleSignIn, userOf, type VerifyToken } from "../src/access.ts";

// Stands in for Google: "good-token" belongs to a verified account, anything else fails.
const fakeGoogle: VerifyToken = async (credential) => {
  if (credential !== "good-token") throw new Error("bad token");
  return { email: "fan@example.com", name: "Fan" };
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

test("a band site lets in only the emails on its list, and remembers each person's name", async () => {
  const app = new Hono();
  const people: Record<string, { email: string; name: string }> = { "dana-token": { email: "Dana@Example.com", name: "Dana" }, "stranger-token": { email: "who@example.com", name: "Who" } };
  requireGoogleSignIn(app, { clientId: "client-123", production: true, appName: () => "Roadie", allowedEmails: ["dana@example.com"], verify: async (t) => people[t] });
  app.get("/api/me", (c) => c.json(userOf(c)));
  const stranger = await login(app, "stranger-token");
  assert.equal(stranger.status, 403);
  assert.match((await stranger.json()).error, /isn't on its list/);
  const dana = await login(app, "dana-token");
  assert.equal(dana.status, 200, "emails match whatever their case");
  const me = await (await app.request("/api/me", { headers: { cookie: dana.headers.get("set-cookie")!.split(";")[0] } })).json();
  assert.deepEqual(me, { email: "Dana@Example.com", name: "Dana" });
});

test("a band site lets in approved members and saves everyone else as asking to join", async () => {
  const { openDb } = await import("../src/db.ts");
  const { askToJoin, isApprovedMember, approveMember, listMembers, removeMember } = await import("../src/members.ts");
  const db = openDb(":memory:");
  const people: Record<string, { email: string; name: string }> = {
    dana: { email: "dana@example.com", name: "Dana" },
    sam: { email: "Sam@Example.com", name: "Sam" },
  };
  const app = new Hono();
  requireGoogleSignIn(app, {
    clientId: "client-123",
    production: true,
    appName: () => "Roadie",
    allowedEmails: ["dana@example.com"],
    verify: async (t) => people[t],
    members: { isMember: (e) => isApprovedMember(db, e), askToJoin: (u) => askToJoin(db, u) },
  });
  app.get("/", (c) => c.text("in"));
  const login = (who: string) => app.request("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential: who }) });

  const refused = await login("sam");
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).asked, true);
  assert.deepEqual(listMembers(db).map((m) => [m.email, m.status]), [["sam@example.com", "pending"]]);

  approveMember(db, "sam@example.com");
  const let_in = await login("sam");
  assert.equal(let_in.status, 200);
  const cookie = let_in.headers.get("set-cookie")!.split(";")[0];
  assert.equal(await (await app.request("/", { headers: { cookie } })).text(), "in");

  // Taking someone off the list signs them out on their next visit.
  removeMember(db, "sam@example.com");
  assert.equal((await app.request("/", { headers: { cookie } })).status, 302);

  // A flood of strangers fills the waiting list and stops there.
  for (let i = 0; i < 60; i++) askToJoin(db, { email: `x${i}@example.com`, name: "X" });
  assert.equal(listMembers(db).length, 50);
});
