import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import pg from "pg";
import express from "express";

// Buddy saves under real concurrency (Phase 1 review): independent PostgreSQL connections sending partial buddy changes to
// /api/me/preferences at the same moment. Each request names one field (enabled, name, shape or colour); the account's buddy must end up
// with every one of them, and the other preferences (accent, sidebar) untouched, however the requests interleave. The merge happens inside
// the upsert (src/profile/preferences.js mergeBuddySql), so there is no read-then-write window. test/buddy.test.js covers the same API on
// PGlite, which has one connection and so cannot overlap two requests.
//
// Same safety rules as build-save-postgres.test.js: only a loopback database with "test" or "isolated" in its name, and only through
// TEST_DATABASE_URL (test/setup-env.js points DATABASE_URL at an unreachable placeholder). Without it the test skips locally and fails in CI.

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

const { drizzle } = await import("drizzle-orm/node-postgres");
const { migrate } = await import("drizzle-orm/node-postgres/migrator");
const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

function validateIsolatedTestDatabaseUrl(url) {
  const parsed = new URL(url);
  const isLoopback = ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname);
  const named = parsed.pathname.toLowerCase().includes("test") || parsed.pathname.toLowerCase().includes("isolated");
  if (!isLoopback || !named) throw new Error(`Safety Guard Abort: TEST_DATABASE_URL must be a local isolated database with 'test' or 'isolated' in its name. Target was ${parsed.hostname}${parsed.pathname}`);
}

const { createPreferencesRouter } = await import("../src/profile/preferences.js");
const { DEFAULT_BUDDY } = await import("../frontend/src/buddy/buddy-model.js");

test("partial buddy saves sent at the same moment over separate connections all land, and nothing else changes", async (t) => {
  if (!testDatabaseUrl) {
    if (process.env.CI) throw new Error("CI Concurrency Race Failure: TEST_DATABASE_URL must be provided in CI to verify buddy save races on real PostgreSQL.");
    t.skip("TEST_DATABASE_URL is not set, so the live PostgreSQL races are skipped here. The API itself runs on PGlite in test/buddy.test.js.");
    return;
  }
  validateIsolatedTestDatabaseUrl(testDatabaseUrl);
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 16, connectionTimeoutMillis: 3000 });
  try { assert.equal((await pool.query("SELECT 1 AS alive")).rows[0].alive, 1); }
  catch (error) { throw new Error(`TEST_DATABASE_URL was supplied but the database could not be reached: ${error.message}`); }
  const database = drizzle(pool);
  await migrate(database, { migrationsFolder: "./drizzle" });

  // The router under test, on the shared pool: every request takes its own connection.
  const session = (req, res, next) => { req.authSession = { user: { id: req.headers["x-test-user"] } }; next(); };
  const app = express();
  app.use("/api/me/preferences", createPreferencesRouter({ database, session, tierOf: async () => "free" }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/me/preferences`;
  const send = (user, method, body) => fetch(url, { method, headers: { "x-test-user": user, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const read = async (user) => (await (await send(user, "GET")).json()).preferences;

  const stamp = Date.now();
  const users = [];
  try {

    const shapes = ["puff", "bloom", "blob", "bean"];
    const colours = ["#f26d3d", "#e23a3f", "#2b4a8b", "#8a5cf0"];
    const ROUNDS = 25;
    for (let round = 0; round < ROUNDS; round += 1) {
      const user = `u_buddy_race_${stamp}_${round}`;
      users.push(user);
      // Half the rounds start with a saved row (an existing customisation and an accent); the other half race the very first insert.
      if (round % 2 === 0) {
        await send(user, "PATCH", { accent: "pine", sidebarHidden: ["merch"], buddy: { name: "Pebble", shape: "cloud", color: "#2fb35c", enabled: true } });
      }
      const shape = shapes[round % shapes.length];
      const color = colours[round % colours.length];
      // Letters, not digits: the test word list (test/setup-env.js) has terms that digits can spell ("20" reads as "zo"), and Batch 4
      // checks every new buddy name against it.
      const name = `Mochi ${String.fromCharCode(65 + round)}`;
      // Four partial changes at once, each from its own request and connection, plus an unrelated preference in the middle.
      const responses = await Promise.all([
        send(user, "PATCH", { buddy: { enabled: false } }),
        send(user, "PATCH", { buddy: { name } }),
        send(user, "PATCH", { buddy: { shape } }),
        send(user, "PATCH", { buddy: { color } }),
        ...(round % 2 === 0 ? [send(user, "PATCH", { imageContext: false })] : []),
      ]);
      for (const response of responses) assert.equal(response.status, 200, `round ${round}: ${await response.text()}`);
      const saved = await read(user);
      assert.deepEqual(saved.buddy, { v: 1, enabled: false, name, shape, color }, `round ${round}: every field from every concurrent save`);
      if (round % 2 === 0) {
        assert.equal(saved.accent, "pine", `round ${round}: the accent is untouched`);
        assert.deepEqual(saved.sidebarHidden, ["merch"], `round ${round}: the sidebar is untouched`);
        assert.deepEqual(saved.imageContext, { enabled: false }, `round ${round}: a concurrent unrelated change lands too`);
      } else {
        assert.equal(saved.accent, null);
      }
      const stored = (await pool.query(`SELECT buddy FROM account_preferences WHERE user_id = $1`, [user])).rows;
      assert.equal(stored.length, 1, `round ${round}: one row, even when the first saves raced`);
      assert.deepEqual(stored[0].buddy, { v: 1, enabled: false, name, shape, color }, `round ${round}: stored whole`);
    }

    // Toggling on and off from many requests at once: the result is one of the two values, and the other fields survive every toggle.
    const toggler = `u_buddy_toggle_${stamp}`;
    users.push(toggler);
    await send(toggler, "PATCH", { buddy: { name: "Kit", shape: "bean", color: "#f06fae" } });
    await Promise.all(Array.from({ length: 24 }, (_, i) => send(toggler, "PATCH", i % 2 ? { buddy: { enabled: i % 4 === 1 } } : { buddy: { color: "#f06fae" } })));
    const toggled = (await read(toggler)).buddy;
    assert.equal(typeof toggled.enabled, "boolean");
    assert.deepEqual({ ...toggled, enabled: true }, { ...DEFAULT_BUDDY, name: "Kit", shape: "bean", color: "#f06fae" });
  } finally {
    if (users.length) await pool.query(`DELETE FROM account_preferences WHERE user_id = ANY($1)`, [users]).catch(() => {});
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
});
