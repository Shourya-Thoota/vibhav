// PayPal's whole payment lifecycle (Batch 7, roadmap #9 and #10), end to end against an in-process PayPal sandbox and a real database
// (PGlite with every migration). The sandbox below answers the REST calls the server makes (OAuth, plans, subscriptions and their
// transactions, orders, captures and webhook signature verification) and keeps the state PayPal would, so each test drives a buyer
// through approval, renewal, failure, cancellation, refund and reversal, and replays webhooks, exactly as PayPal would deliver them.
// No request leaves the process: an unknown URL fails the test. Credentials are placeholders and are never logged.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import express from "express";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { PRODUCT_KNOWLEDGE } from "../frontend/src/product-knowledge.js";
import { config } from "../src/config.js";
import { creditLedger, paypalCreditOrders, paypalSubscriptions, subscriptions } from "../src/db/schema.js";

const SECRET = "sandbox-secret-never-logged";
const TOKEN = "sandbox-access-token-never-logged";
config.databaseUrl ||= "postgresql://unused:unused@127.0.0.1:9/unused";
config.clientOrigins = ["https://vibhavgpt.com"];

// Two PayPal plans per lookup key, as the owner would create them in the sandbox: paid, and the same price after one free 7-day cycle.
const tiers = PRODUCT_KNOWLEDGE.plans.filter(({ id }) => id !== "free");
const planIds = {};
for (const plan of tiers) {
  for (const interval of ["monthly", "yearly"]) {
    const key = `vibhavgpt_${plan.id}_${interval}`;
    const stem = `${plan.id}${interval}`.toUpperCase();
    planIds[key] = { paid: `P-${stem}PAID`, trial: `P-${stem}TRIAL` };
  }
}
Object.assign(config.paypal, {
  checkoutEnabled: true, environment: "sandbox", clientId: "sandbox-client", clientSecret: SECRET, webhookId: "WH-SANDBOX",
  subscriptionPlans: JSON.stringify(planIds),
});

const subs = await import("../src/billing/paypal-subscriptions.js");
const credits = await import("../src/billing/paypal-credits.js");
const billing = await import("../src/billing/service.js");
const { rowMayGrant, planSourceFor } = await import("../src/billing/plan-source.js");
const { createPayPalWebhookHandler } = await import("../src/billing/router.js");
const { APPROVED_MAX_PRICES } = await import("../src/billing/price-check.js");
const { PURCHASE_PATHS } = await import("../src/account/agreements.js");

// The PayPal client is created once and keeps the fetch it was given, so one dispatcher stays installed and each test points it at its own
// sandbox. Loopback requests (the webhook test's own server) go out for real; everything else must be the sandbox.
const loopbackFetch = globalThis.fetch;
let activeSandbox = null;
globalThis.fetch = (target, init) => String(target).startsWith("http://127.0.0.1")
  ? loopbackFetch(target, init)
  : activeSandbox ? activeSandbox.fetchImpl(target, init) : Promise.reject(new Error(`No sandbox for ${target}`));

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const money = (cents) => ({ currency_code: "USD", value: (cents / 100).toFixed(2) });

/** PayPal's sandbox, in process: the state it keeps and the endpoints the server calls. */
function createSandbox() {
  const state = {
    plans: new Map(), subscriptions: new Map(), orders: new Map(), captures: new Map(), requestIds: new Map(),
    verification: "SUCCESS", verifyFails: false, captureOutcome: "COMPLETED", calls: [], seq: 0,
  };
  const next = (prefix) => `${prefix}${String(++state.seq).padStart(6, "0")}`;
  for (const plan of tiers) {
    for (const interval of ["monthly", "yearly"]) {
      const key = `vibhavgpt_${plan.id}_${interval}`;
      const cents = Math.round(Number(plan[interval].slice(1)) * 100);
      const regular = {
        tenure_type: "REGULAR", total_cycles: 0, sequence: 2,
        frequency: { interval_unit: interval === "monthly" ? "MONTH" : "YEAR", interval_count: 1 }, pricing_scheme: { fixed_price: money(cents) },
      };
      const intro = { tenure_type: "TRIAL", total_cycles: 1, sequence: 1, frequency: { interval_unit: "DAY", interval_count: 7 } };
      state.plans.set(planIds[key].paid, { id: planIds[key].paid, status: "ACTIVE", billing_cycles: [{ ...regular, sequence: 1 }], cents });
      state.plans.set(planIds[key].trial, { id: planIds[key].trial, status: "ACTIVE", billing_cycles: [intro, regular], cents });
    }
  }
  const json = (body, status = 200) => Response.json(body, { status });
  const orderView = (order) => ({
    id: order.id, intent: "CAPTURE", status: order.status,
    purchase_units: [{ custom_id: order.customId, amount: order.amount,
      ...(order.capture ? { payments: { captures: [{ ...state.captures.get(order.capture) }] } } : {}) }],
    links: [{ rel: "payer-action", href: `https://www.sandbox.paypal.com/checkoutnow?token=${order.id}` }],
  });
  const subscriptionView = (sub) => ({
    id: sub.id, plan_id: sub.planId, custom_id: sub.customId, status: sub.status, start_time: sub.startTime,
    billing_info: { failed_payments_count: sub.failed, ...(sub.next ? { next_billing_time: sub.next } : {}),
      ...(sub.last ? { last_payment: { amount: money(sub.last.cents), time: sub.last.time } } : {}) },
    links: [{ rel: "approve", href: `https://www.sandbox.paypal.com/webapps/billing/subscriptions?ba_token=${sub.id}` }],
  });
  async function fetchImpl(url, init = {}) {
    const { origin, pathname } = new URL(url);
    assert.equal(origin, "https://api-m.sandbox.paypal.com", "every call goes to the PayPal sandbox, never live");
    const method = init.method ?? "GET";
    state.calls.push(`${method} ${pathname}`);
    if (pathname === "/v1/oauth2/token") {
      assert.equal(init.headers.Authorization, `Basic ${Buffer.from(`sandbox-client:${SECRET}`).toString("base64")}`);
      return json({ access_token: TOKEN, expires_in: 32400 });
    }
    assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
    const body = init.body ? JSON.parse(init.body) : undefined;
    const requestId = init.headers["PayPal-Request-Id"];
    if (method === "POST" && requestId && state.requestIds.has(`${pathname}:${requestId}`)) return json(state.requestIds.get(`${pathname}:${requestId}`)());
    let match;
    if (pathname === "/v1/notifications/verify-webhook-signature") {
      if (state.verifyFails) return json({ name: "INTERNAL_SERVICE_ERROR", debug_id: "abc123" }, 500);
      assert.equal(body.webhook_id, "WH-SANDBOX");
      return json({ verification_status: state.verification });
    }
    if ((match = /^\/v1\/billing\/plans\/(P-[A-Z0-9]+)$/.exec(pathname))) {
      const plan = state.plans.get(match[1]);
      return plan ? json(plan) : json({ name: "RESOURCE_NOT_FOUND" }, 404);
    }
    if (pathname === "/v1/billing/subscriptions" && method === "POST") {
      const sub = { id: next("I-SUB"), planId: body.plan_id, customId: body.custom_id, status: "APPROVAL_PENDING", failed: 0, sales: [] };
      state.subscriptions.set(sub.id, sub);
      state.requestIds.set(`${pathname}:${requestId}`, () => subscriptionView(sub));
      return json(subscriptionView(sub), 201);
    }
    if ((match = /^\/v1\/billing\/subscriptions\/(I-[A-Z0-9]+)(\/cancel|\/transactions)?$/.exec(pathname))) {
      const sub = state.subscriptions.get(match[1]);
      if (!sub) return json({ name: "RESOURCE_NOT_FOUND" }, 404);
      if (match[2] === "/cancel") { sub.status = "CANCELLED"; delete sub.next; return new Response(null, { status: 204 }); }
      if (match[2] === "/transactions") {
        return json({ transactions: sub.sales.map((sale) => ({ id: sale.id, status: sale.status, time: sale.time, amount_with_breakdown: { gross_amount: money(sale.cents) } })) });
      }
      return json(subscriptionView(sub));
    }
    if (pathname === "/v2/checkout/orders" && method === "POST") {
      const unit = body.purchase_units[0];
      const order = { id: next("ORDER"), status: "PAYER_ACTION_REQUIRED", customId: unit.custom_id, amount: unit.amount };
      state.orders.set(order.id, order);
      state.requestIds.set(`${pathname}:${requestId}`, () => orderView(order));
      return json(orderView(order), 201);
    }
    if ((match = /^\/v2\/checkout\/orders\/([A-Z0-9]+)(\/capture)?$/.exec(pathname))) {
      const order = state.orders.get(match[1]);
      if (!order) return json({ name: "RESOURCE_NOT_FOUND" }, 404);
      if (match[2]) {
        if (order.status !== "APPROVED") return json({ name: "UNPROCESSABLE_ENTITY", details: [{ issue: "ORDER_NOT_APPROVED" }] }, 422);
        // What PayPal's sandbox really returned for a declined payment method (verified 2026-12-11): a 422 with this issue, and the
        // order left APPROVED and uncaptured, so every later capture of it is declined again.
        if (state.captureOutcome === "INSTRUMENT_DECLINED") {
          state.declinedCaptures = (state.declinedCaptures ?? 0) + 1;
          return json({ name: "UNPROCESSABLE_ENTITY", details: [{ issue: "INSTRUMENT_DECLINED" }], debug_id: "test" }, 422);
        }
        const capture = { id: next("CAPTURE"), status: state.captureOutcome, amount: order.amount };
        state.captures.set(capture.id, capture);
        order.capture = capture.id;
        order.status = "COMPLETED";
        state.requestIds.set(`${pathname}:${requestId}`, () => orderView(order));
        return json(orderView(order), 201);
      }
      return json(orderView(order));
    }
    if ((match = /^\/v2\/payments\/captures\/([A-Z0-9]+)$/.exec(pathname))) {
      const capture = state.captures.get(match[1]);
      return capture ? json({ ...capture }) : json({ name: "RESOURCE_NOT_FOUND" }, 404);
    }
    throw new Error(`Unexpected PayPal call: ${method} ${pathname}`);
  }
  // What a buyer and PayPal's billing do, between the server's calls.
  const buyer = {
    approveSubscription(id, { at = Date.now() } = {}) {
      const sub = state.subscriptions.get(id);
      const plan = state.plans.get(sub.planId);
      sub.status = "ACTIVE";
      sub.startTime = iso(at);
      if (plan.billing_cycles.length === 2) sub.next = iso(at + 7 * DAY);
      else buyer.charge(id, { at });
    },
    charge(id, { at = Date.now(), cents } = {}) {
      const sub = state.subscriptions.get(id);
      const plan = state.plans.get(sub.planId);
      const sale = { id: next("SALE"), status: "COMPLETED", time: iso(at), cents: cents ?? plan.cents };
      sub.sales.push(sale);
      sub.last = { cents: sale.cents, time: sale.time };
      sub.failed = 0;
      const period = plan.billing_cycles.at(-1).frequency.interval_unit === "YEAR" ? 365 * DAY : 30 * DAY;
      sub.next = iso(Math.max(at, Date.parse(sub.next ?? 0)) + period);
      return sale;
    },
    failPayment(id) { state.subscriptions.get(id).failed += 1; },
    refundSale(saleId, status = "REFUNDED") {
      for (const sub of state.subscriptions.values()) for (const sale of sub.sales) if (sale.id === saleId) sale.status = status;
    },
    approveOrder(id) { state.orders.get(id).status = "APPROVED"; },
    setCapture(id, status) { state.captures.get(id).status = status; },
  };
  return { state, fetchImpl, buyer };
}

async function setup(t) {
  const client = new PGlite();
  t.after(() => client.close());
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  for (const { tag } of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${tag}.sql`, import.meta.url), "utf8"));
  const db = drizzle(client);
  const sandbox = createSandbox();
  activeSandbox = sandbox;
  t.after(() => { activeSandbox = null; });
  const logs = [];
  t.mock.method(console, "warn", (...args) => logs.push(args.join(" ")));
  t.mock.method(console, "error", (...args) => logs.push(args.join(" ")));
  // A stand-in for Stripe's API in trial and open-checkout checks: no history and no open checkout unless a test adds them.
  const stripeHistory = { subscriptions: [], openSessions: [] };
  const stripe = {
    subscriptions: { list: async () => ({ data: stripeHistory.subscriptions }), search: async () => ({ data: stripeHistory.subscriptions }) },
    checkout: { sessions: { list: () => (async function* sessions() { yield* stripeHistory.openSessions; })() } },
  };
  const eligibility = (userId, options) => billing.paypalCheckoutEligibility(userId, { ...options, stripe });
  return { db, sandbox, logs, stripe, stripeHistory, eligibility };
}

const { getPayPalClient: getClient } = await import("../src/billing/paypal.js");

async function subscribe(ctx, userId, priceLookupKey) {
  const url = await subs.createPayPalSubscription({ userId, priceLookupKey, origin: "https://vibhavgpt.com" }, ctx.db, { eligibility: ctx.eligibility });
  const id = new URL(url).searchParams.get("ba_token");
  return { url, id };
}

const event = (type, resource) => ({ id: `WH-${type}-${Math.random().toString(36).slice(2)}`, event_type: type, resource });
const deliver = (ctx, payload) => subs.applyPayPalSubscriptionEvent(payload, getClient(), ctx.db);
const deliverCredit = (ctx, payload) => credits.applyPayPalCreditEvent(payload, getClient(), ctx.db);
const plan = (ctx, userId) => billing.getSubscriptionForUser(userId, ctx.db);

test("subscription: trial, conversion, renewal, duplicate webhooks, failed payment and cancellation keep access exactly to what was paid", async (t) => {
  const ctx = await setup(t);
  const { url, id } = await subscribe(ctx, "buyer", "vibhavgpt_pro_monthly");
  assert.match(url, /^https:\/\/www\.sandbox\.paypal\.com\//);
  // Clicking again before approving opens the same PayPal page; no second subscription is created at PayPal.
  assert.equal((await subscribe(ctx, "buyer", "vibhavgpt_pro_monthly")).url, url);
  assert.equal(ctx.sandbox.state.subscriptions.size, 1);
  // A different plan while that checkout is open is refused.
  await assert.rejects(subscribe(ctx, "buyer", "vibhavgpt_max_yearly"), /already open/);
  assert.equal(ctx.sandbox.state.subscriptions.get(id).planId, planIds.vibhavgpt_pro_monthly.trial, "a first subscription gets the 7-day trial plan");

  // Nothing is granted before PayPal reports the subscription active.
  await deliver(ctx, event("BILLING.SUBSCRIPTION.UPDATED", { id }));
  assert.equal(await plan(ctx, "buyer"), null);

  const start = Date.now() - 60_000;
  ctx.sandbox.buyer.approveSubscription(id, { at: start });
  const activated = event("BILLING.SUBSCRIPTION.ACTIVATED", { id });
  await deliver(ctx, activated);
  let row = await plan(ctx, "buyer");
  assert.deepEqual([row.tier, row.status, row.billingSource], ["pro", "trialing", "paypal"]);
  assert.equal(row.currentPeriodEndsAt.getTime(), start + 7 * DAY);
  assert.equal(rowMayGrant(row), true);
  // The same webhook delivered again, and out of order, changes nothing.
  await deliver(ctx, activated);
  await deliver(ctx, event("BILLING.SUBSCRIPTION.UPDATED", { id }));
  assert.deepEqual(await plan(ctx, "buyer"), { ...row, updatedAt: (await plan(ctx, "buyer")).updatedAt });

  // The trial converts: the first charge opens a paid month.
  const first = ctx.sandbox.buyer.charge(id, { at: Date.now() - 30_000 });
  const sale = event("PAYMENT.SALE.COMPLETED", { id: first.id, billing_agreement_id: id });
  await deliver(ctx, sale);
  await deliver(ctx, sale);
  row = await plan(ctx, "buyer");
  assert.equal(row.status, "active");
  assert.equal(row.currentPeriodStartedAt.toISOString(), first.time);
  const firstEnd = row.currentPeriodEndsAt.getTime();
  assert.ok(firstEnd > Date.now() + 29 * DAY);

  // A renewal extends the period once, however often its webhook arrives.
  const renewal = ctx.sandbox.buyer.charge(id, { at: Date.now() - 10_000 });
  const renewed = event("PAYMENT.SALE.COMPLETED", { id: renewal.id, billing_agreement_id: id });
  await deliver(ctx, renewed);
  await deliver(ctx, renewed);
  row = await plan(ctx, "buyer");
  assert.equal(row.currentPeriodStartedAt.toISOString(), renewal.time);
  assert.ok(row.currentPeriodEndsAt.getTime() > firstEnd, "the renewal extends access");
  const paidThrough = row.currentPeriodEndsAt.getTime();
  assert.equal((await ctx.db.select().from(paypalSubscriptions))[0].paymentId, renewal.id);

  // A failed payment never extends access: the paid period stands, nothing more.
  ctx.sandbox.buyer.failPayment(id);
  ctx.sandbox.state.subscriptions.get(id).next = iso(paidThrough + 30 * DAY);
  await deliver(ctx, event("BILLING.SUBSCRIPTION.PAYMENT.FAILED", { id }));
  row = await plan(ctx, "buyer");
  assert.equal(row.currentPeriodEndsAt.getTime(), paidThrough);
  assert.equal(rowMayGrant(row), true);
  assert.equal(rowMayGrant(row, new Date(paidThrough + 1000)), false, "no access past what was paid");

  // Cancelling from Plan & billing cancels at PayPal and keeps access through the paid period.
  const result = await subs.cancelPayPalSubscription("buyer", ctx.db);
  assert.equal(result.cancelAtPeriodEnd, true);
  assert.equal(ctx.sandbox.state.subscriptions.get(id).status, "CANCELLED");
  await deliver(ctx, event("BILLING.SUBSCRIPTION.CANCELLED", { id }));
  row = await plan(ctx, "buyer");
  assert.equal(row.cancelAtPeriodEnd, true);
  assert.equal(row.currentPeriodEndsAt.getTime(), paidThrough);
  assert.equal(rowMayGrant(row), true);
  assert.equal(rowMayGrant(row, new Date(paidThrough + 1000)), false);
  // Cancelling twice is harmless and calls PayPal no more.
  const cancels = ctx.sandbox.state.calls.filter((call) => call.endsWith("/cancel")).length;
  await subs.cancelPayPalSubscription("buyer", ctx.db);
  assert.equal(ctx.sandbox.state.calls.filter((call) => call.endsWith("/cancel")).length, cancels);
});

test("subscription: a refunded or reversed payment ends access at once, a partial refund does not", async (t) => {
  for (const [status, type, keeps] of [["REFUNDED", "PAYMENT.SALE.REFUNDED", false], ["REVERSED", "PAYMENT.SALE.REVERSED", false], ["PARTIALLY_REFUNDED", "PAYMENT.SALE.REFUNDED", true]]) {
    await t.test(`${type} (${status})`, async (st) => {
      const ctx = await setup(st);
      const { id } = await subscribe(ctx, "member", "vibhavgpt_plus_yearly");
      ctx.sandbox.buyer.approveSubscription(id, { at: Date.now() - 60_000 });
      const paid = ctx.sandbox.buyer.charge(id, { at: Date.now() - 30_000 });
      await deliver(ctx, event("PAYMENT.SALE.COMPLETED", { id: paid.id, billing_agreement_id: id }));
      assert.equal(rowMayGrant(await plan(ctx, "member")), true);
      ctx.sandbox.buyer.refundSale(paid.id, status);
      // A refund event names the sale; PayPal does not always repeat the subscription id on it.
      const refund = event(type, { id: "REFUND01", sale_id: paid.id });
      await deliver(ctx, refund);
      await deliver(ctx, refund);
      const row = await plan(ctx, "member");
      assert.equal(rowMayGrant(row), keeps);
      if (!keeps) {
        assert.equal(row.status, "past_due");
        assert.equal(row.currentPeriodEndsAt, null);
        assert.equal(planSourceFor(row), "paypal", "the subscription can still be canceled from Plan & billing");
      }
    });
  }
});

test("one subscription per account across both providers, and one trial per account ever", async (t) => {
  const ctx = await setup(t);
  // A PayPal checkout that is open, or a PayPal plan in force, blocks a Stripe checkout.
  const { id } = await subscribe(ctx, "dual", "vibhavgpt_plus_monthly");
  await assert.rejects(subs.assertNoPayPalSubscriptionCheckout("dual", ctx.db), /already open/);
  ctx.sandbox.buyer.approveSubscription(id, { at: Date.now() - 60_000 });
  await deliver(ctx, event("BILLING.SUBSCRIPTION.ACTIVATED", { id }));
  await assert.rejects(subs.assertNoPayPalSubscriptionCheckout("dual", ctx.db), /already open/);
  // A Stripe subscription that slips through anyway never replaces the PayPal plan (and Stripe's webhook then cancels it).
  const saved = await billing.saveSubscription({ userId: "dual", billingSource: "stripe", subscriptionId: "sub_dup", customerId: "cus_dup", tier: "max", status: "active", cancelAtPeriodEnd: false, currentPeriodStartedAt: new Date(), currentPeriodEndsAt: new Date(Date.now() + 30 * DAY) }, ctx.db);
  assert.equal(saved, false);
  assert.equal((await plan(ctx, "dual")).billingSource, "paypal");
  // A second PayPal subscription is refused while the first is in force.
  await assert.rejects(subscribe(ctx, "dual", "vibhavgpt_max_monthly"), /already open/);

  // An open Stripe subscription checkout blocks a PayPal one.
  ctx.stripeHistory.openSessions.push({ mode: "subscription" });
  await ctx.db.insert((await import("../src/db/schema.js")).billingCustomers).values({ userId: "stripe-open", customerId: "cus_open" });
  await assert.rejects(subscribe(ctx, "stripe-open", "vibhavgpt_plus_monthly"), /open Stripe checkout/);
  ctx.stripeHistory.openSessions.length = 0;

  // Trials: an account that had a PayPal subscription gets no trial from either provider, even if its plan row is gone.
  await ctx.db.delete(subscriptions).where(eq(subscriptions.userId, "dual"));
  assert.equal(await billing.hadSubscriptionBefore({ userId: "dual", customerId: null }, { stripe: ctx.stripe, executor: ctx.db }), true);
  // And an account that had a Stripe subscription gets the paid PayPal plan, never the trial plan.
  ctx.stripeHistory.subscriptions.push({ id: "sub_old" });
  const returning = await subscribe(ctx, "returning", "vibhavgpt_plus_monthly");
  assert.equal(ctx.sandbox.state.subscriptions.get(returning.id).planId, planIds.vibhavgpt_plus_monthly.paid);
  ctx.stripeHistory.subscriptions.length = 0;
  // A checkout that was never approved does not use up the trial.
  const abandoned = await subscribe(ctx, "fresh", "vibhavgpt_plus_monthly");
  assert.equal(ctx.sandbox.state.subscriptions.get(abandoned.id).planId, planIds.vibhavgpt_plus_monthly.trial);
  assert.equal(await billing.hadSubscriptionBefore({ userId: "fresh", customerId: null }, { stripe: ctx.stripe, executor: ctx.db }), false);

  // Without Stripe the account's Stripe trial history cannot be checked: PayPal checkout is refused plainly (503), never guessed at, and
  // nothing is created at PayPal or locally. (Found in the real sandbox, which ran without a Stripe key.)
  const before = ctx.sandbox.state.subscriptions.size;
  await assert.rejects(subs.createPayPalSubscription({ userId: "no-stripe", priceLookupKey: "vibhavgpt_plus_monthly", origin: "https://vibhavgpt.com" }, ctx.db),
    (error) => error.status === 503 && /currently unavailable/.test(error.message));
  assert.equal(ctx.sandbox.state.subscriptions.size, before);
  assert.equal((await ctx.db.select().from(paypalSubscriptions).where(eq(paypalSubscriptions.userId, "no-stripe"))).length, 0);
});

test("returning from PayPal starts the plan at once, from PayPal's own record, without waiting for the webhook", async (t) => {
  const ctx = await setup(t);
  const { id } = await subscribe(ctx, "returner", "vibhavgpt_plus_monthly");
  // Not yet approved: confirming grants nothing.
  assert.deepEqual(await subs.confirmPayPalSubscription("returner", id, ctx.db), { tier: "free" });
  ctx.sandbox.buyer.approveSubscription(id, { at: Date.now() - 1_000 });
  // Another account cannot confirm it, and malformed IDs are refused before PayPal is asked.
  await assert.rejects(subs.confirmPayPalSubscription("someone-else", id, ctx.db), (error) => error.status === 404);
  await assert.rejects(subs.confirmPayPalSubscription("returner", "I-<script>", ctx.db), (error) => error.status === 400);
  assert.equal(await plan(ctx, "someone-else"), null);
  // The buyer's own return: Plus starts now, as the trial PayPal records, with no webhook delivered.
  assert.deepEqual(await subs.confirmPayPalSubscription("returner", id, ctx.db), { tier: "plus" });
  const started = await plan(ctx, "returner");
  assert.equal(started.status, "trialing");
  assert.equal(started.billingSource, "paypal");
  // The webhook that follows, and a second confirm, change nothing.
  await deliver(ctx, event("BILLING.SUBSCRIPTION.ACTIVATED", { id }));
  assert.deepEqual(await subs.confirmPayPalSubscription("returner", id, ctx.db), { tier: "plus" });
  const after = await plan(ctx, "returner");
  assert.equal(after.currentPeriodEndsAt.getTime(), started.currentPeriodEndsAt.getTime());
  assert.equal(after.status, "trialing");
});

test("an older PayPal checkout approved after a newer one is canceled at PayPal, never double-billed", async (t) => {
  const ctx = await setup(t);
  const older = await subscribe(ctx, "twice", "vibhavgpt_plus_monthly");
  // The first checkout was left open past its 30-minute life, so a new one could start.
  await ctx.db.update(paypalSubscriptions).set({ createdAt: new Date(Date.now() - 31 * 60_000) });
  const newer = await subscribe(ctx, "twice", "vibhavgpt_pro_monthly");
  assert.notEqual(newer.id, older.id);
  ctx.sandbox.buyer.approveSubscription(older.id, { at: Date.now() - 60_000 });
  await deliver(ctx, event("BILLING.SUBSCRIPTION.ACTIVATED", { id: older.id }));
  assert.equal(ctx.sandbox.state.subscriptions.get(older.id).status, "CANCELLED");
  assert.equal(await plan(ctx, "twice"), null);
  ctx.sandbox.buyer.approveSubscription(newer.id, { at: Date.now() - 30_000 });
  await deliver(ctx, event("BILLING.SUBSCRIPTION.ACTIVATED", { id: newer.id }));
  assert.equal((await plan(ctx, "twice")).tier, "pro");
});

test("prices are the server's: PayPal plans must match the site's prices, including Max annual at $499.99", async (t) => {
  const ctx = await setup(t);
  // The PayPal price list is the one the site and Stripe checkout use (Batch 2).
  for (const [key, cents] of Object.entries(APPROVED_MAX_PRICES)) assert.equal(Math.round(subs.paypalPlanSpecs.get(key).price * 100), cents, key);
  assert.equal(subs.paypalPlanSpecs.get("vibhavgpt_max_yearly").period, "YEAR");
  // A sandbox plan left at the old $499.90 is refused before any buyer sees it.
  ctx.sandbox.state.plans.get(planIds.vibhavgpt_max_yearly.trial).billing_cycles[1].pricing_scheme.fixed_price = money(49990);
  await assert.rejects(subscribe(ctx, "max-buyer", "vibhavgpt_max_yearly"), /unavailable for the selected plan/);
  assert.equal(ctx.sandbox.state.subscriptions.size, 0);
  ctx.sandbox.state.plans.get(planIds.vibhavgpt_max_yearly.trial).billing_cycles[1].pricing_scheme.fixed_price = money(49999);
  const { id } = await subscribe(ctx, "max-buyer", "vibhavgpt_max_yearly");
  assert.equal((await ctx.db.select().from(paypalSubscriptions))[0].amountCents, 49999);
  // A plan the server does not sell is refused.
  await assert.rejects(subscribe(ctx, "other", "vibhavgpt_max_weekly"), /unavailable/);
  // A renewal is checked against the price agreed at checkout: a payment of a different amount opens no paid period.
  ctx.sandbox.buyer.approveSubscription(id, { at: Date.now() - 8 * DAY });
  ctx.sandbox.buyer.charge(id, { at: Date.now() - 1000, cents: 100 });
  await deliver(ctx, event("BILLING.SUBSCRIPTION.ACTIVATED", { id }));
  assert.equal(rowMayGrant(await plan(ctx, "max-buyer")), false);
  // A subscriber who agreed to $499.90 before the price moved keeps renewing at that price.
  await ctx.db.update(paypalSubscriptions).set({ amountCents: 49990 });
  const legacy = ctx.sandbox.buyer.charge(id, { at: Date.now() - 500, cents: 49990 });
  await deliver(ctx, event("PAYMENT.SALE.COMPLETED", { id: legacy.id, billing_agreement_id: id }));
  const row = await plan(ctx, "max-buyer");
  assert.deepEqual([row.tier, row.status, rowMayGrant(row)], ["max", "active", true]);
});

test("credits: the server sets the amount, captures once, and grants once however the confirmation and webhooks race", async (t) => {
  const ctx = await setup(t);
  const attemptId = "6d1f0e4a-8a3b-4c1e-9f7a-2b5c3d4e5f60";
  await assert.rejects(credits.createPayPalCreditOrder({ userId: "buyer", amount: 0.5, attemptId }, ctx.db), /Enter an amount|between|at least/i);
  await assert.rejects(credits.createPayPalCreditOrder({ userId: "buyer", amount: 501, attemptId }, ctx.db));
  await assert.rejects(credits.createPayPalCreditOrder({ userId: "buyer", amount: 5, attemptId: "not-a-uuid" }, ctx.db), /Invalid PayPal checkout attempt/);
  const first = await credits.createPayPalCreditOrder({ userId: "buyer", amount: "12.5", attemptId, origin: "https://evil.example" }, ctx.db);
  assert.match(first.url, /^https:\/\/www\.sandbox\.paypal\.com\//);
  const [order] = ctx.sandbox.state.orders.values();
  assert.deepEqual(order.amount, money(1250), "the order total is computed on the server");
  // The same attempt again (a double click or a retry) reuses the order; another account cannot take it over.
  assert.equal((await credits.createPayPalCreditOrder({ userId: "buyer", amount: 12.5, attemptId }, ctx.db)).url, first.url);
  assert.equal(ctx.sandbox.state.orders.size, 1);
  await assert.rejects(credits.createPayPalCreditOrder({ userId: "intruder", amount: 12.5, attemptId }, ctx.db), /Start a new PayPal checkout/);
  await assert.rejects(credits.confirmPayPalCreditOrder("intruder", attemptId, ctx.db), /not found/);
  // Nothing is captured before the buyer approves.
  assert.deepEqual(await credits.confirmPayPalCreditOrder("buyer", attemptId, ctx.db), { status: "PAYER_ACTION_REQUIRED" });

  ctx.sandbox.buyer.approveOrder(order.id);
  const approved = event("CHECKOUT.ORDER.APPROVED", { id: order.id });
  await Promise.all([
    credits.confirmPayPalCreditOrder("buyer", attemptId, ctx.db),
    deliverCredit(ctx, approved),
    deliverCredit(ctx, approved),
    credits.confirmPayPalCreditOrder("buyer", attemptId, ctx.db),
  ]);
  const captureId = order.capture;
  const completed = event("PAYMENT.CAPTURE.COMPLETED", { id: captureId, supplementary_data: { related_ids: { order_id: order.id } } });
  await deliverCredit(ctx, completed);
  await deliverCredit(ctx, completed);
  assert.equal(ctx.sandbox.state.calls.filter((call) => call.endsWith("/capture")).length, 1, "captured once");
  let ledger = await ctx.db.select().from(creditLedger);
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].credits, first.credits);
  assert.equal(ledger[0].externalReference, `paypal_capture:${captureId}`);
  const history = await credits.paypalCreditPurchaseHistory("buyer", ctx.db);
  assert.deepEqual(history.map(({ amountCents, status }) => [amountCents, status]), [[1250, "paid"]]);

  // A partial refund keeps the credits; a full refund reverses them once, however often PayPal says so.
  ctx.sandbox.buyer.setCapture(captureId, "PARTIALLY_REFUNDED");
  const refund = event("PAYMENT.CAPTURE.REFUNDED", { id: "REFUND1", links: [{ rel: "up", href: `https://api-m.sandbox.paypal.com/v2/payments/captures/${captureId}` }] });
  await deliverCredit(ctx, refund);
  assert.equal((await ctx.db.select().from(creditLedger)).length, 1);
  ctx.sandbox.buyer.setCapture(captureId, "REFUNDED");
  await deliverCredit(ctx, refund);
  await deliverCredit(ctx, refund);
  await deliverCredit(ctx, completed);
  ledger = await ctx.db.select().from(creditLedger);
  assert.equal(ledger.length, 2);
  assert.equal(ledger.reduce((sum, row) => sum + row.credits, 0), 0);
  assert.equal((await credits.paypalCreditPurchaseHistory("buyer", ctx.db))[0].status, "refunded");
});

test("credits: a declined or pending capture grants nothing until PayPal completes it, and a reversal takes the credits back once", async (t) => {
  const ctx = await setup(t);
  const ids = ["0b8e6a1c-1d2e-4f3a-8b4c-5d6e7f8a9b0c", "1c9f7b2d-2e3f-4a4b-9c5d-6e7f8a9b0c1d"];
  // Declined.
  await credits.createPayPalCreditOrder({ userId: "card", amount: 5, attemptId: ids[0] }, ctx.db);
  let order = [...ctx.sandbox.state.orders.values()].at(-1);
  ctx.sandbox.buyer.approveOrder(order.id);
  ctx.sandbox.state.captureOutcome = "DECLINED";
  await assert.rejects(credits.confirmPayPalCreditOrder("card", ids[0], ctx.db),
    (error) => error.status === 422 && /declined that payment method/.test(error.message));
  assert.equal((await ctx.db.select().from(creditLedger)).length, 0);
  assert.deepEqual(await credits.paypalCreditPurchaseHistory("card", ctx.db), [], "a declined order is not a purchase");

  // Declined the way PayPal really declines (422 INSTRUMENT_DECLINED, order left APPROVED): the buyer is told to start a new checkout,
  // and nothing captures that order afterwards: not a second confirmation, not PayPal's ORDER.APPROVED webhook (which must be
  // acknowledged, not failed into days of retries), even once the payment method would work.
  const declinedId = "2d0a8c3e-3f4a-4b5c-8d6e-7f8a9b0c1d2e";
  ctx.sandbox.state.captureOutcome = "INSTRUMENT_DECLINED";
  await credits.createPayPalCreditOrder({ userId: "declined", amount: 10, attemptId: declinedId }, ctx.db);
  const declinedOrder = [...ctx.sandbox.state.orders.values()].at(-1);
  ctx.sandbox.buyer.approveOrder(declinedOrder.id);
  await assert.rejects(credits.confirmPayPalCreditOrder("declined", declinedId, ctx.db),
    (error) => error.status === 422 && /declined that payment method/.test(error.message));
  ctx.sandbox.state.captureOutcome = "COMPLETED";
  await assert.rejects(credits.confirmPayPalCreditOrder("declined", declinedId, ctx.db), (error) => error.status === 422);
  await deliverCredit(ctx, event("CHECKOUT.ORDER.APPROVED", { id: declinedOrder.id }));
  assert.equal(ctx.sandbox.state.declinedCaptures, 1, "PayPal was asked to capture the declined order once, never again");
  assert.equal(ctx.sandbox.state.orders.get(declinedOrder.id).status, "APPROVED", "never captured");
  assert.equal((await ctx.db.select().from(creditLedger)).length, 0);
  assert.equal((await ctx.db.select().from(paypalCreditOrders).where(eq(paypalCreditOrders.id, declinedId)))[0].status, "DECLINED");

  // Pending (an eCheck, say), then completed by webhook.
  ctx.sandbox.state.captureOutcome = "PENDING";
  await credits.createPayPalCreditOrder({ userId: "echeck", amount: 20, attemptId: ids[1] }, ctx.db);
  order = [...ctx.sandbox.state.orders.values()].at(-1);
  ctx.sandbox.buyer.approveOrder(order.id);
  assert.deepEqual(await credits.confirmPayPalCreditOrder("echeck", ids[1], ctx.db), { status: "PENDING" });
  assert.equal((await ctx.db.select().from(creditLedger)).length, 0);
  ctx.sandbox.buyer.setCapture(order.capture, "COMPLETED");
  const done = event("PAYMENT.CAPTURE.COMPLETED", { id: order.capture, supplementary_data: { related_ids: { order_id: order.id } } });
  await deliverCredit(ctx, done);
  await deliverCredit(ctx, done);
  assert.equal((await ctx.db.select().from(creditLedger)).length, 1);

  // A chargeback (reversal) takes the credits back, once.
  ctx.sandbox.buyer.setCapture(order.capture, "REVERSED");
  const reversed = event("PAYMENT.CAPTURE.REVERSED", { id: order.capture, supplementary_data: { related_ids: { order_id: order.id } } });
  await deliverCredit(ctx, reversed);
  await deliverCredit(ctx, reversed);
  const ledger = await ctx.db.select().from(creditLedger);
  assert.deepEqual(ledger.map((row) => row.kind).sort(), ["paypal_purchase", "paypal_purchase_reversal"]);
  assert.equal(ledger.reduce((sum, row) => sum + row.credits, 0), 0);
  // A completion delivered late, after the reversal, never grants again.
  await deliverCredit(ctx, done);
  assert.equal((await ctx.db.select().from(creditLedger)).length, 2);
  assert.equal((await ctx.db.select().from(paypalCreditOrders).where(eq(paypalCreditOrders.userId, "echeck")))[0].status, "REVERSED");
});

test("webhooks: only a signature PayPal verifies is acted on; anything else is refused, oversized bodies are cut off, and secrets never reach the logs", async (t) => {
  const ctx = await setup(t);
  const app = express();
  app.post("/api/webhooks/paypal", ...createPayPalWebhookHandler({ executor: ctx.db }));
  const server = app.listen(0);
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/webhooks/paypal`;
  const headers = {
    "content-type": "application/json", "paypal-auth-algo": "SHA256withRSA", "paypal-cert-url": "https://api.sandbox.paypal.com/v1/notifications/certs/CERT",
    "paypal-transmission-id": "a1b2", "paypal-transmission-sig": "sig", "paypal-transmission-time": new Date().toISOString(),
  };
  const body = JSON.stringify(event("PAYMENT.CAPTURE.COMPLETED", { id: "UNKNOWNCAPTURE" }));
  const send = (init) => fetch(url, { method: "POST", ...init });

  assert.equal((await send({ headers: { "content-type": "application/json" }, body })).status, 400, "no signature headers");
  ctx.sandbox.state.verification = "FAILURE";
  assert.equal((await send({ headers, body })).status, 400, "a signature PayPal rejects");
  ctx.sandbox.state.verification = "SUCCESS";
  assert.equal((await send({ headers: { ...headers, "content-type": "text/plain" }, body })).status, 400, "not JSON");
  assert.equal((await send({ headers, body: "{not json" })).status, 400, "malformed");
  assert.equal((await send({ headers, body: "x".repeat(300 * 1024) })).status, 413, "over 256 KB");
  assert.equal((await send({ headers, body })).status, 200, "verified: acknowledged (an unknown capture changes nothing)");
  ctx.sandbox.state.verifyFails = true;
  assert.equal((await send({ headers, body })).status, 503, "verification unavailable: PayPal retries later");
  ctx.sandbox.state.verifyFails = false;
  const verifications = ctx.sandbox.state.calls.filter((call) => call.endsWith("/verify-webhook-signature")).length;
  assert.equal(verifications, 3, "PayPal is asked only when the request carries every signature header and a JSON body");
  for (const line of ctx.logs) {
    assert.doesNotMatch(line, new RegExp(SECRET));
    assert.doesNotMatch(line, new RegExp(TOKEN));
  }
  assert.ok(ctx.logs.some((line) => line.includes("paypal_webhook_failed")), "the failure is logged, without detail that could leak");
});

test("PayPal checkout sits behind the same purchase gate and the web-only rule as Stripe", () => {
  // Both providers share the checkout routes, so the agreements gate (current Terms and Privacy Policy, age check) covers PayPal too.
  for (const path of ["/api/billing/checkout", "/api/billing/credits/checkout"]) assert.ok(PURCHASE_PATHS.includes(path), path);
});

test("sandbox daily plans: honoured only in PayPal's sandbox, never with the live environment", (t) => {
  const spec = subs.paypalPlanSpecs.get("vibhavgpt_pro_monthly");
  const daily = { status: "ACTIVE", billing_cycles: [
    { tenure_type: "TRIAL", total_cycles: 1, frequency: { interval_unit: "DAY", interval_count: 1 } },
    { tenure_type: "REGULAR", total_cycles: 0, frequency: { interval_unit: "DAY", interval_count: 1 }, pricing_scheme: { fixed_price: money(1299) } },
  ] };
  const saved = { ...config.paypal };
  t.after(() => Object.assign(config.paypal, saved));
  config.paypal.sandboxDailyPlans = false;
  assert.equal(subs.paypalPlanMatches(daily, spec, true), false, "off by default");
  config.paypal.sandboxDailyPlans = true;
  assert.equal(subs.paypalPlanMatches(daily, spec, true), true, "sandbox and the flag: a daily plan at the site's price");
  assert.equal(subs.paypalPlanMatches({ ...daily, billing_cycles: [daily.billing_cycles[0], { ...daily.billing_cycles[1], pricing_scheme: { fixed_price: money(100) } }] }, spec, true), false, "still at the site's price");
  config.paypal.environment = "live";
  assert.equal(subs.sandboxDailyPlans(), false);
  assert.equal(subs.paypalPlanMatches(daily, spec, true), false, "never with live PayPal");
});
