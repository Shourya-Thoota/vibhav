import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { config } from "../src/config.js";
import { paypalSubscriptions, creditLedger } from "../src/db/schema.js";

config.databaseUrl ||= "postgresql://unused:unused@127.0.0.1:9/unused";
Object.assign(config.paypal, {
  checkoutEnabled: true, environment: "sandbox", clientId: "test-client", clientSecret: "test-secret", webhookId: "test-webhook",
});
const { applyPayPalSubscriptionEvent, paypalEntitlement, paypalPlanMatches } = await import("../src/billing/paypal-subscriptions.js");
const { applyPayPalCreditEvent, confirmPayPalCreditOrder, createPayPalCreditOrder } = await import("../src/billing/paypal-credits.js");
const { getSubscriptionForUser } = await import("../src/billing/service.js");
const { planSourceFor, rowMayGrant } = await import("../src/billing/plan-source.js");

const attemptId = "c41a6320-bc09-4add-b453-9a233d775069";
const subscriptionId = "I-TESTSUBSCRIPTION";
const planId = "P-TESTPLAN";
const attempt = { id: attemptId, userId: "member", priceLookupKey: "vibhavgpt_plus_monthly", planId, trial: true, amountCents: 499 };
const money = (value) => ({ currency_code: "USD", value });
const date = (days) => new Date(Date.now() + days * 86_400_000);

async function database(t) {
  const client = new PGlite();
  t.after(() => client.close());
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  for (const { tag } of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${tag}.sql`, import.meta.url), "utf8"));
  return drizzle(client);
}

test("PayPal only accepts matching USD plans and a genuine seven-day free trial", () => {
  const regular = {
    tenure_type: "REGULAR", total_cycles: 0, frequency: { interval_unit: "MONTH", interval_count: 1 },
    pricing_scheme: { fixed_price: money("4.99") },
  };
  const trial = { tenure_type: "TRIAL", total_cycles: 1, frequency: { interval_unit: "DAY", interval_count: 7 } };
  const plan = { status: "ACTIVE", billing_cycles: [trial, regular] };
  const spec = { price: 4.99, period: "MONTH" };
  assert.equal(paypalPlanMatches(plan, spec, true), true);
  assert.equal(paypalPlanMatches(plan, spec, false), false);
  assert.equal(paypalPlanMatches({ ...plan, status: "INACTIVE" }, spec, true), false);
  assert.equal(paypalPlanMatches({ ...plan, taxes: { percentage: "7.0" } }, spec, true), false);
  assert.equal(paypalPlanMatches(plan, { ...spec, price: 1 }, true), false);
});

test("PayPal failed payments cannot extend a previously confirmed paid period", () => {
  const now = new Date();
  const previousStart = date(-31);
  const previousEnd = date(-1);
  const prior = { subscriptionId, billingSource: "paypal", status: "active", currentPeriodStartedAt: previousStart, currentPeriodEndsAt: previousEnd };
  const remote = { id: subscriptionId, status: "ACTIVE", billing_info: { next_billing_time: date(29).toISOString() } };
  const record = paypalEntitlement({
    attempt: { ...attempt, trial: false }, remote, current: prior, paid: { time: previousStart.toISOString() }, now,
  });
  assert.equal(record.status, "past_due");
  assert.equal(record.currentPeriodEndsAt, null);
  assert.equal(rowMayGrant(record), false);
  assert.equal(planSourceFor(record), "paypal", "an unpaid subscription can still be managed");
});

test("PayPal subscription webhooks grant a verified trial and preserve only the paid period on cancellation", async (t) => {
  const db = await database(t);
  await db.insert(paypalSubscriptions).values({ ...attempt, status: "APPROVAL_PENDING", providerId: subscriptionId });
  const start = date(-1);
  const end = new Date(start.getTime() + 7 * 86_400_000);
  const remote = {
    id: subscriptionId, plan_id: planId, custom_id: attempt.id, status: "ACTIVE", start_time: start.toISOString(),
    billing_info: { next_billing_time: end.toISOString() },
  };
  const client = { request: async () => remote };
  const activation = { event_type: "BILLING.SUBSCRIPTION.ACTIVATED", resource: { id: subscriptionId } };
  await applyPayPalSubscriptionEvent(activation, client, db);
  let active = await getSubscriptionForUser(attempt.userId, db);
  assert.equal(active.status, "trialing");
  assert.equal(active.tier, "plus");
  assert.equal(active.billingSource, "paypal");
  assert.equal(rowMayGrant(active), true);
  remote.status = "CANCELLED";
  delete remote.billing_info.next_billing_time;
  await applyPayPalSubscriptionEvent({ ...activation, event_type: "BILLING.SUBSCRIPTION.CANCELLED" }, client, db);
  await applyPayPalSubscriptionEvent(activation, client, db);
  active = await getSubscriptionForUser(attempt.userId, db);
  assert.equal(active.cancelAtPeriodEnd, true);
  assert.equal(active.currentPeriodEndsAt.toISOString(), end.toISOString());
  assert.equal(rowMayGrant(active, date(8)), false);
});

test("PayPal captures a matching order once and reverses its credits once on a full refund", async (t) => {
  const db = await database(t);
  const orderId = "PAYPALTESTORDER";
  const captureId = "PAYPALTESTCAPTURE";
  let orderStatus = "CREATED";
  let captureStatus = "COMPLETED";
  let captureCalls = 0;
  let shownAmount = money("5.00");
  const resource = () => ({
    id: orderId, intent: "CAPTURE", status: orderStatus,
    purchase_units: [{ custom_id: attemptId, amount: shownAmount,
      ...(orderStatus === "COMPLETED" ? { payments: { captures: [{ id: captureId, status: captureStatus, amount: money("5.00") }] } } : {}) }],
  });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/token")) return Response.json({ access_token: "test-token", expires_in: 3600 });
    if (path === "/v2/checkout/orders") {
      const body = JSON.parse(init.body);
      assert.equal(init.headers["PayPal-Request-Id"], attemptId);
      assert.equal(body.purchase_units[0].custom_id, attemptId);
      assert.deepEqual(body.purchase_units[0].amount, money("5.00"));
      return Response.json({ id: orderId, status: "CREATED", links: [{ rel: "payer-action", href: "https://www.sandbox.paypal.com/approve" }] });
    }
    if (path.endsWith("/capture")) { captureCalls += 1; orderStatus = "COMPLETED"; }
    return Response.json(resource());
  });
  const checkout = await createPayPalCreditOrder({ userId: "buyer", amount: 5, attemptId }, db);
  assert.equal(checkout.url, "https://www.sandbox.paypal.com/approve");
  await assert.rejects(confirmPayPalCreditOrder("other", attemptId, db), /not found/);
  orderStatus = "APPROVED";
  shownAmount = money("0.01");
  await assert.rejects(confirmPayPalCreditOrder("buyer", attemptId, db), /did not match/);
  assert.equal(captureCalls, 0);
  shownAmount = money("5.00");
  await confirmPayPalCreditOrder("buyer", attemptId, db);
  await confirmPayPalCreditOrder("buyer", attemptId, db);
  assert.equal(captureCalls, 1);
  assert.deepEqual((await db.select().from(creditLedger)).map((row) => row.credits), [checkout.credits]);

  captureStatus = "REFUNDED";
  const refund = { event_type: "PAYMENT.CAPTURE.REFUNDED", resource: {
    id: "PAYPALREFUND", links: [{ rel: "up", href: `https://api-m.sandbox.paypal.com/v2/payments/captures/${captureId}` }],
  } };
  const refundClient = { request: async (path) => path.includes("/captures/")
    ? { id: captureId, status: captureStatus, amount: money("5.00") } : resource() };
  await applyPayPalCreditEvent(refund, refundClient, db);
  await applyPayPalCreditEvent(refund, refundClient, db);
  const ledger = await db.select().from(creditLedger);
  assert.equal(ledger.length, 2);
  assert.equal(ledger.reduce((sum, row) => sum + row.credits, 0), 0);
});
