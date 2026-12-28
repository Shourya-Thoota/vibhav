/**
 * Every thinking level works for every model (2026-11-21). Choosing Medium on Vulcan was refused with "Choose a valid thinking effort.":
 * the preferences route kept its own list of levels, without "medium", instead of the one the app and the server share
 * (frontend/src/thinking-levels.js). These walk every model in the catalog (the house models, Study, and every marketplace model) through
 * the three steps a level goes through, at Low, Medium, High and Max, and at the older and provider levels a stored preference may hold:
 *   1. the preferences route (the real PATCH /api/profile/preferences, over an in-memory database): never a 400, and a level it can use;
 *   2. the chat request (thinkingUsageFor for a house model, resolveMarketplaceThinking for a marketplace one): never refused;
 *   3. the upstream payload (reasoningParameter): a reasoning setting the model accepts.
 */
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

const client = new PGlite();
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
mock.module(new URL("../src/db/client.js", import.meta.url).href, {
  namedExports: { db: drizzle(client), pool: { query: (sql, params) => client.query(sql, params) } },
});
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: {
    requireSession: (req, res, next) => (req.authSession ? next() : res.status(401).json({ error: "Sign in is required." })),
    loadOptionalSession: (_req, _res, next) => next(),
  },
});
test.after(async () => { await client.close(); });

const { CUSTOMER_CHAT_MODEL_IDS } = await import("../src/models/customer-catalog.js");
const { THIRD_PARTY_MODELS, marketplaceThinking, resolveMarketplaceThinking } = await import("../frontend/src/model-marketplace.js");
const { UNIFIED_LEVELS, toUnified } = await import("../frontend/src/thinking-levels.js");
const { thinkingUsageFor, THINKING_EFFORTS } = await import("../src/usage/service.js");
const { reasoningParameter, MODEL_REASONING, PROVIDER_EFFORTS } = await import("../src/chat/reasoning-effort.js");
const { profileRouter, storedThinkingLevel } = await import("../src/profile/router.js");

const STANDARD = ["low", "medium", "high", "max"];
// What a stored preference or an older client may still send.
const LEGACY = ["normal", "xhigh", "minimal", "none", "Medium", " HIGH ", "", null, undefined, "banana"];
const HOUSE = [...CUSTOMER_CHAT_MODEL_IDS, "study"];

function assertAcceptedPayload(model, payload, label) {
  if (payload === undefined) return; // a model that takes no reasoning setting at all
  assert.equal(typeof payload, "object", `${label}: an object`);
  if ("effort" in payload) {
    assert.ok(PROVIDER_EFFORTS.includes(payload.effort), `${label}: a known effort (${payload.effort})`);
    const documented = MODEL_REASONING[model]?.efforts;
    if (Array.isArray(documented)) assert.ok(documented.includes(payload.effort), `${label}: one ${model} documents (${payload.effort} of ${documented})`);
  } else {
    assert.ok("enabled" in payload, `${label}: on or off when the model has no effort levels`);
  }
}

test("the catalog under test is the whole catalog", () => {
  assert.deepEqual(CUSTOMER_CHAT_MODEL_IDS, ["lumen", "vesper", "zenith", "tecton"]);
  assert.ok(THIRD_PARTY_MODELS.length >= 5, `${THIRD_PARTY_MODELS.length} marketplace models`);
});

test("house models (Lumen, Vulcan, Zenith, Tecton, Study): every level is accepted, and the upstream setting is one the engine documents", () => {
  for (const model of HOUSE) for (const level of [...STANDARD, ...LEGACY]) {
    const label = `${model} @ ${JSON.stringify(level)}`;
    const stored = storedThinkingLevel(level, undefined);
    assert.ok(THINKING_EFFORTS.includes(stored), `${label}: preferences store a level the server accepts (${stored})`);
    assert.ok(UNIFIED_LEVELS.includes(toUnified(stored)), `${label}: and it reads as Low, Medium or High`);
    const usage = thinkingUsageFor(model, stored);
    assert.ok(THINKING_EFFORTS.includes(usage.effort) || usage.effort === "normal", `${label}: the chat request reads it (${usage.effort})`);
    assertAcceptedPayload(model, reasoningParameter(model, usage.providerEffort === "none" ? false : usage.providerEffort), label);
  }
  // Vulcan, the reported case: Medium is Medium all the way to the engine.
  assert.equal(storedThinkingLevel("medium"), "medium");
  assert.equal(thinkingUsageFor("vesper", "medium").providerEffort, "medium");
  assert.deepEqual(reasoningParameter("vesper", "medium"), { effort: "medium" });
  // High asks for the engine's deepest level, and Low for its lightest.
  assert.deepEqual(reasoningParameter("vesper", thinkingUsageFor("vesper", "high").providerEffort), { effort: "max" });
  assert.deepEqual(reasoningParameter("zenith", thinkingUsageFor("zenith", "high").providerEffort), { effort: "high" });
  assert.deepEqual(reasoningParameter("vesper", thinkingUsageFor("vesper", "low").providerEffort), { effort: "low" });
});

test("marketplace models: every level, an older or another model's level, or none at all is resolved, never refused", () => {
  for (const { id } of THIRD_PARTY_MODELS) {
    const options = marketplaceThinking(id);
    for (const level of [...STANDARD, ...LEGACY]) {
      const label = `${id} @ ${JSON.stringify(level)}`;
      const resolved = resolveMarketplaceThinking(id, level);
      assert.equal(resolved.valid, true, `${label}: never refused`);
      if (!options) {
        assert.equal(resolved.level, null, `${label}: a model without a thinking control ignores the level`);
        continue;
      }
      assert.ok(options.levels.includes(resolved.level), `${label}: one of the levels ${id} documents (${resolved.level} of ${options.levels})`);
      const payload = reasoningParameter(id, { exact: true, effort: resolved.level });
      assert.equal(payload.effort, resolved.level, `${label}: sent exactly`);
    }
    // A level the model documents itself is kept as is (max, xhigh, minimal...). Low, Medium and High are the app's three levels and map
    // by the shared rule instead (High is the model's deepest: "max" for a model that has one).
    if (options) for (const own of options.levels.filter((level) => !UNIFIED_LEVELS.includes(level))) assert.equal(resolveMarketplaceThinking(id, own).level, own, `${id}: its own ${own} is kept`);
  }
});

test("the real preferences route accepts every level and stores one the app can use; a stale level never blocks saving", async (t) => {
  const userId = "effort-user-1";
  await client.query("INSERT INTO user_profiles (user_id, thinking_effort) VALUES ($1, 'normal') ON CONFLICT DO NOTHING", [userId]);
  const { default: express } = await import("express");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.authSession = { user: { id: userId, email: "effort@example.com", name: "Effort Test" } }; next(); });
  app.use("/api/profile", profileRouter);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/profile/preferences`;
  const patch = (body) => fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  // An accepted level is stored as chosen (an explicit xhigh or max is not rewritten); none, minimal and a different case are coerced.
  const cases = [["low", "low"], ["medium", "medium"], ["high", "high"], ["max", "max"], ["xhigh", "xhigh"], ["normal", "normal"], ["minimal", "low"], ["none", "low"], ["Medium", "medium"]];
  for (const [sent, stored] of cases) {
    const response = await patch({ thinkingEffort: sent });
    const body = await response.json();
    assert.equal(response.status, 200, `${sent}: saved (${JSON.stringify(body)})`);
    assert.notEqual(body.error, "Choose a valid thinking effort.");
    assert.equal(body.thinkingEffort, stored, `${sent}: stored as ${stored}`);
  }
  // Something unusable keeps what was saved; another setting saved alone keeps the level too.
  let response = await patch({ thinkingEffort: "banana" });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).thinkingEffort, "medium", "an unusable level keeps the saved one");
  response = await patch({ responseStyle: "concise" });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).thinkingEffort, "medium");
});
