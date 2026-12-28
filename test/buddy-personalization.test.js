// Batch 4: buddy name moderation (#21) and opt-in personalization (#20) through /api/me/preferences, on PGlite with every migration.
// The companion persona and how the profile reaches the model are in test/buddy-companion.test.js; the Settings UI is in
// test/browser-buddy.test.js.
process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import express from "express";
import { BUDDY_NAME_NOT_ALLOWED, DEFAULT_BUDDY, buddyNameIssue } from "../frontend/src/buddy/buddy-model.js";
import {
  BUDDY_PROFILE_SENSITIVE, EMPTY_BUDDY_PROFILE, buddyProfileChanges, normalizeBuddyProfile, sensitiveProfileText, validateBuddyProfileChange,
} from "../frontend/src/buddy/buddy-profile.js";
import { config } from "../src/config.js";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const prefs = await import("../src/profile/preferences.js");

// Stand-in word list for the tests. Production reads NAME_BLOCKLIST; no real term is written in code.
const TEST_BLOCKLIST = ["badword", "meanie", "zorp"];
function useBlocklist(t, terms = TEST_BLOCKLIST) {
  const saved = config.nameBlocklist;
  config.nameBlocklist = terms;
  t.after(() => { config.nameBlocklist = saved; });
}

async function createDatabase(t) {
  const client = new PGlite();
  t.after(() => client.close());
  await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
  const journal = JSON.parse(await read("drizzle/meta/_journal.json"));
  for (const entry of journal.entries) await client.exec(await read(`drizzle/${entry.tag}.sql`));
  return { client, db: drizzle(client) };
}
const fakeSession = (req, res, next) => {
  const id = req.headers["x-test-user"];
  if (!id) return res.status(401).json({ error: "Sign in is required." });
  req.authSession = { user: { id } };
  return next();
};
async function serve(t, db, options = {}) {
  const app = express();
  app.use("/api/me/preferences", prefs.createPreferencesRouter({ database: db, session: fakeSession, tierOf: async () => "free", reviewName: async () => ({ allowed: true }), ...options }));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}/api/me/preferences`;
}
const send = (url, user, method, body) => fetch(url, { method, headers: { ...(user ? { "x-test-user": user } : {}), "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const prefsOf = async (url, user) => (await (await send(url, user, "GET")).json()).preferences;

/* --- #21 Buddy name moderation ------------------------------------------------------------------------------------------------------ */

test("client check: links and email addresses are caught as typed, ordinary names are not", () => {
  for (const name of ["visit example.com", "www.x", "https://a.b", "me@mail.com", "ｅｘａｍｐｌｅ．ｃｏｍ"]) assert.equal(buddyNameIssue(name), BUDDY_NAME_NOT_ALLOWED, name);
  for (const name of ["", "Pebble", "Mr. Bean", "Dr. Who", "Señor Mochi", "O'Brien"]) assert.equal(buddyNameIssue(name), "", name);
});

test("server: refused names (capitals, accents, look-alikes, leetspeak, spacing) get a friendly 400 and save nothing", async (t) => {
  useBlocklist(t);
  const { db } = await createDatabase(t);
  const url = await serve(t, db);
  await send(url, "alice", "PATCH", { buddy: { name: "Pebble", shape: "bean" } });
  for (const name of ["badword", "BADWORD", "BáDWörD", "b4dw0rd", "b a d w o r d", "b.a.d.w.o.r.d", "Mr Meanie", "zorp", "ZORP!!", "bаdwоrd" /* Cyrillic а, о */, "Visit example.com", "a@b.co"]) {
    const response = await send(url, "alice", "PATCH", { buddy: { name, color: "#f26d3d" } });
    assert.equal(response.status, 400, name);
    assert.deepEqual(await response.json(), { error: BUDDY_NAME_NOT_ALLOWED, code: "buddy_name_not_allowed" }, name);
  }
  const after = await prefsOf(url, "alice");
  assert.equal(after.buddy.name, "Pebble", "the saved name is unchanged");
  assert.equal(after.buddy.color, DEFAULT_BUDDY.color, "and the rest of a refused save is not half-applied");
});

test("server: ordinary names from many languages and cultures are kept, including ones that contain a short listed word", async (t) => {
  useBlocklist(t);
  const { db } = await createDatabase(t);
  const url = await serve(t, db);
  for (const name of ["Pebble", "Zorpheus", "Señor Mochi", "Ngozi", "Siobhán", "Nguyễn", "Aarav", "Владимир", "محمد", "李小龙", "さくら", "శౌర్య", "Kumo-chan 2", "Captain 🌱", "Björk", "Dick", "Fanny"]) {
    const response = await send(url, "alice", "PATCH", { buddy: { name } });
    assert.equal(response.status, 200, `${name}: ${JSON.stringify(await response.clone().json())}`);
    assert.equal((await response.json()).preferences.buddy.name, name);
  }
});

test("server: the second opinion can only add a refusal, and an outage never blocks a name", async (t) => {
  const { db } = await createDatabase(t);
  const refuses = await serve(t, db, { reviewName: async () => ({ allowed: false, reason: "review" }) });
  assert.equal((await send(refuses, "alice", "PATCH", { buddy: { name: "Sneaky" } })).status, 400);
  assert.equal((await send(refuses, "alice", "PATCH", { buddy: { name: "Vibhav" } })).status, 200, "the default name is never sent for review");
  assert.equal((await send(refuses, "alice", "PATCH", { buddy: { shape: "bean" } })).status, 200, "a change without a name is not reviewed");
  const allows = await serve(t, db, { reviewName: async () => ({ allowed: true }) });
  assert.equal((await send(allows, "alice", "PATCH", { buddy: { name: "Sneaky" } })).status, 200);
});

test("an existing name that is now refused is withheld (default shown and used), and nothing else is lost", async (t) => {
  useBlocklist(t);
  const { client, db } = await createDatabase(t);
  const url = await serve(t, db);
  await client.query(`INSERT INTO account_preferences (user_id, accent, buddy, buddy_profile) VALUES ('carol', 'pine', $1::jsonb, $2::jsonb)`, [
    JSON.stringify({ v: 1, enabled: true, name: "B4dw0rd", shape: "bean", color: "#f26d3d" }),
    JSON.stringify({ v: 1, enabled: true, detail: "brief", interests: ["chess"] }),
  ]);
  const shown = await prefsOf(url, "carol");
  assert.deepEqual(shown.buddy, { v: 1, enabled: true, name: DEFAULT_BUDDY.name, shape: "bean", color: "#f26d3d" }, "shape, colour and on/off kept");
  assert.equal(shown.buddyNameWithheld, true);
  assert.equal(shown.accent, "pine");
  assert.equal(shown.buddyProfile.enabled, true, "personalization kept");
  assert.equal((await client.query(`SELECT buddy->>'name' AS name FROM account_preferences WHERE user_id = 'carol'`)).rows[0].name, "B4dw0rd", "not deleted on read");
  // Another change (not the name) keeps the record and the withholding; a new name clears it.
  await send(url, "carol", "PATCH", { buddy: { shape: "puff" } });
  assert.equal((await prefsOf(url, "carol")).buddyNameWithheld, true);
  const renamed = await (await send(url, "carol", "PATCH", { buddy: { name: "Mochi" } })).json();
  assert.equal(renamed.preferences.buddy.name, "Mochi");
  assert.equal(renamed.preferences.buddyNameWithheld, false);
  const { shownBuddy } = prefs;
  assert.deepEqual(shownBuddy({ name: "Pebble" }).withheld, false);
});

/* --- #20 Personalization ------------------------------------------------------------------------------------------------------------ */

test("the profile model: off and empty by default, cleaned on read, refuses sensitive text and unknown fields", () => {
  assert.deepEqual(normalizeBuddyProfile(null), { ...EMPTY_BUDDY_PROFILE, interests: [], goals: [] });
  assert.equal(EMPTY_BUDDY_PROFILE.enabled, false, "opt-in: off until turned on");
  assert.equal(normalizeBuddyProfile({ enabled: true, suggest: "yes" }).suggest, false, "offers are a second opt-in, off until turned on");
  assert.deepEqual(validateBuddyProfileChange({ suggest: true }), { ok: true, change: { suggest: true } });
  assert.equal(validateBuddyProfileChange({ suggest: 1 }).code, "bad_buddy_profile_suggest");
  assert.deepEqual(normalizeBuddyProfile({ enabled: "yes", detail: "huge", interests: ["  chess ", "", "chess", 5], notes: "a\nb" }).interests, ["chess"]);
  for (const text of ["me@mail.com", "my number is 9876543210", "password hunter2", "see https://x.y", "my SSN"]) assert.equal(sensitiveProfileText(text), BUDDY_PROFILE_SENSITIVE, text);
  for (const text of ["chess", "learn Spanish by 2027", "I like short answers", "తెలుగు సినిమా"]) assert.equal(sensitiveProfileText(text), "", text);
  assert.deepEqual(validateBuddyProfileChange(null), { ok: true, reset: true });
  assert.equal(validateBuddyProfileChange({ memory: "all chats" }).ok, false);
  assert.equal(validateBuddyProfileChange({ interests: ["a@b.co"] }).code, "buddy_profile_sensitive");
  assert.equal(validateBuddyProfileChange({ detail: "huge" }).code, "bad_buddy_profile_detail");
  assert.deepEqual(buddyProfileChanges({ ...EMPTY_BUDDY_PROFILE }, { ...EMPTY_BUDDY_PROFILE, enabled: true, humor: "silly" }), { enabled: true, humor: "silly" });
});

test("opt-in, view, edit, pause, reset: stored only when the person saves it, merged field by field, and isolated per account", async (t) => {
  const { client, db } = await createDatabase(t);
  const url = await serve(t, db);
  assert.equal((await send(url, null, "PATCH", { buddyProfile: { enabled: true } })).status, 401);
  const fresh = await prefsOf(url, "alice");
  assert.equal(fresh.buddyProfile.enabled, false, "off by default");
  assert.equal((await client.query(`SELECT count(*)::int AS n FROM account_preferences`)).rows[0].n, 0, "reading stores nothing");

  // Saving other settings never turns it on or stores anything for it.
  await send(url, "alice", "PATCH", { accent: "pine", buddy: { name: "Pip" } });
  assert.equal((await client.query(`SELECT buddy_profile FROM account_preferences WHERE user_id = 'alice'`)).rows[0].buddy_profile, null);

  await send(url, "alice", "PATCH", { buddyProfile: { enabled: true, detail: "brief", interests: ["chess", "astronomy"] } });
  await send(url, "alice", "PATCH", { buddyProfile: { goals: ["learn Spanish"], humor: "silly" } });
  let profile = (await prefsOf(url, "alice")).buddyProfile;
  assert.deepEqual(profile, { v: 1, enabled: true, suggest: false, detail: "brief", energy: "balanced", humor: "silly", interests: ["chess", "astronomy"], goals: ["learn Spanish"], notes: "" });

  const refused = await send(url, "alice", "PATCH", { buddyProfile: { notes: "email me at a@b.co" } });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).code, "buddy_profile_sensitive");
  assert.equal((await prefsOf(url, "alice")).buddyProfile.notes, "", "nothing sensitive is stored");

  // Another account sees nothing, and a body naming it changes nothing.
  assert.equal((await prefsOf(url, "bob")).buddyProfile.enabled, false);
  await send(url, "bob", "PATCH", { buddyProfile: { enabled: true, interests: ["bob's"] }, userId: "alice" });
  assert.deepEqual((await prefsOf(url, "alice")).buddyProfile.interests, ["chess", "astronomy"]);

  // Pause keeps what was written; reset deletes it; the buddy and other settings are untouched.
  await send(url, "alice", "PATCH", { buddyProfile: { enabled: false } });
  profile = (await prefsOf(url, "alice")).buddyProfile;
  assert.equal(profile.enabled, false);
  assert.deepEqual(profile.interests, ["chess", "astronomy"]);
  const reset = await send(url, "alice", "PATCH", { buddyProfile: null });
  assert.equal(reset.status, 200);
  assert.equal((await client.query(`SELECT buddy_profile FROM account_preferences WHERE user_id = 'alice'`)).rows[0].buddy_profile, null, "deleted, not just hidden");
  const after = await prefsOf(url, "alice");
  assert.deepEqual(after.buddyProfile, normalizeBuddyProfile(null));
  assert.equal(after.buddy.name, "Pip");
  assert.equal(after.accent, "pine");
});

test("migration 0061, the export and account deletion cover the profile", async () => {
  const journal = JSON.parse(await read("drizzle/meta/_journal.json"));
  const index = journal.entries.findIndex((entry) => entry.tag === "0061_buddy_profile");
  assert.ok(index > 0, "migration 0061 is in the journal (later migrations follow it)");
  assert.equal(journal.entries[index].idx, journal.entries[index - 1].idx + 1);
  assert.equal((await read("drizzle/0061_buddy_profile.sql")).replace(/--.*$/gm, "").trim(), 'ALTER TABLE "account_preferences" ADD COLUMN IF NOT EXISTS "buddy_profile" jsonb;');
  assert.equal((await read("drizzle/down/0061_buddy_profile.down.sql")).replace(/--.*$/gm, "").trim(), 'ALTER TABLE "account_preferences" DROP COLUMN IF EXISTS "buddy_profile";');
  assert.match(await read("src/account/router.js"), /buddyProfile: preferences\.buddyProfile \?\? null/, "in the account export");
  assert.match(await read("src/account/deletion.js"), /accountPreferences/, "the whole preferences row goes with the account");
});
