import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

// Sign in with VibhavGPT for Shuttle, against the real router and an in-memory
// database. Shuttle refuses an account unless the connector returns
// account_status "active" at the top level, so every success body is checked
// for the whole documented shape: id, account_status, plan, paid, is_trial,
// first_payment_verified, subscription_status, plan_source,
// current_period_end, and (on /token only) auth_time.
process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

const client = new PGlite();
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
await client.exec(`CREATE TABLE "user" (id text PRIMARY KEY, name text NOT NULL DEFAULT '', email text NOT NULL, "emailVerified" boolean NOT NULL DEFAULT false, image text);
  INSERT INTO "user" (id, name, email, "emailVerified", image) VALUES
    ('user-free', 'Free Person', 'free@example.com', true, NULL),
    ('user-paid', 'Paid Person', 'paid@example.com', true, NULL),
    ('user-trial', 'Trial Person', 'trial@example.com', true, NULL);
  INSERT INTO subscriptions (user_id, tier, status, billing_source, current_period_ends_at)
    VALUES ('user-paid', 'plus', 'active', 'stripe', now() + interval '20 days'),
           ('user-trial', 'pro', 'trialing', 'stripe', now() + interval '5 days');`);
mock.module(new URL("../src/db/client.js", import.meta.url).href, {
  namedExports: {
    db: drizzle(client),
    // Statements without parameters are DDL and may hold more than one
    // command, which PGlite runs with exec.
    pool: { query: (sql, params) => (params ? client.query(sql, params) : client.exec(sql)) },
  },
});
// Each request carries its session in a test header; the auth library is not started.
const AUTHENTICATED_AT = new Date("2026-12-10T09:30:00.000Z");
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: {
    requireSession: (req, res, next) => (req.authSession ? next() : res.status(401).json({ error: "Sign in is required." })),
    loadOptionalSession: (_req, _res, next) => next(),
  },
});

const { config } = await import("../src/config.js");
const { default: express } = await import("express");
const { createShuttleConnectRouter } = await import("../src/connect/shuttle-router.js");

const ORIGIN = "https://app.example.test";
const CALLBACK = "https://shuttle.example.test/api/auth/callback";
const SECRET = "test-placeholder-shuttle-link-secret-0123456789abcdef";
const USERS = {
  free: { id: "user-free", name: "Free Person", email: "free@example.com", emailVerified: true },
  paid: { id: "user-paid", name: "Paid Person", email: "paid@example.com", emailVerified: true },
  trial: { id: "user-trial", name: "Trial Person", email: "trial@example.com", emailVerified: true },
  unverified: { id: "user-free", name: "Free Person", email: "free@example.com", emailVerified: false },
};
const newState = () => `shuttle-${randomBytes(26).toString("base64url").slice(0, 35)}`;
const newLumaLoopState = () => `lumaloop-${randomBytes(26).toString("base64url").slice(0, 34)}`;

async function connectApp(t) {
  process.env.SHUTTLE_LINK_SECRET = SECRET;
  process.env.SHUTTLE_LINK_CALLBACK_URL = CALLBACK;
  const savedOrigins = config.clientOrigins;
  config.clientOrigins = [ORIGIN, "http://localhost:5173"];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const user = USERS[req.get("x-test-user")];
    if (user) req.authSession = { user, session: { createdAt: AUTHENTICATED_AT } };
    next();
  });
  app.use("/api/connectors/shuttle", createShuttleConnectRouter());
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => { config.clientOrigins = savedOrigins; return new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/api/connectors/shuttle`;
  const call = async (path, { method = "GET", headers = {}, body } = {}) => {
    const response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const approve = (state, user = "free") => call("/approve", {
    method: "POST", body: { state },
    headers: { "Content-Type": "application/json", "x-test-user": user, Origin: ORIGIN },
  });
  const token = (body, { secret = SECRET } = {}) => call("/token", {
    method: "POST", body,
    headers: { "Content-Type": "application/json", ...(secret ? { Authorization: `Bearer ${secret}` } : {}) },
  });
  const issue = async (user = "free") => {
    const state = newState();
    const response = await approve(state, user);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return { state, code: new URL(response.body.redirectUrl).searchParams.get("code") };
  };
  return { call, approve, token, issue };
}

// Shuttle rejects a sign-in that lacks any of these, so they are one assertion.
function assertShuttleAccountShape(body, expected) {
  for (const key of ["id", "account_status", "plan", "paid", "is_trial", "first_payment_verified", "subscription_status", "plan_source", "current_period_end"]) {
    assert.ok(Object.hasOwn(body, key), `missing ${key}`);
  }
  assert.equal(body.account_status, "active");
  assert.equal(body.account, undefined);
  assert.equal(body.info, undefined);
  for (const [key, value] of Object.entries(expected ?? {})) assert.equal(body[key], value, key);
}

test("a free account is active, and the exchange returns the fields at the top level", async (t) => {
  const app = await connectApp(t);
  const { state, code } = await app.issue("free");
  const response = await app.token({ code, state });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assertShuttleAccountShape(response.body, {
    id: "user-free", plan: "free", paid: false, is_trial: false, first_payment_verified: false,
    subscription_status: "inactive", plan_source: "none", current_period_end: null,
  });
  assert.equal(response.body.auth_time, AUTHENTICATED_AT.toISOString());
});

test("a LumaLoop state exchanges its code the same way and is single use", async (t) => {
  const app = await connectApp(t);
  const state = newLumaLoopState();
  const approved = await app.approve(state, "free");
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const code = new URL(approved.body.redirectUrl).searchParams.get("code");
  const response = await app.token({ code, state });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assertShuttleAccountShape(response.body, { id: "user-free", plan: "free", paid: false });
  assert.equal(response.body.auth_time, AUTHENTICATED_AT.toISOString());
  const replay = await app.token({ code, state });
  assert.equal(replay.status, 400);
  assert.equal(replay.body.error, "invalid_grant");
});

test("states outside the Shuttle and LumaLoop prefixes are refused", async (t) => {
  const app = await connectApp(t);
  for (const state of ["A".repeat(43), `lumaloop-${"B".repeat(33)}`, `shuttle-${"C".repeat(34)}`]) {
    const approved = await app.approve(state, "free");
    assert.equal(approved.status, 400, state);
    assert.equal(approved.body.code, "invalid-state");
    const token = await app.token({ code: "x".repeat(32), state });
    assert.equal(token.status, 400, state);
    assert.equal(token.body.error, "invalid_grant");
  }
});

test("an invalid link names the app its prefix belongs to", async (t) => {
  const app = await connectApp(t);
  const luma = await app.approve(`lumaloop-${"B".repeat(33)}`, "free");
  assert.equal(luma.status, 400);
  assert.equal(luma.body.error, "This connect link is invalid. Start again from LumaLoop.");
  const lumaUnverified = await app.approve(`lumaloop-${"B".repeat(33)}`, "unverified");
  assert.equal(lumaUnverified.body.error, "Verify your email before connecting LumaLoop.");
  for (const state of [`shuttle-${"C".repeat(34)}`, "A".repeat(43)]) {
    const other = await app.approve(state, "free");
    assert.equal(other.status, 400, state);
    assert.equal(other.body.error, "This connect link is invalid. Start again from Shuttle.");
  }
});

test("the email check names the app the state belongs to", async (t) => {
  const app = await connectApp(t);
  const luma = await app.approve(newLumaLoopState(), "unverified");
  assert.equal(luma.status, 403);
  assert.equal(luma.body.error, "Verify your email before connecting LumaLoop.");
  const shuttle = await app.approve(newState(), "unverified");
  assert.equal(shuttle.status, 403);
  assert.equal(shuttle.body.error, "Verify your email before connecting Shuttle.");
});

test("a current paid subscription reports a verified payment", async (t) => {
  const app = await connectApp(t);
  const { state, code } = await app.issue("paid");
  const response = await app.token({ code, state });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assertShuttleAccountShape(response.body, {
    id: "user-paid", plan: "plus", paid: true, is_trial: false, first_payment_verified: true,
    subscription_status: "active", plan_source: "stripe",
  });
  assert.ok(Date.parse(response.body.current_period_end) > Date.now());
});

test("a trial is not a verified payment", async (t) => {
  const app = await connectApp(t);
  const { state, code } = await app.issue("trial");
  const response = await app.token({ code, state });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assertShuttleAccountShape(response.body, {
    id: "user-trial", plan: "pro", paid: true, is_trial: true,
    first_payment_verified: false, subscription_status: "trialing", plan_source: "stripe",
  });
});

test("the account refresh returns active for a live account and never for a deleted one", async (t) => {
  const app = await connectApp(t);
  const unauthorized = await app.call("/account", { method: "POST", body: { id: "user-paid" }, headers: { "Content-Type": "application/json" } });
  assert.equal(unauthorized.status, 401);
  const origin = await app.call("/account", { method: "POST", body: { id: "user-paid" }, headers: { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}`, Origin: ORIGIN } });
  assert.equal(origin.status, 403);
  const live = await app.call("/account", { method: "POST", body: { id: "user-paid" }, headers: { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` } });
  assert.equal(live.status, 200, JSON.stringify(live.body));
  assertShuttleAccountShape(live.body, { id: "user-paid", paid: true, first_payment_verified: true });
  assert.equal(live.body.auth_time, undefined);
  await client.exec('DELETE FROM "user" WHERE id = \'user-trial\'');
  const deleted = await app.call("/account", { method: "POST", body: { id: "user-trial" }, headers: { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` } });
  assert.equal(deleted.status, 404);
  assert.equal(deleted.body.account_status, undefined);
});

test("the code is single use and a wrong secret is refused", async (t) => {
  const app = await connectApp(t);
  const { state, code } = await app.issue("free");
  const first = await app.token({ code, state });
  assert.equal(first.status, 200);
  assert.equal(first.body.auth_time, AUTHENTICATED_AT.toISOString());
  const replay = await app.token({ code, state });
  assert.equal(replay.status, 400);
  assert.equal(replay.body.error, "invalid_grant");
  const wrong = await app.token({ code, state }, { secret: "wrong-secret" });
  assert.equal(wrong.status, 401);
});
