// Usage credits (2026-11-27): the purchased balance's new name, its packs, and the money paths around it. A throwaway in-memory PostgreSQL
// (PGlite) and a mocked Stripe object only: no network, no Stripe key, nothing live.
//   - a purchase credits the right user once; a repeated or second webhook event for the same checkout never double-credits;
//   - a checkout made before the rename (the Flex Credits / image & document credits era) still credits correctly when its event arrives;
//   - pack prices are used only when configured and confirmed by Stripe, otherwise checkout builds the price as it always has;
//   - spending reduces the balance and is refused at zero; the balance reads the same through the ledger and the usage_credit_balances view;
//   - the old API field still works beside the new one.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";
const uploads = fs.mkdtempSync(path.join(os.tmpdir(), "usage-credits-"));
process.env.UPLOAD_STORAGE_PATH = uploads;

const client = new PGlite();
await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
const db = drizzle(client);
mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db, pool: { query: (text, params) => client.query(text, params) } } });

const schema = await import("../src/db/schema.js");
const { applySubscriptionEvent, grantCreditPurchase, createCreditCheckoutSession, creditCheckoutSessionParams } = await import("../src/billing/service.js");
const { USAGE_CREDIT_PACKS, usageCreditLineItem, configuredPackPriceId, packForCents } = await import("../src/billing/usage-credit-packs.js");
const { reserveDocumentGeneration, getCreditBalance } = await import("../src/usage/service.js");
const { buildUsageOverview } = await import("../src/usage/overview.js");
const flexModule = await import("../frontend/src/flex-credits.js");
const { eq } = await import("drizzle-orm");

test.after(async () => { await client.close(); fs.rmSync(uploads, { recursive: true, force: true }); });

let counter = 0;
async function addUser(tier = "plus", { credits = 0, documentsUsed = 0 } = {}) {
  const id = `uc-${tier}-${++counter}`;
  await client.query(`INSERT INTO "user" (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, `${id}@example.com`]);
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled) VALUES ($1, false) ON CONFLICT DO NOTHING", [id]);
  if (tier !== "free") {
    await db.insert(schema.subscriptions).values({ userId: id, tier, status: "active", currentPeriodStartedAt: new Date(Date.now() - 10 * 86_400_000), currentPeriodEndsAt: new Date(Date.now() + 20 * 86_400_000) });
  }
  if (credits) await db.insert(schema.creditLedger).values({ userId: id, credits, kind: "stripe_purchase", externalReference: `stripe_checkout:cs_test_seed_${id}` });
  for (let i = 0; i < documentsUsed; i += 1) await db.insert(schema.usageEvents).values({ userId: id, model: "__document__", createdAt: new Date() });
  return id;
}
const viewBalance = async (userId) => Number((await client.query(`SELECT balance FROM usage_credit_balances WHERE user_id = $1`, [userId])).rows[0]?.balance ?? 0);
const purchases = async (userId) => (await db.select().from(schema.creditLedger).where(eq(schema.creditLedger.userId, userId))).filter((row) => row.kind === "stripe_purchase");

// A paid checkout.session.completed event, as Stripe sends it for a credit purchase.
function paidCheckoutEvent({ eventId, sessionId, userId, credits, type = "checkout.session.completed", extra = {} }) {
  return {
    id: eventId,
    type,
    data: { object: { id: sessionId, object: "checkout.session", mode: "payment", payment_status: "paid", client_reference_id: userId, metadata: { kind: "credit_purchase", userId, credits: String(credits), amountCents: String(credits) }, ...extra } },
  };
}

test("the on-screen name is usage credits; the legacy constants still resolve, to the new values", () => {
  assert.equal(flexModule.USAGE_CREDITS_NAME, "Usage credits");
  assert.equal(flexModule.USAGE_CREDITS_FORMER_NAME, "image & document credits");
  assert.equal(flexModule.FLEX_NAME, flexModule.USAGE_CREDITS_NAME, "legacy alias");
  assert.equal(flexModule.FLEX_FORMER_NAME, flexModule.USAGE_CREDITS_FORMER_NAME, "legacy alias");
  assert.equal(flexModule.purchaseButtonLabel(500), "Buy usage credits");
  assert.equal(flexModule.BUY_USAGE_CREDITS_LABEL, "Buy usage credits");
  // Prices and what a credit buys are unchanged: $1 = 100 credits, 1 credit per extra Plus document, $1 to $500 in $0.10 steps.
  assert.equal(flexModule.creditsForCents(100), 100);
  assert.deepEqual([...flexModule.CREDIT_PURCHASE.presets], [5, 10, 20, 50]);
  assert.equal(flexModule.CREDIT_SPEND.extraDocument, 1);
});

test("packs: the four preset amounts, each with its own price variable and the same credits as today", () => {
  assert.deepEqual(USAGE_CREDIT_PACKS.map((p) => [p.dollars, p.credits, p.priceEnv]), [
    [5, 500, "STRIPE_USAGE_CREDITS_PACK_5"],
    [10, 1000, "STRIPE_USAGE_CREDITS_PACK_10"],
    [20, 2000, "STRIPE_USAGE_CREDITS_PACK_20"],
    [50, 5000, "STRIPE_USAGE_CREDITS_PACK_50"],
  ]);
  assert.equal(packForCents(1250), null, "a custom amount is not a pack");
  assert.equal(configuredPackPriceId(packForCents(500), { STRIPE_USAGE_CREDITS_PACK_5: "  price_Test123  " }), "price_Test123");
  assert.equal(configuredPackPriceId(packForCents(500), { STRIPE_USAGE_CREDITS_PACK_5: "sk_test_not_a_price" }), null, "only a price id counts");
  assert.equal(configuredPackPriceId(packForCents(500), {}), null);
});

test("no pack price set: checkout builds the price exactly as before, and never asks Stripe for a price", async () => {
  const stripe = { prices: { retrieve: async () => { throw new Error("must not be called"); } } };
  const { lineItem, source } = await usageCreditLineItem({ cents: 500, credits: 500 }, { stripe, env: {} });
  assert.equal(source, "built_price");
  assert.deepEqual(lineItem, { quantity: 1, price_data: { currency: "usd", unit_amount: 500, product_data: { name: "VibhavOS usage credits (500)" } } });
});

test("a configured pack price is used only when Stripe confirms it is active, one-time, USD and exactly the amount", async () => {
  const env = { STRIPE_USAGE_CREDITS_PACK_10: "price_PackTen" };
  const good = { prices: { retrieve: async (id) => ({ id, active: true, type: "one_time", currency: "usd", unit_amount: 1000 }) } };
  assert.deepEqual(await usageCreditLineItem({ cents: 1000, credits: 1000 }, { stripe: good, env }), { lineItem: { price: "price_PackTen", quantity: 1 }, source: "pack_price", packId: "usage_credits_10" });

  for (const [label, price] of [
    ["a different amount", { active: true, type: "one_time", currency: "usd", unit_amount: 999 }],
    ["archived", { active: false, type: "one_time", currency: "usd", unit_amount: 1000 }],
    ["recurring", { active: true, type: "recurring", currency: "usd", unit_amount: 1000 }],
    ["another currency", { active: true, type: "one_time", currency: "eur", unit_amount: 1000 }],
  ]) {
    const mismatches = [];
    const result = await usageCreditLineItem({ cents: 1000, credits: 1000 }, { stripe: { prices: { retrieve: async () => price } }, env, onMismatch: (d) => mismatches.push(d) });
    assert.equal(result.source, "built_price", `${label}: falls back`);
    assert.equal(result.lineItem.price_data.unit_amount, 1000, `${label}: the person pays exactly the amount shown`);
    assert.equal(mismatches.length, 1, `${label}: the fallback is logged`);
  }
  const unreachable = await usageCreditLineItem({ cents: 1000, credits: 1000 }, { stripe: { prices: { retrieve: async () => { throw new Error("down"); } } }, env });
  assert.equal(unreachable.source, "built_price", "Stripe unreachable: falls back");
});

test("createCreditCheckoutSession: the credits granted come from the server, whichever price is used", async () => {
  const saved = process.env.STRIPE_USAGE_CREDITS_PACK_20;
  process.env.STRIPE_USAGE_CREDITS_PACK_20 = "price_PackTwenty";
  try {
    let created;
    const stripe = {
      prices: { retrieve: async (id) => ({ id, active: true, type: "one_time", currency: "usd", unit_amount: 2000 }) },
      checkout: { sessions: { create: async (params) => { created = params; return { url: "https://checkout.example.test/pack" }; } } },
    };
    const result = await createCreditCheckoutSession({ userId: "uc-checkout", email: "uc@example.com", amount: 20, origin: "https://vibhavgpt.com" }, { stripe, getCustomer: async () => "cus_test_uc" });
    assert.equal(result.credits, 2000);
    assert.deepEqual(created.line_items, [{ price: "price_PackTwenty", quantity: 1 }]);
    assert.equal(created.metadata.credits, "2000");
    assert.equal(created.metadata.kind, "credit_purchase");
    assert.equal(created.mode, "payment", "a one-time payment, never a subscription");
    assert.match(created.custom_text.submit.message, /usage credits/);
  } finally {
    if (saved === undefined) delete process.env.STRIPE_USAGE_CREDITS_PACK_20; else process.env.STRIPE_USAGE_CREDITS_PACK_20 = saved;
  }
  // A custom amount never uses a pack price.
  const params = creditCheckoutSessionParams({ userId: "u", customerId: "cus_test", cents: 1250, credits: 1250, redirects: { successUrl: "s", cancelUrl: "c" } });
  assert.equal(params.line_items[0].price_data.unit_amount, 1250);
});

test("a purchase credits the right user once: a repeated event, and a second event for the same checkout, add nothing", async () => {
  const buyer = await addUser("plus");
  const bystander = await addUser("plus", { credits: 30 });
  const event = paidCheckoutEvent({ eventId: "evt_test_1", sessionId: "cs_test_once", userId: buyer, credits: 500 });

  assert.equal(await applySubscriptionEvent(event), true, "first delivery credits");
  assert.equal(await applySubscriptionEvent(event), false, "the same event again credits nothing");
  assert.equal(await applySubscriptionEvent({ ...event, id: "evt_test_1_retry" }), false, "a redelivery with a new event id credits nothing");
  assert.equal(await applySubscriptionEvent(paidCheckoutEvent({ eventId: "evt_test_1_async", sessionId: "cs_test_once", userId: buyer, credits: 500, type: "checkout.session.async_payment_succeeded" })), false, "the async success event for the same checkout credits nothing");

  assert.equal(await getCreditBalance(buyer), 500);
  assert.equal(await viewBalance(buyer), 500, "the usage_credit_balances view agrees");
  assert.equal((await purchases(buyer)).length, 1, "one ledger row");
  assert.equal(await getCreditBalance(bystander), 30, "nobody else is credited");

  // An unpaid checkout credits nothing; a different, paid checkout credits again.
  assert.equal(await applySubscriptionEvent({ ...paidCheckoutEvent({ eventId: "evt_test_unpaid", sessionId: "cs_test_unpaid", userId: buyer, credits: 500 }), data: { object: { ...paidCheckoutEvent({ eventId: "x", sessionId: "cs_test_unpaid", userId: buyer, credits: 500 }).data.object, payment_status: "unpaid" } } }), false);
  assert.equal(await applySubscriptionEvent(paidCheckoutEvent({ eventId: "evt_test_2", sessionId: "cs_test_second", userId: buyer, credits: 1000 })), true);
  assert.equal(await getCreditBalance(buyer), 1500);
});

test("concurrent deliveries of the same event still credit once", async () => {
  const buyer = await addUser("plus");
  const event = paidCheckoutEvent({ eventId: "evt_test_race", sessionId: "cs_test_race", userId: buyer, credits: 200 });
  const results = await Promise.all(Array.from({ length: 5 }, () => applySubscriptionEvent(event)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await getCreditBalance(buyer), 200);
});

test("a checkout started before the rename (the legacy Flex Credits era) still credits the right user when its event arrives", async () => {
  const buyer = await addUser("plus", { credits: 18 });
  // Sessions created by the old code: a built price named for "image & document credits", the same metadata. Credits come from the
  // metadata the server wrote, never from the product name or price, so the event credits exactly as before.
  const legacy = paidCheckoutEvent({
    eventId: "evt_test_legacy",
    sessionId: "cs_test_legacy_flex",
    userId: buyer,
    credits: 200,
    extra: { line_items: { data: [{ price: { id: "price_legacy_flex_era", product: { name: "VibhavGPT image & document credits (200)" } } }] } },
  });
  assert.equal(await applySubscriptionEvent(legacy), true);
  assert.equal(await applySubscriptionEvent(legacy), false, "and only once");
  assert.equal(await getCreditBalance(buyer), 218, "18 already held + 200 bought = 218");
  assert.equal(await viewBalance(buyer), 218);

  // A pack-price checkout (after the owner sets STRIPE_USAGE_CREDITS_PACK_*) carries the same metadata and credits the same way.
  const pack = paidCheckoutEvent({ eventId: "evt_test_pack", sessionId: "cs_test_pack", userId: buyer, credits: 500, extra: { line_items: { data: [{ price: { id: "price_PackFive" } }] } } });
  assert.equal(await applySubscriptionEvent(pack), true);
  assert.equal(await getCreditBalance(buyer), 718);
});

test("grantCreditPurchase refuses anything malformed rather than guessing", async () => {
  const buyer = await addUser("plus");
  for (const bad of [{ credits: "0" }, { credits: "-5" }, { credits: "12.5" }, { credits: "abc" }, { userId: "" }, { checkoutSessionId: "" }]) {
    assert.equal(await grantCreditPurchase({ userId: buyer, credits: "100", checkoutSessionId: `cs_test_bad_${JSON.stringify(bad)}`, ...bad }), false, JSON.stringify(bad));
  }
  assert.equal(await getCreditBalance(buyer), 0);
});

test("spending reduces the balance, one credit per extra Plus document, and is refused at zero", async () => {
  const plus = await addUser("plus", { credits: 2, documentsUsed: 20 });
  assert.equal(await getCreditBalance(plus), 2);
  await reserveDocumentGeneration(plus);
  assert.equal(await getCreditBalance(plus), 1);
  assert.equal(await viewBalance(plus), 1);
  await reserveDocumentGeneration(plus);
  assert.equal(await getCreditBalance(plus), 0);
  await assert.rejects(reserveDocumentGeneration(plus), (error) => {
    assert.match(String(error.publicMessage ?? error.message), /usage credits/i, "the refusal names usage credits");
    assert.doesNotMatch(String(error.publicMessage ?? error.message), /flex/i);
    return true;
  });
  assert.equal(await getCreditBalance(plus), 0, "never below zero");
});

test("the usage overview sends the balance as usageCredits and, for cached pages, as the legacy flex field: the same object", async () => {
  const overview = buildUsageOverview({ usage: { tier: "plus", periodEndsAt: "2026-12-01T00:00:00.000Z" }, limits: { images: 100, documents: 20 }, flexBalance: 218 });
  assert.equal(overview.usageCredits.balance, 218);
  assert.equal(overview.usageCredits.name, "Usage credits");
  assert.equal(overview.usageCredits.formerName, "image & document credits");
  assert.equal(overview.flex, overview.usageCredits, "the legacy field is the same object");
  assert.doesNotMatch(JSON.stringify(overview), /flex credit/i, "no legacy name in anything the page can show");
  const view = fs.readFileSync(new URL("../frontend/src/usage-overview-view.js", import.meta.url), "utf8");
  assert.match(view, /usage\.overview\?\.usageCredits \?\? usage\.overview\?\.flex/, "the page reads the new field, or the old one from a server not yet updated");
});
