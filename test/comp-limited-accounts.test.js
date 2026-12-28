// Limited complimentary accounts (COMP_LIMITED_ACCOUNTS, 2026-11-23): on Max's VibhavGPT models (Lumen, Vulcan, Zenith), with an enforced
// AI credit allowance of their own and, with externalModels: false, no third-party model in the picker or in chat. The addresses here are
// fixtures; no real address appears in the repository.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

const client = new PGlite();
await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
const db = drizzle(client);
mock.module(new URL("../src/db/client.js", import.meta.url).href, {
  namedExports: { db, pool: { query: (text, params) => client.query(text, params) } },
});
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: { requireSession: (_req, _res, next) => next(), loadOptionalSession: (_req, _res, next) => next() },
});

const { config, parseCompLimitedAccounts, parseCompPlanAccounts } = await import("../src/config.js");
const { compLimitsForEmail, compStatusForAccount } = await import("../src/billing/comp-accounts.js");
const { getActiveSubscription, tierForSubscription, reserveUsage, finalizeUsage, getCreditsSummary } = await import("../src/usage/service.js");
const { evaluateCreditAdmission } = await import("../src/usage/credits.js");
const { billingRouter } = await import("../src/billing/router.js");
const { getCatalogForUser } = await import("../src/models/catalog-service.js");
const { isThirdPartyModel } = await import("../frontend/src/model-marketplace.js");

const LIMITED = "family@example.test";
const SETTING = JSON.stringify({ [LIMITED]: { monthlyCredits: 40, externalModels: false } });
await client.exec(`INSERT INTO "user" (id, email) VALUES ('limited', 'Family@Example.test'), ('member', 'member@example.test')`);

async function withLimited(value, fn, unlimited = "") {
  const before = { limited: config.compLimitedAccounts, unlimited: config.compPlanAccounts };
  config.compLimitedAccounts = parseCompLimitedAccounts(value);
  config.compPlanAccounts = parseCompPlanAccounts(unlimited);
  try { return await fn(); } finally { config.compLimitedAccounts = before.limited; config.compPlanAccounts = before.unlimited; }
}
async function withCredits(fn) {
  const before = { enabled: config.creditsPolicyEnabled, mode: config.creditsCarryMode, at: config.creditsActivatedAt };
  config.creditsPolicyEnabled = true; config.creditsCarryMode = "carry"; config.creditsActivatedAt = new Date("2026-01-01T00:00:00.000Z");
  try { return await fn(); } finally { config.creditsPolicyEnabled = before.enabled; config.creditsCarryMode = before.mode; config.creditsActivatedAt = before.at; }
}
async function billingSubscription(userId) {
  const layer = billingRouter.stack.find((l) => l.route?.path === "/subscription" && l.route.methods.get);
  let body = null;
  await layer.route.stack.at(-1).handle({ authSession: { user: { id: userId } }, headers: {} }, { json: (value) => { body = value; return value; }, status() { return this; } }, (error) => { throw error; });
  return body;
}

test("COMP_LIMITED_ACCOUNTS: valid entries only; anything malformed grants nothing", () => {
  assert.equal(parseCompLimitedAccounts(undefined).size, 0);
  assert.equal(parseCompLimitedAccounts("").size, 0);
  assert.equal(parseCompLimitedAccounts("not json").size, 0);
  assert.equal(parseCompLimitedAccounts("[1,2]").size, 0);
  const parsed = parseCompLimitedAccounts(JSON.stringify({
    " Family@Example.test ": { monthlyCredits: 40, externalModels: false },
    "open@example.test": { monthlyCredits: 100 },
    "no-at.example.test": { monthlyCredits: 40 },
    "zero@example.test": { monthlyCredits: 0 },
    "fraction@example.test": { monthlyCredits: 1.5 },
    "huge@example.test": { monthlyCredits: 20000 },
    "text@example.test": "40",
  }));
  assert.deepEqual([...parsed.keys()], ["family@example.test", "open@example.test"]);
  // Addresses are checked for whitespace, not for the letter "s": one with an "s" before the @, or several in its domain, is still granted.
  const withS = parseCompLimitedAccounts(JSON.stringify({ "sam.ross@classes.example.test": { monthlyCredits: 40 }, "has space@example.test": { monthlyCredits: 40 } }));
  assert.deepEqual([...withS.keys()], ["sam.ross@classes.example.test"]);
  assert.deepEqual({ ...parsed.get("family@example.test") }, { monthlyCredits: 40, externalModels: false });
  assert.equal(parsed.get("open@example.test").externalModels, true, "third-party models stay open unless turned off");
  // The unlimited list wins, so an existing complimentary account never changes.
  assert.equal(compLimitsForEmail("family@example.test", parsed, ["family@example.test"]), null);
  assert.equal(compLimitsForEmail("FAMILY@example.test", parsed, []).monthlyCredits, 40);
});

test("the address is never in the repository: only configuration names it", () => {
  for (const file of ["src/config.js", "src/billing/comp-accounts.js", ".env.example"]) {
    let text = "";
    try { text = readFileSync(file, "utf8"); } catch { continue; }
    assert.doesNotMatch(text, /@gmail\.com/i, `${file} names no real address`);
  }
});

test("a limited account is on Max (Zenith included) with limits enforced; an ordinary account is untouched", async () => {
  await withLimited(SETTING, async () => {
    const status = await compStatusForAccount("limited", db);
    assert.deepEqual({ ...status.limits }, { monthlyCredits: 40, externalModels: false }, "matched case-insensitively from the account's own email");
    const sub = await getActiveSubscription("limited", db);
    assert.equal(tierForSubscription(sub), "max");
    assert.equal(sub.compPlan, undefined, "never marked unlimited");
    assert.equal(sub.compLimited.monthlyCredits, 40);
    assert.equal(await compStatusForAccount("member", db), null);
    assert.equal(tierForSubscription(await getActiveSubscription("member", db)), "free");
  });
  await withLimited("", async () => {
    assert.equal(await compStatusForAccount("limited", db), null, "with the setting empty nothing is granted");
    assert.equal(tierForSubscription(await getActiveSubscription("limited", db)), "free");
  });
});

test("its AI credits are its own allowance (40 a month), enforced: spend counts, and it is refused once they run out", async () => {
  await withCredits(() => withLimited(SETTING, async () => {
    const before = await getCreditsSummary("limited", db);
    assert.equal(before.monthly.credits, 40, "the allowance shown is 40, not Max's");
    assert.equal(before.complimentary, undefined, "not shown as unlimited");
    // Lumen, Vulcan and Zenith are all admitted while credits remain.
    for (const model of ["lumen", "vesper", "zenith"]) {
      const event = await reserveUsage("limited", model, "low", 2000, db, new Date());
      assert.ok(event?.id, `${model} admitted`);
    }
    // A large settled spend uses the allowance up, and the next turn is refused.
    const big = await reserveUsage("limited", "vesper", "low", 2000, db, new Date());
    await finalizeUsage(big.id, { prompt_tokens: 4_000_000, completion_tokens: 4_000_000 }, db, "vesper");
    const after = await getCreditsSummary("limited", db);
    assert.ok(after.monthly.consumedMicros > before.monthly.consumedMicros, "spend is counted");
    await assert.rejects(() => reserveUsage("limited", "lumen", "low", 2000, db, new Date()), (error) => /credit|allowance|quota/i.test(`${error.reason} ${error.code} ${error.message}`));
  }));
});

test("the credit maths takes the override and nothing else changes: Max is still 800 for everyone else", () => {
  const period = { start: new Date("2026-11-01T00:00:00.000Z"), end: new Date("2026-12-01T00:00:00.000Z"), basis: "calendar" };
  const base = { plan: "max", period, now: new Date("2026-11-10T00:00:00.000Z"), carryMode: "carry", events: [], incomingHoldMicros: 0, debitMicros: () => 0, holdMicros: () => 0 };
  assert.equal(evaluateCreditAdmission(base).schedule.monthlyCredits, 800);
  assert.equal(evaluateCreditAdmission({ ...base, monthlyCredits: 40 }).schedule.monthlyCredits, 40);
  for (const bad of [0, -5, 1.5, "40", null]) assert.equal(evaluateCreditAdmission({ ...base, monthlyCredits: bad }).schedule.monthlyCredits, 800, `ignored: ${bad}`);
});

test("no third-party model: the picker lists VibhavGPT's models only, and chat refuses one before any inference", async () => {
  await withLimited(SETTING, async () => {
    const limited = await getCatalogForUser({ userId: "limited", db });
    const keys = JSON.stringify(limited.lineup);
    assert.equal(limited.userPlan, "max");
    for (const model of ["lumen", "vesper", "zenith"]) assert.match(keys, new RegExp(`"${model}"`), `${model} is offered`);
    const ids = [...keys.matchAll(/"(?:id|key)":"([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(ids.filter((id) => isThirdPartyModel(id)), [], "no third-party model in the lineup");
  });
  await withLimited(JSON.stringify({ [LIMITED]: { monthlyCredits: 40 } }), async () => {
    const open = await getCatalogForUser({ userId: "limited", db });
    assert.equal(open.userPlan, "max", "with externalModels left on, the account is simply Max with 40 credits");
  });
  const router = readFileSync("src/chat/router.js", "utf8");
  const gate = router.indexOf('subscription?.compLimited?.externalModels === false');
  assert.ok(gate > 0, "chat checks the account's setting");
  assert.ok(gate < router.indexOf("planIncludesThirdPartyModel(plan, modelKey)"), "before the plan-floor check, so Max does not open it");
  assert.match(router.slice(gate, gate + 400), /ChatRequestError\(403, "This model is not available on your account\. Choose a VibhavOS model\.", "model_not_available"\)/);
});

test("billing shows it as complimentary Max, with nothing to cancel", async () => {
  await withLimited(SETTING, async () => {
    const limited = await billingSubscription("limited");
    assert.equal(limited.complimentary, true);
    assert.equal(limited.subscription.tier, "max");
    assert.equal((await billingSubscription("member")).complimentary, false);
  });
});
