// The VibhavGPT Buddy, Phase 1: the shared model (frontend/src/buddy/buddy-model.js), its shapes, the migration that adds the account's
// buddy, and /api/me/preferences saving and returning it. The browser side is test/browser-buddy.test.js.
process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import express from "express";
import {
  BUDDY_COLORS, BUDDY_NAME_MAX, BUDDY_SHAPE_IDS, BUDDY_SURFACES, DEFAULT_BUDDY, buddySurfaceActive, cleanBuddyName, colorLabel, hexToHsv, hexToRgb,
  hsvToHex, needsEyeOutline, normalizeBuddy, parseHexInput, rgbToHex, shadeHex, validateBuddyChange,
} from "../frontend/src/buddy/buddy-model.js";
import { BUDDY_GEOMETRY, buddyGeometry, lobedPath } from "../frontend/src/buddy/buddy-shapes.js";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("the default buddy is on, named Vibhav, a green cloud, and the shown surfaces are onboarding, home, Settings and (Phase 2) the workspace", () => {
  assert.deepEqual({ ...DEFAULT_BUDDY }, { v: 1, enabled: true, name: "Vibhav", shape: "cloud", color: "#2fb35c" });
  assert.ok(Object.isFrozen(DEFAULT_BUDDY));
  assert.deepEqual(Object.entries(BUDDY_SURFACES).filter(([, on]) => on).map(([id]) => id), ["onboarding", "home", "settings", "workspace"]);
  assert.equal(buddySurfaceActive("home"), true);
  assert.equal(buddySurfaceActive("workspace"), true, "Phase 2: the corner buddy and its companion chat");
  assert.equal(buddySurfaceActive("everywhere"), false, "never outside the signed-in app");
  assert.equal(buddySurfaceActive("nowhere"), false);
  assert.equal(buddySurfaceActive("toString"), false, "only the listed surfaces");
});

test("normalizeBuddy always returns a whole, valid record, whatever was stored", () => {
  for (const junk of [null, undefined, "", 5, [], "cloud", true]) assert.deepEqual(normalizeBuddy(junk), { ...DEFAULT_BUDDY }, JSON.stringify(junk));
  assert.deepEqual(normalizeBuddy({ enabled: false }), { ...DEFAULT_BUDDY, enabled: false });
  assert.deepEqual(normalizeBuddy({ enabled: "no", name: "  ", shape: "square", color: "green", extra: 1 }), { ...DEFAULT_BUDDY });
  assert.deepEqual(normalizeBuddy({ v: 9, enabled: true, name: "Pebble", shape: "bean", color: "#ABCDEF" }), { v: 1, enabled: true, name: "Pebble", shape: "bean", color: "#abcdef" });
});

test("a name is one short line of plain text", () => {
  assert.equal(cleanBuddyName("  Mochi  "), "Mochi");
  assert.equal(cleanBuddyName("<script>alert(1)</script>"), "scriptalert(1)/script");
  assert.equal(cleanBuddyName('a"b`c{d}[e]\\f'), "abcdef");
  assert.equal(cleanBuddyName("two\nlines\tand   gaps"), "two lines and gaps");
  assert.equal(cleanBuddyName("x".repeat(60)).length, BUDDY_NAME_MAX);
  assert.equal(cleanBuddyName("Émile 🌱"), "Émile 🌱", "letters and emoji are kept");
  assert.equal(cleanBuddyName(null), "");
});

test("validateBuddyChange accepts a partial change and refuses anything else with a code", () => {
  assert.deepEqual(validateBuddyChange({ enabled: false }), { ok: true, change: { enabled: false } });
  assert.deepEqual(validateBuddyChange({ name: " Pebble ", shape: "puff", color: "#F26D3D" }), { ok: true, change: { name: "Pebble", shape: "puff", color: "#f26d3d" } });
  assert.deepEqual(validateBuddyChange({ name: "<>" }), { ok: true, change: { name: "Vibhav" } }, "an emptied name falls back to the default");
  const refused = [
    [null, "bad_buddy"], [[], "bad_buddy"], ["cloud", "bad_buddy"], [{}, "bad_buddy"], [{ size: 3 }, "bad_buddy"], [{ enabled: true, v: 2 }, "bad_buddy"],
    [{ enabled: "yes" }, "bad_buddy_enabled"], [{ name: 5 }, "bad_buddy_name"], [{ name: "x".repeat(200) }, "bad_buddy_name"],
    [{ shape: "square" }, "bad_buddy_shape"], [{ color: "green" }, "bad_buddy_color"], [{ color: "#abc" }, "bad_buddy_color"], [{ color: "#gggggg" }, "bad_buddy_color"],
  ];
  for (const [body, code] of refused) {
    const result = validateBuddyChange(body);
    assert.equal(result.ok, false, JSON.stringify(body));
    assert.equal(result.code, code, JSON.stringify(body));
    assert.ok(result.error);
  }
});

test("colours: presets are valid and distinct, hex and RGB convert both ways, typed hex is forgiving, pale bodies get outlined eyes", () => {
  assert.equal(BUDDY_COLORS.length, 8);
  assert.equal(new Set(BUDDY_COLORS.map((color) => color.hex)).size, 8);
  for (const color of BUDDY_COLORS) assert.match(color.hex, /^#[0-9a-f]{6}$/);
  assert.ok(BUDDY_COLORS.some((color) => color.hex === DEFAULT_BUDDY.color));
  assert.deepEqual(hexToRgb("#ff9f1c"), { r: 255, g: 159, b: 28 });
  assert.equal(hexToRgb("ff9f1c"), null);
  assert.equal(rgbToHex({ r: 20, g: 159, b: 28 }), "#149f1c");
  assert.equal(rgbToHex({ r: -5, g: 300, b: 12.6 }), "#00ff0d", "clamped and rounded");
  assert.equal(parseHexInput("#ABC"), "#aabbcc");
  assert.equal(parseHexInput(" 2fb35c "), "#2fb35c");
  for (const bad of ["", "#ab", "#abcd", "zzzzzz", "#2fb35c0"]) assert.equal(parseHexInput(bad), null, bad);
  assert.equal(shadeHex("#808080", 1), "#ffffff");
  assert.equal(shadeHex("#808080", -1), "#000000");
  assert.equal(needsEyeOutline("#fff7d6"), true);
  assert.equal(needsEyeOutline(DEFAULT_BUDDY.color), false);
  assert.equal(colorLabel("#2FB35C"), "Clover");
  assert.equal(colorLabel("#123456"), "Custom");
});

test("the colour wheel's hue, strength and brightness convert to and from hex without drift", () => {
  assert.deepEqual(hexToHsv("#ff0000"), { h: 0, s: 1, v: 1 });
  assert.deepEqual(hexToHsv("#00ffff"), { h: 180, s: 1, v: 1 });
  assert.deepEqual(hexToHsv("#000000"), { h: 0, s: 0, v: 0 });
  assert.equal(hsvToHex({ h: 120, s: 1, v: 1 }), "#00ff00");
  assert.equal(hsvToHex({ h: 360, s: 0, v: 1 }), "#ffffff");
  assert.equal(hsvToHex({ h: -60, s: 1, v: 1 }), "#ff00ff", "hue wraps");
  assert.equal(hsvToHex({ h: 30, s: 2, v: -1 }), "#000000", "strength and brightness are clamped");
  for (const color of [...BUDDY_COLORS.map((c) => c.hex), "#123456", "#fefefe", "#010203"]) assert.equal(hsvToHex(hexToHsv(color)), color, color);
});

test("every shape has a closed outline inside the drawing and a face that fits it", () => {
  assert.deepEqual(Object.keys(BUDDY_GEOMETRY).sort(), [...BUDDY_SHAPE_IDS].sort());
  for (const id of BUDDY_SHAPE_IDS) {
    const { path, eyes } = BUDDY_GEOMETRY[id];
    assert.match(path, /^M[\d. ]+.*Z$/, id);
    const numbers = path.match(/-?\d+(\.\d+)?/g).map(Number);
    assert.ok(numbers.every((n) => n >= 0 && n <= 100), `${id}: inside the 100x100 drawing`);
    assert.ok(eyes.x - eyes.gap / 2 - eyes.width > 15 && eyes.x + eyes.gap / 2 + eyes.width < 85, `${id}: eyes on the face`);
    assert.ok(eyes.tilt < 0, `${id}: the eyes lean like the concept art`);
  }
  assert.equal(buddyGeometry("nonsense"), BUDDY_GEOMETRY.cloud);
  assert.equal((lobedPath({ lobes: 6, reach: 23.5, radius: 17, turn: -100 }).match(/A/g) || []).length, 6, "one arc per lobe");
  assert.throws(() => lobedPath({ lobes: 3, reach: 40, radius: 5 }), /overlap/);
});

test("migration 0059 adds one nullable jsonb column and nothing else, and has a matching down migration", async () => {
  const journal = JSON.parse(await read("drizzle/meta/_journal.json"));
  const index = journal.entries.findIndex((entry) => entry.tag === "0059_buddy_preferences");
  assert.ok(index > 0, "in the journal");
  assert.equal(journal.entries[index].idx, journal.entries[index - 1].idx + 1, "the next entry in the journal");
  const up = (await read("drizzle/0059_buddy_preferences.sql")).replace(/--.*$/gm, "").trim();
  assert.equal(up, 'ALTER TABLE "account_preferences" ADD COLUMN IF NOT EXISTS "buddy" jsonb;');
  const down = (await read("drizzle/down/0059_buddy_preferences.down.sql")).replace(/--.*$/gm, "").trim();
  assert.equal(down, 'ALTER TABLE "account_preferences" DROP COLUMN IF EXISTS "buddy";');
});

test("the account export carries the saved buddy", async () => {
  assert.match(await read("src/account/router.js"), /accountPreferences: preferences \? \{[^}]*buddy: preferences\.buddy \?\? null/);
});

/* --- /api/me/preferences ------------------------------------------------------ */

const prefs = await import("../src/profile/preferences.js");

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
async function serve(t, db) {
  const app = express();
  app.use("/api/me/preferences", prefs.createPreferencesRouter({ database: db, session: fakeSession, tierOf: async () => "free" }));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}/api/me/preferences`;
}
const send = (url, user, method, body) => fetch(url, { method, headers: { ...(user ? { "x-test-user": user } : {}), "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const buddyOf = async (url, user) => (await (await send(url, user, "GET")).json()).preferences.buddy;

test("the buddy is saved to the account, merged change by change, validated, and visible only to its owner", async (t) => {
  const { client, db } = await createDatabase(t);
  const url = await serve(t, db);
  assert.equal((await send(url, null, "PATCH", { buddy: { enabled: false } })).status, 401);
  assert.deepEqual(await buddyOf(url, "alice"), { ...DEFAULT_BUDDY }, "nothing saved: the default, on");

  const saved = await send(url, "alice", "PATCH", { buddy: { name: "Pebble", shape: "bean", color: "#F26D3D" } });
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get("cache-control"), "private, no-store");
  assert.deepEqual((await saved.json()).preferences.buddy, { v: 1, enabled: true, name: "Pebble", shape: "bean", color: "#f26d3d" });

  await send(url, "alice", "PATCH", { buddy: { enabled: false } });
  assert.deepEqual(await buddyOf(url, "alice"), { v: 1, enabled: false, name: "Pebble", shape: "bean", color: "#f26d3d" }, "turning it off keeps the rest");
  const stored = (await client.query(`SELECT buddy FROM account_preferences WHERE user_id = 'alice'`)).rows[0].buddy;
  assert.deepEqual(stored, { v: 1, enabled: false, name: "Pebble", shape: "bean", color: "#f26d3d" }, "stored whole");

  assert.deepEqual(await buddyOf(url, "bob"), { ...DEFAULT_BUDDY }, "another account does not see it");
  await send(url, "alice", "PATCH", { buddy: { name: "Mallory" }, userId: "bob", user_id: "bob" });
  assert.deepEqual(await buddyOf(url, "bob"), { ...DEFAULT_BUDDY }, "a user id in the body names nobody");

  for (const [bad, code] of [[{ shape: "square" }, "bad_buddy_shape"], [{ color: "red" }, "bad_buddy_color"], [{ enabled: 1 }, "bad_buddy_enabled"], [{ hat: "top" }, "bad_buddy"], ["on", "bad_buddy"], [{}, "bad_buddy"]]) {
    const response = await send(url, "alice", "PATCH", { buddy: bad });
    assert.equal(response.status, 400, JSON.stringify(bad));
    assert.equal((await response.json()).code, code);
  }
  assert.equal((await buddyOf(url, "alice")).name, "Mallory", "a refused change leaves the saved buddy as it was");

  // The other settings are untouched by a buddy change, and a buddy change leaves them as they were.
  await send(url, "alice", "PATCH", { accent: "pine" });
  await send(url, "alice", "PATCH", { buddy: { shape: "puff" } });
  const all = (await (await send(url, "alice", "GET")).json()).preferences;
  assert.equal(all.accent, "pine");
  assert.equal(all.buddy.shape, "puff");
});

test("a partial save onto a broken stored record merges onto the default, and the result is stored whole", async (t) => {
  const { client, db } = await createDatabase(t);
  const url = await serve(t, db);
  await client.query(`INSERT INTO account_preferences (user_id, buddy, accent) VALUES ('dana', '"cloud"'::jsonb, 'ember')`);
  const response = await send(url, "dana", "PATCH", { buddy: { name: "Kit" } });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).preferences.buddy, { ...DEFAULT_BUDDY, name: "Kit" });
  const row = (await client.query(`SELECT buddy, accent FROM account_preferences WHERE user_id = 'dana'`)).rows[0];
  assert.deepEqual(row.buddy, { ...DEFAULT_BUDDY, name: "Kit" });
  assert.equal(row.accent, "ember", "the other preferences are untouched");
});

test("a stored record from an older or broken build is read back as a valid buddy", async (t) => {
  const { client, db } = await createDatabase(t);
  const url = await serve(t, db);
  await client.exec(`INSERT INTO "user" (id, email) VALUES ('carol', 'c@example.test') ON CONFLICT DO NOTHING;`);
  await client.query(`INSERT INTO account_preferences (user_id, buddy) VALUES ('carol', $1::jsonb)`, [JSON.stringify({ enabled: false, shape: "triangle", color: "teal", name: "<b>Kit</b>" })]);
  assert.deepEqual(await buddyOf(url, "carol"), { v: 1, enabled: false, name: "bKit/b", shape: "cloud", color: "#2fb35c" });
});
