import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { PRODUCT_KNOWLEDGE } from "../../frontend/src/product-knowledge.js";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { paypalSubscriptions, subscriptions } from "../db/schema.js";
import * as billing from "./service.js";
import { billingOrigin, getPayPalClient, paypalCheckoutEnabled, PayPalCheckoutError, requirePayPalCheckout } from "./paypal.js";

const subscriptionIdPattern = /^I-[A-Z0-9]{3,40}$/;
const planIdPattern = /^P-[A-Z0-9]{3,40}$/;
const attemptIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const paymentEvents = new Set(["PAYMENT.SALE.COMPLETED", "PAYMENT.SALE.REFUNDED", "PAYMENT.SALE.REVERSED"]);
const planEvents = new Set([
  "BILLING.SUBSCRIPTION.ACTIVATED", "BILLING.SUBSCRIPTION.UPDATED", "BILLING.SUBSCRIPTION.CANCELLED",
  "BILLING.SUBSCRIPTION.EXPIRED", "BILLING.SUBSCRIPTION.SUSPENDED", "BILLING.SUBSCRIPTION.PAYMENT.FAILED",
]);
const checkoutLifetimeMs = 30 * 60 * 1000;
const pendingStates = ["CREATING", "APPROVAL_PENDING", "APPROVED"];
const openStates = [...pendingStates, "ACTIVE", "SUSPENDED"];
export const paypalPlanSpecs = new Map(PRODUCT_KNOWLEDGE.plans.filter(({ id }) => id !== "free").flatMap((plan) =>
  ["monthly", "yearly"].map((interval) => [
    `vibhavgpt_${plan.id}_${interval}`,
    { tier: plan.id, price: Number(plan[interval].slice(1)), period: interval === "monthly" ? "MONTH" : "YEAR" },
  ]),
));

function readPlanConfig(raw) {
  try {
    const parsed = JSON.parse(raw ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

const planConfig = readPlanConfig(config.paypal.subscriptionPlans);

export function paypalPlanKeys() {
  if (!paypalCheckoutEnabled()) return [];
  return [...paypalPlanSpecs.keys()].filter((key) => {
    const pair = planConfig[key];
    return planIdPattern.test(pair?.paid ?? "") && planIdPattern.test(pair?.trial ?? "") && pair.paid !== pair.trial;
  });
}

function dollars(money) {
  return money?.currency_code === "USD" && /^\d+(?:\.\d{1,2})?$/.test(money.value) ? Number(money.value) : NaN;
}

// Sandbox acceptance only (scripts/paypal-sandbox): PayPal's sandbox bills in real time, so a renewal, and a renewal that fails, can only
// be seen within a day on a plan that renews daily. With PAYPAL_SANDBOX_DAILY_PLANS=true AND PAYPAL_ENVIRONMENT=sandbox, plans must renew
// every DAY (at the site's price) and the trial is one day instead of seven. With the live environment the flag is ignored.
export function sandboxDailyPlans() {
  return config.paypal.environment === "sandbox" && config.paypal.sandboxDailyPlans === true;
}

export function paypalPlanMatches(plan, spec, trial) {
  const daily = sandboxDailyPlans();
  if (plan?.status !== "ACTIVE" || plan.quantity_supported || plan.taxes?.percentage && Number(plan.taxes.percentage) !== 0) return false;
  const fee = plan.payment_preferences?.setup_fee;
  if (fee && dollars(fee) !== 0) return false;
  const cycles = plan.billing_cycles;
  if (!Array.isArray(cycles) || cycles.length !== (trial ? 2 : 1)) return false;
  const regular = cycles.at(-1);
  if (regular?.tenure_type !== "REGULAR" || regular.total_cycles !== 0
    || regular.frequency?.interval_count !== 1 || regular.frequency.interval_unit !== (daily ? "DAY" : spec.period)
    || dollars(regular.pricing_scheme?.fixed_price) !== spec.price) return false;
  if (!trial) return true;
  const intro = cycles[0];
  return intro?.tenure_type === "TRIAL" && intro.total_cycles === 1
    && intro.frequency?.interval_unit === "DAY" && intro.frequency.interval_count === (daily ? 1 : 7)
    && (!intro.pricing_scheme?.fixed_price || dollars(intro.pricing_scheme.fixed_price) === 0);
}

export async function withBillingLock(executor, userId, work) {
  return executor.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 0))`);
    return work(tx);
  });
}

async function newestOpenAttempt(userId, executor) {
  const [attempt] = await executor.select().from(paypalSubscriptions)
    .where(and(eq(paypalSubscriptions.userId, userId), inArray(paypalSubscriptions.status, openStates)))
    .orderBy(desc(paypalSubscriptions.createdAt)).limit(1);
  return attempt;
}

function blocksCheckout(attempt, now = Date.now()) {
  if (!attempt) return false;
  return !pendingStates.includes(attempt.status) || now - attempt.createdAt.getTime() < checkoutLifetimeMs;
}

export async function assertNoPayPalSubscriptionCheckout(userId, executor) {
  if (blocksCheckout(await newestOpenAttempt(userId, executor))) {
    throw new PayPalCheckoutError("A PayPal subscription or checkout is already open for this account.");
  }
}

export async function createPayPalSubscription({ userId, priceLookupKey, origin }, executor = db, { eligibility = billing.paypalCheckoutEligibility } = {}) {
  const client = requirePayPalCheckout();
  if (!paypalPlanKeys().includes(priceLookupKey)) throw new PayPalCheckoutError("PayPal is unavailable for the selected plan.", 400);
  const attempt = await withBillingLock(executor, userId, async (tx) => {
    const current = await billing.getSubscriptionForUser(userId, tx);
    if (current?.tier !== "free" && ["active", "trialing", "past_due", "unpaid"].includes(current?.status)
      && (!current.currentPeriodEndsAt || current.currentPeriodEndsAt > new Date() || !current.cancelAtPeriodEnd)) {
      throw new PayPalCheckoutError("A subscription is already open for this account.");
    }
    const existing = await newestOpenAttempt(userId, tx);
    if (blocksCheckout(existing)) {
      if (pendingStates.includes(existing.status) && existing.priceLookupKey === priceLookupKey) return existing;
      throw new PayPalCheckoutError("A PayPal subscription or checkout is already open for this account.");
    }
    // The one-trial rule spans both providers, so without Stripe the account's Stripe history cannot be checked: refuse plainly (503)
    // rather than guess at a trial or fail as an unexplained 500.
    const eligible = await eligibility(userId, { executor: tx }).catch((error) => {
      if (error?.code === "billing_not_configured") throw new PayPalCheckoutError("PayPal checkout is currently unavailable.", 503);
      throw error;
    });
    if (eligible.stripeCheckoutOpen) throw new PayPalCheckoutError("Finish your open Stripe checkout before starting a PayPal subscription.");
    const [{ value: hasTrial }] = await tx.select({ value: sql`count(*) > 0` }).from(paypalSubscriptions)
      .where(and(eq(paypalSubscriptions.userId, userId), inArray(paypalSubscriptions.status, ["ACTIVE", "SUSPENDED", "CANCELLED", "EXPIRED"])));
    const trial = eligible.trial && !hasTrial;
    const planId = planConfig[priceLookupKey][trial ? "trial" : "paid"];
    const plan = await client.request(`/v1/billing/plans/${planId}`);
    if (!paypalPlanMatches(plan, paypalPlanSpecs.get(priceLookupKey), trial)) {
      throw new PayPalCheckoutError("PayPal is unavailable for the selected plan.", 503);
    }
    const [created] = await tx.insert(paypalSubscriptions).values({
      id: randomUUID(), userId, priceLookupKey, planId, trial, amountCents: Math.round(paypalPlanSpecs.get(priceLookupKey).price * 100), status: "CREATING",
    }).returning();
    return created;
  });
  if (attempt.approvalUrl) return attempt.approvalUrl;
  const base = billingOrigin(origin);
  const subscription = await client.request("/v1/billing/subscriptions", {
    method: "POST",
    requestId: attempt.id,
    body: {
      plan_id: attempt.planId,
      custom_id: attempt.id,
      application_context: {
        brand_name: "VibhavOS",
        shipping_preference: "NO_SHIPPING",
        user_action: "SUBSCRIBE_NOW",
        return_url: `${base}/account?upgraded=true`,
        cancel_url: `${base}/account`,
      },
    },
  });
  if (!subscriptionIdPattern.test(subscription?.id ?? "")) throw new Error("PayPal returned an invalid subscription.");
  const approvalUrl = client.approvalUrl(subscription);
  await executor.update(paypalSubscriptions).set({ providerId: subscription.id, approvalUrl, status: "APPROVAL_PENDING", updatedAt: new Date() })
    .where(and(eq(paypalSubscriptions.id, attempt.id), eq(paypalSubscriptions.status, "CREATING")));
  return approvalUrl;
}

const toDate = (value) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value) : null;

export function paypalEntitlement({ attempt, remote, current, paid, paymentInvalidated, now = new Date() }) {
  const previous = current?.subscriptionId === remote.id && current.billingSource === "paypal" ? current : null;
  const end = toDate(remote.billing_info?.next_billing_time);
  const start = toDate(paid?.time);
  const trialStart = toDate(remote.start_time);
  const trialEnds = trialStart && new Date(trialStart.getTime() + 7 * 86_400_000);
  const isTrial = attempt.trial && !remote.billing_info?.last_payment && trialStart && trialStart <= now && end && end <= trialEnds;
  const newPaidPeriod = start && (!previous?.currentPeriodStartedAt || start > previous.currentPeriodStartedAt
    || previous.status === "trialing");
  const renewal = remote.status === "ACTIVE" && end && end > now && (newPaidPeriod || isTrial);
  const retained = previous?.currentPeriodEndsAt > now && !paymentInvalidated
    && ["ACTIVE", "CANCELLED", "SUSPENDED"].includes(remote.status);
  const access = !paymentInvalidated && (renewal || retained);
  return {
    userId: attempt.userId,
    billingSource: "paypal",
    subscriptionId: remote.id,
    customerId: null,
    providerProductId: attempt.planId,
    providerBasePlanId: null,
    providerPurchaseTokenHash: null,
    tier: paypalPlanSpecs.get(attempt.priceLookupKey).tier,
    status: access ? (renewal ? (isTrial ? "trialing" : "active") : previous.status)
      : (["ACTIVE", "SUSPENDED"].includes(remote.status) ? "past_due" : remote.status.toLowerCase()),
    cancelAtPeriodEnd: remote.status === "CANCELLED",
    currentPeriodStartedAt: access && renewal ? (start ?? trialStart) : previous?.currentPeriodStartedAt ?? null,
    currentPeriodEndsAt: access ? (renewal ? end : previous.currentPeriodEndsAt) : null,
  };
}

async function latestPayment(client, remote, attempt, event) {
  const last = remote.billing_info?.last_payment;
  const time = toDate(last?.time);
  if (!time && remote.status === "ACTIVE" && event.event_type === "PAYMENT.SALE.COMPLETED") {
    throw new Error("PayPal payment is still being reconciled.");
  }
  // The price agreed at checkout, not today's list price: a later price change (Max annual moved from $499.90 to $499.99 on 2026-12-06)
  // must never turn an existing subscriber's genuine renewal into an unpaid one.
  const agreed = Number.isSafeInteger(attempt.amountCents) ? attempt.amountCents : Math.round(paypalPlanSpecs.get(attempt.priceLookupKey).price * 100);
  if (!time || Math.round(dollars(last.amount) * 100) !== agreed || remote.billing_info.failed_payments_count > 0) return null;
  const query = new URLSearchParams({
    start_time: new Date(time.getTime() - 60 * 60 * 1000).toISOString(),
    end_time: new Date(Math.min(Date.now(), time.getTime() + 60 * 60 * 1000)).toISOString(),
  });
  const response = await client.request(`/v1/billing/subscriptions/${remote.id}/transactions?${query}`);
  const transaction = response?.transactions?.find((item) => toDate(item.time)?.getTime() === time.getTime()
    && dollars(item.amount_with_breakdown?.gross_amount) === dollars(last.amount));
  if (!transaction && event.event_type === "PAYMENT.SALE.COMPLETED") throw new Error("PayPal payment is still being reconciled.");
  return transaction ?? null;
}

export async function applyPayPalSubscriptionEvent(event, client, executor = db) {
  if (!planEvents.has(event.event_type) && !paymentEvents.has(event.event_type)) return;
  const resource = event.resource ?? {};
  const refund = event.event_type === "PAYMENT.SALE.REFUNDED" || event.event_type === "PAYMENT.SALE.REVERSED";
  const saleId = refund ? (resource.sale_id ?? resource.id) : resource.id;
  let providerId = paymentEvents.has(event.event_type) ? resource.billing_agreement_id : resource.id;
  if (refund && !subscriptionIdPattern.test(providerId ?? "") && typeof saleId === "string") {
    const [entry] = await executor.select().from(paypalSubscriptions).where(eq(paypalSubscriptions.paymentId, saleId)).limit(1);
    providerId = entry?.providerId;
  }
  if (!subscriptionIdPattern.test(providerId ?? "")) return;
  const path = `/v1/billing/subscriptions/${providerId}`;
  const remote = await client.request(path);
  if (remote?.id !== providerId || !attemptIdPattern.test(remote.custom_id ?? "")) return;
  const [attempt] = await executor.select().from(paypalSubscriptions).where(eq(paypalSubscriptions.id, remote.custom_id)).limit(1);
  if (!attempt) return;
  await withBillingLock(executor, attempt.userId, async (tx) => {
    const [locked] = await tx.select().from(paypalSubscriptions).where(eq(paypalSubscriptions.id, attempt.id)).limit(1);
    if (!locked || (locked.providerId && locked.providerId !== providerId)) return;
    const fresh = await client.request(path);
    if (fresh.id !== providerId || fresh.custom_id !== locked.id || fresh.plan_id !== locked.planId || fresh.plan_overridden) {
      throw new Error("PayPal subscription did not match the local checkout.");
    }
    if (locked.status === "ABANDONED") {
      if (["ACTIVE", "SUSPENDED"].includes(fresh.status)) {
        await client.request(`${path}/cancel`, { method: "POST", body: { reason: "The subscriber closed their VibhavOS account." } });
      }
      if (!pendingStates.includes(fresh.status)) await tx.delete(paypalSubscriptions).where(eq(paypalSubscriptions.id, locked.id));
      return;
    }
    const current = await billing.getSubscriptionForUser(locked.userId, tx);
    const isCurrent = current?.subscriptionId === providerId && current.billingSource === "paypal";
    const newer = await newestOpenAttempt(locked.userId, tx);
    const competing = current && !isCurrent && current.tier !== "free" && ["active", "trialing"].includes(current.status)
      && (!current.currentPeriodEndsAt || current.currentPeriodEndsAt > new Date());
    if ((!isCurrent && (competing || (newer && newer.createdAt > locked.createdAt))) && ["ACTIVE", "SUSPENDED"].includes(fresh.status)) {
      await client.request(`${path}/cancel`, { method: "POST", body: { reason: "Another subscription is in effect." } });
      await tx.update(paypalSubscriptions).set({ providerId, status: "CANCELLED", updatedAt: new Date() }).where(eq(paypalSubscriptions.id, locked.id));
      console.warn(JSON.stringify({ event: "paypal_conflicting_subscription_canceled" }));
      return;
    }
    if (pendingStates.includes(fresh.status)) return;
    const payment = await latestPayment(client, fresh, locked, event);
    const paymentId = payment?.id ?? locked.paymentId;
    const paymentInvalidated = (paymentId === locked.paymentId && locked.paymentInvalidated)
      || payment?.status === "REFUNDED" || (refund && saleId === paymentId && payment?.status !== "PARTIALLY_REFUNDED");
    const paid = ["COMPLETED", "PARTIALLY_REFUNDED"].includes(payment?.status) ? payment : null;
    await tx.update(paypalSubscriptions).set({
      providerId, status: fresh.status, paymentId, paymentInvalidated, updatedAt: new Date(),
    }).where(eq(paypalSubscriptions.id, locked.id));
    if (!isCurrent && (competing || !["ACTIVE", "SUSPENDED"].includes(fresh.status))) return;
    await billing.saveSubscription(paypalEntitlement({ attempt: locked, remote: fresh, current, paid, paymentInvalidated }), tx);
  });
}

// Called when the buyer returns from PayPal's approval page, so the plan starts as soon as PayPal has activated it instead of only when
// the webhook arrives (PayPal's webhooks can lag by many seconds; the page waits about 20). Only the subscription ID comes from the
// browser, and only one of the signed-in account's own checkouts is accepted. Everything else is read from PayPal by the same code as
// the webhook, so the price, plan, trial and one-subscription checks are identical, and a later webhook changes nothing.
export async function confirmPayPalSubscription(userId, subscriptionId, executor = db) {
  const client = getPayPalClient();
  if (!client) throw new PayPalCheckoutError("PayPal billing is temporarily unavailable.", 503);
  if (!subscriptionIdPattern.test(subscriptionId ?? "")) throw new PayPalCheckoutError("Invalid PayPal subscription.", 400);
  const [attempt] = await executor.select({ id: paypalSubscriptions.id }).from(paypalSubscriptions)
    .where(and(eq(paypalSubscriptions.providerId, subscriptionId), eq(paypalSubscriptions.userId, userId))).limit(1);
  if (!attempt) throw new PayPalCheckoutError("PayPal subscription was not found.", 404);
  await applyPayPalSubscriptionEvent({ event_type: "BILLING.SUBSCRIPTION.ACTIVATED", resource: { id: subscriptionId } }, client, executor);
  const plan = await billing.getSubscriptionForUser(userId, executor);
  return { tier: plan?.billingSource === "paypal" && plan.subscriptionId === subscriptionId && ["active", "trialing"].includes(plan.status) ? plan.tier : "free" };
}

export async function cancelPayPalSubscription(userId, executor = db) {
  const client = getPayPalClient();
  if (!client) throw new PayPalCheckoutError("PayPal billing is temporarily unavailable.", 503);
  return withBillingLock(executor, userId, async (tx) => {
    const record = await billing.getSubscriptionForUser(userId, tx);
    if (record?.billingSource !== "paypal" || !subscriptionIdPattern.test(record.subscriptionId)) {
      throw new PayPalCheckoutError("No active PayPal subscription was found.");
    }
    if (!record.cancelAtPeriodEnd) {
      const path = `/v1/billing/subscriptions/${record.subscriptionId}`;
      const remote = await client.request(path);
      if (["ACTIVE", "SUSPENDED"].includes(remote.status)) {
        await client.request(`${path}/cancel`, { method: "POST", body: { reason: "Canceled by the subscriber in VibhavOS." } });
      } else if (!["CANCELLED", "EXPIRED"].includes(remote.status)) {
        throw new PayPalCheckoutError("This PayPal subscription cannot be canceled right now.");
      }
      const status = record.currentPeriodEndsAt > new Date() && ["active", "trialing"].includes(record.status) ? record.status : "cancelled";
      await tx.update(subscriptions).set({ status, cancelAtPeriodEnd: true, updatedAt: new Date() }).where(eq(subscriptions.id, record.id));
      await tx.update(paypalSubscriptions).set({ status: "CANCELLED", updatedAt: new Date() })
        .where(eq(paypalSubscriptions.providerId, record.subscriptionId));
    }
    return { cancelAtPeriodEnd: true, currentPeriodEndsAt: record.currentPeriodEndsAt };
  });
}
