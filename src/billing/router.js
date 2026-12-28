import express, { Router } from "express";
import { requireSession } from "../middleware/require-session.js";
import { applySubscriptionEvent, cancelSubscriptionForUser, changeSubscriptionPlan, createCheckoutSession, DOWNGRADE_PAUSED, createCreditCheckoutSession, createCustomerPortalSession, getCreditPurchaseHistory, getSubscriptionDetailsForUser, getSubscriptionForUser, isMaxCheckoutConfigured, tierForPriceLookupKey, verifyWebhookSignature, assertCreditPurchaseAllowed } from "./service.js";
import { getCurrentUsage } from "../usage/service.js";
import { COMPLIMENTARY_SUBSCRIPTION, compStatusForAccount } from "./comp-accounts.js";
import { planSourceFor } from "./plan-source.js";
import { db } from "../db/client.js";
import { logFailure } from "../security/error-log.js";
import { getPayPalClient, logPayPalFailure, PayPalCheckoutError, paypalCheckoutEnabled } from "./paypal.js";
import { PayPalApiError } from "./paypal-client.js";
import { applyPayPalSubscriptionEvent, assertNoPayPalSubscriptionCheckout, cancelPayPalSubscription, confirmPayPalSubscription, createPayPalSubscription, paypalPlanKeys, withBillingLock } from "./paypal-subscriptions.js";
import { applyPayPalCreditEvent, confirmPayPalCreditOrder, createPayPalCreditOrder, paypalCreditPurchaseHistory } from "./paypal-credits.js";

export const billingRouter = Router();

billingRouter.get("/checkout-methods", requireSession, (_req, res) => {
  res.set("Cache-Control", "no-store");
  return res.json({ paypalPlanKeys: paypalPlanKeys(), paypalCredits: paypalCheckoutEnabled() });
});

function paypalError(error, res, next) {
  if (error instanceof PayPalCheckoutError) return res.status(error.status).json({ error: error.message });
  if (error instanceof PayPalApiError) {
    logPayPalFailure("paypal_checkout_failed", error);
    if (error.issue === "INSTRUMENT_DECLINED") return res.status(422).json({ error: "PayPal declined that payment method. Start a new checkout and select another payment method." });
    return res.status(502).json({ error: "PayPal could not complete the request. Try again in a moment." });
  }
  return next(error);
}

billingRouter.get("/subscription", requireSession, async (req, res, next) => {
  try {
    const userId = req.authSession.user.id;
    const record = await getSubscriptionDetailsForUser(userId);
    // A complimentary account (COMP_PLAN_ACCOUNTS) is shown Max, complimentary, with nothing to cancel or manage, unless it has a
    // real, current web subscription (which billing then shows). A store row is shown only while it verifies; a leftover row, of any
    // source, is never shown as a current plan (src/billing/plan-source.js).
    // Unlimited (COMP_PLAN_ACCOUNTS) and limited (COMP_LIMITED_ACCOUNTS) complimentary accounts are both shown as complimentary Max.
    const comp = Boolean(await compStatusForAccount(userId, db));
    const source = planSourceFor(record, { complimentary: comp });
    const subscription = source === "complimentary" ? COMPLIMENTARY_SUBSCRIPTION : source === "none" ? null : record;
    // The plan itself comes from the one resolver the sidebar and every gate read, so the two surfaces can never disagree.
    const usage = await getCurrentUsage(userId);
    const planTier = usage?.tier === "paid" ? "pro" : usage?.tier ?? "free";
    return res.json({
      subscription: subscription ? { tier: subscription.tier, status: subscription.status, billingSource: subscription.billingSource ?? "stripe", currentPeriodEndsAt: subscription.currentPeriodEndsAt, cancelAtPeriodEnd: subscription.cancelAtPeriodEnd } : null,
      plan: { tier: planTier, source },
      maxAvailable: isMaxCheckoutConfigured(),
      complimentary: source === "complimentary",
    });
  } catch (error) { return next(error); }
});

// Downgrades stay paused until they can be applied at the period end.
export const PLAN_CHANGE_PAUSED = Object.freeze({
  code: "plan-change-paused",
  error: "Plan changes are paused right now. Please contact support to change your plan.",
});

// The request only chooses a price. The tier is granted by the signed webhook
// once the provider has the change, after payment for an upgrade; this route
// never writes one, and answers { pending: true } when the change is asked for.
billingRouter.post("/change-plan", requireSession, async (req, res, next) => {
  try {
    const result = await changeSubscriptionPlan({ userId: req.authSession.user.id, priceLookupKey: req.body?.priceLookupKey ?? "" });
    return res.json(result);
  } catch (error) {
    if (error.code === DOWNGRADE_PAUSED) return res.status(409).json(PLAN_CHANGE_PAUSED);
    if (["already-on-plan", "plan-ending", "change-scheduled", "plan-change-unavailable"].includes(error.code)) return res.status(409).json({ code: error.code, error: error.message });
    if (["Invalid price selection.", "The selected plan is unavailable."].includes(error.message)) return res.status(400).json({ error: error.message });
    if (error.message.startsWith("No active") || error.message.includes("no billable") || error.message.includes("can't be changed here")) return res.status(409).json({ error: error.message });
    return next(error);
  }
});

// The buyer is back from PayPal's approval page: start the plan now if PayPal has activated it (see confirmPayPalSubscription).
billingRouter.post("/paypal/subscription/confirm", requireSession, async (req, res, next) => {
  try {
    return res.json(await confirmPayPalSubscription(req.authSession.user.id, req.body?.subscriptionId));
  } catch (error) { return paypalError(error, res, next); }
});

billingRouter.post("/cancel", requireSession, async (req, res, next) => {
  try {
    const userId = req.authSession.user.id;
    const record = await getSubscriptionForUser(userId);
    const subscription = record?.billingSource === "paypal" ? await cancelPayPalSubscription(userId) : await cancelSubscriptionForUser(userId);
    return res.json({ subscription });
  } catch (error) {
    if (error.message.startsWith("No active") || error.message.includes("can't be changed here")) return res.status(409).json({ error: error.message });
    return paypalError(error, res, next);
  }
});

billingRouter.post("/portal", requireSession, async (req, res, next) => {
  try {
    const url = await createCustomerPortalSession({
      userId: req.authSession.user.id,
      origin: req.headers.origin,
    });
    return res.json({ url });
  } catch (error) {
    // The service's message names the payment processor; the reader gets
    // the same fact without it.
    if (error.message.startsWith("There is no Stripe")) return res.status(409).json({ error: "There is no billing profile for this account yet." });
    return next(error);
  }
});

billingRouter.post("/checkout", requireSession, async (req, res, next) => {
  try {
    const userId = req.authSession.user.id;
    const provider = req.body?.provider ?? "stripe";
    if (!["stripe", "paypal"].includes(provider)) return res.status(400).json({ error: "Choose Stripe or PayPal to check out." });
    if (provider === "paypal" && req.body?.returnToApp === true) return res.status(400).json({ error: "PayPal checkout is available on VibhavOS web." });
    const [usage, currentSubscription] = await Promise.all([
      getCurrentUsage(userId),
      getSubscriptionForUser(userId),
    ]);
    const requestedTier = tierForPriceLookupKey(req.body?.priceLookupKey ?? "");
    const tierDisplayName = (t) => t === "max" ? "Max" : t === "pro" ? "Pro" : "Plus";
    if (usage.tier === "max" || usage.tier === requestedTier) {
      return res.status(409).json({ error: `Your account already has an active ${tierDisplayName(usage.tier)} subscription.`, code: "already-subscribed" });
    }
    if (currentSubscription && ["active", "trialing"].includes(currentSubscription.status)
      && currentSubscription.tier !== "free"
      && (!currentSubscription.currentPeriodEndsAt || currentSubscription.currentPeriodEndsAt > new Date())) {
      return res.status(409).json({ error: `Your ${tierDisplayName(currentSubscription.tier)} plan is active until ${currentSubscription.currentPeriodEndsAt ? new Date(currentSubscription.currentPeriodEndsAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }) : "its period ends"}. You can choose a plan here after that.`, code: "already-subscribed" });
    }
    const checkout = {
      userId,
      email: req.authSession.user.email,
      priceLookupKey: req.body?.priceLookupKey,
      origin: req.headers.origin,
      returnToApp: req.body?.returnToApp === true,
    };
    let url;
    if (provider === "paypal") {
      url = await createPayPalSubscription(checkout);
    } else if (getPayPalClient()) {
      url = await withBillingLock(db, userId, async (tx) => {
        await assertNoPayPalSubscriptionCheckout(userId, tx);
        const latest = await getSubscriptionForUser(userId, tx);
        if (latest?.billingSource === "paypal" && planSourceFor(latest) === "paypal") {
          throw new PayPalCheckoutError("A PayPal subscription is already open for this account.");
        }
        return createCheckoutSession(checkout, { executor: tx });
      });
    } else {
      url = await createCheckoutSession(checkout);
    }
    return res.json({ url });
  } catch (error) {
    if (["Invalid price selection.", "The selected plan is unavailable."].includes(error.message)) return res.status(400).json({ error: error.message });
    return paypalError(error, res, next);
  }
});

billingRouter.post("/credits/checkout", requireSession, async (req, res, next) => {
  try {
    // Not a way to buy a balance the account cannot spend: Free has no documents and Pro and Max have unlimited ones, so there is nothing
    // to pay for. A balance already held is untouched, and the plan it can be used on is Plus.
    assertCreditPurchaseAllowed((await getCurrentUsage(req.authSession.user.id)).tier);
    const provider = req.body?.provider ?? "stripe";
    if (!["stripe", "paypal"].includes(provider)) return res.status(400).json({ error: "Choose Stripe or PayPal to check out." });
    if (provider === "paypal" && req.body?.returnToApp === true) return res.status(400).json({ error: "PayPal checkout is available on VibhavOS web." });
    const checkout = {
      userId: req.authSession.user.id,
      email: req.authSession.user.email,
      amount: req.body?.amount,
      origin: req.headers.origin,
      returnToApp: req.body?.returnToApp === true,
    };
    const result = provider === "paypal"
      ? await createPayPalCreditOrder({ ...checkout, attemptId: req.body?.attemptId })
      : await createCreditCheckoutSession(checkout);
    return res.json(result);
  } catch (error) {
    if (error.message.startsWith("Enter an amount")) return res.status(400).json({ error: error.message });
    if (error.code === "credits_not_usable_on_plan") return res.status(403).json({ error: error.message, code: error.code });
    return paypalError(error, res, next);
  }
});

billingRouter.post("/credits/paypal/confirm", requireSession, async (req, res, next) => {
  try {
    return res.json(await confirmPayPalCreditOrder(req.authSession.user.id, req.body?.attemptId));
  } catch (error) { return paypalError(error, res, next); }
});

billingRouter.get("/credit-purchases", requireSession, async (req, res, next) => {
  try {
    const userId = req.authSession.user.id;
    const [stripe, paypal] = await Promise.all([
      getCreditPurchaseHistory(userId), getPayPalClient() ? paypalCreditPurchaseHistory(userId) : [],
    ]);
    const purchases = [...stripe, ...paypal].sort((a, b) => new Date(b.purchasedAt) - new Date(a.purchasedAt));
    return res.json({ purchases });
  } catch (error) {
    return next(error);
  }
});

// This must be mounted before express.json() so the signed raw payload is preserved.
export const stripeWebhookHandler = [
  express.raw({ type: "application/json" }),
  async (req, res) => {
    let stage = "verify";
    try {
      const event = verifyWebhookSignature(req.body, req.headers["stripe-signature"]);
      stage = "apply";
      await applySubscriptionEvent(event);
      return res.status(200).json({ received: true });
    } catch (error) {
      logFailure("billing_webhook_failed", error, { stage }, "warn");
      return res.status(400).json({ error: "Webhook could not be verified." });
    }
  },
];

// PayPal's webhook. The raw body (at most 256 KB, JSON only) is sent back to PayPal's verify-webhook-signature API unchanged, and only an
// event PayPal confirms is acted on; a missing header or a rejected signature is 400, PayPal being unreachable is 503 so it retries.
// Every handler re-reads the subscription, order or capture from PayPal itself, so a replayed or out-of-order event re-applies the
// current state and never grants twice.
export function createPayPalWebhookHandler({ executor = db } = {}) {
  return [
    express.raw({ type: "application/json", limit: "256kb" }),
    async (req, res) => {
      const client = getPayPalClient();
      if (!client) return res.sendStatus(503);
      try {
        const event = await client.verifyWebhook(req.body, req.headers);
        if (!event) return res.sendStatus(400);
        await applyPayPalSubscriptionEvent(event, client, executor);
        await applyPayPalCreditEvent(event, client, executor);
        return res.sendStatus(200);
      } catch (error) {
        logPayPalFailure("paypal_webhook_failed", error);
        return res.sendStatus(503);
      }
    },
  ];
}

export const paypalWebhookHandler = createPayPalWebhookHandler();
