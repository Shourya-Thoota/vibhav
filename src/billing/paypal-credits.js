import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { parsePurchaseAmount } from "../../frontend/src/flex-credits.js";
import { db } from "../db/client.js";
import { creditLedger, paypalCreditOrders } from "../db/schema.js";
import { billingOrigin, getPayPalClient, PayPalCheckoutError, requirePayPalCheckout } from "./paypal.js";
import { withBillingLock } from "./paypal-subscriptions.js";

const providerIdPattern = /^[A-Z0-9]{3,36}$/;
const attemptIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const captureEvents = new Set(["PAYMENT.CAPTURE.COMPLETED", "PAYMENT.CAPTURE.PENDING", "PAYMENT.CAPTURE.DENIED",
  "PAYMENT.CAPTURE.REFUNDED", "PAYMENT.CAPTURE.REVERSED"]);

function captureRequestId(id) {
  return createHash("sha256").update(`capture:${id}`).digest("hex").slice(0, 32);
}

export function paypalAmountMatches(amount, cents) {
  return amount?.currency_code === "USD" && /^\d+(?:\.\d{1,2})?$/.test(amount.value)
    && Number(amount.value).toFixed(2) === (cents / 100).toFixed(2);
}

export async function createPayPalCreditOrder({ userId, amount, origin, attemptId = randomUUID() }, executor = db) {
  const client = requirePayPalCheckout();
  const parsed = parsePurchaseAmount(amount);
  if (!parsed.ok) throw new PayPalCheckoutError(parsed.error, 400);
  if (!attemptIdPattern.test(attemptId)) throw new PayPalCheckoutError("Invalid PayPal checkout attempt.", 400);
  const { cents, credits, dollars } = parsed;
  await executor.insert(paypalCreditOrders).values({ id: attemptId, userId, amountCents: cents, credits, status: "CREATING" }).onConflictDoNothing();
  const [attempt] = await executor.select().from(paypalCreditOrders).where(eq(paypalCreditOrders.id, attemptId)).limit(1);
  if (attempt.userId !== userId || attempt.amountCents !== cents || !["CREATING", "CREATED", "PAYER_ACTION_REQUIRED"].includes(attempt.status)) {
    throw new PayPalCheckoutError("Start a new PayPal checkout for this purchase.");
  }
  const base = billingOrigin(origin);
  const order = attempt.orderId
    ? await client.request(`/v2/checkout/orders/${attempt.orderId}`)
    : await client.request("/v2/checkout/orders", {
      method: "POST",
      requestId: attempt.id,
      body: {
        intent: "CAPTURE",
        purchase_units: [{
          custom_id: attempt.id,
          description: "VibhavOS Flex Credits",
          amount: { currency_code: "USD", value: (cents / 100).toFixed(2) },
        }],
        payment_source: { paypal: { experience_context: {
          brand_name: "VibhavOS", shipping_preference: "NO_SHIPPING", user_action: "PAY_NOW",
          return_url: `${base}/account?credits=paypal&paypalAttempt=${attempt.id}`,
          cancel_url: `${base}/account?credits=cancelled`,
        } } },
      },
    });
  if (!providerIdPattern.test(order?.id ?? "")) throw new Error("PayPal returned an invalid order.");
  const relation = order.links?.some((link) => link.rel === "payer-action") ? "payer-action" : "approve";
  const url = client.approvalUrl(order, relation);
  await executor.update(paypalCreditOrders).set({ orderId: order.id, status: order.status, updatedAt: new Date() })
    .where(and(eq(paypalCreditOrders.id, attempt.id), eq(paypalCreditOrders.status, "CREATING")));
  return { url, credits, dollars };
}

async function settleCreditOrder(attempt, client, { capture = false, authoritativeCapture, reversed = false, executor = db } = {}) {
  return withBillingLock(executor, attempt.userId, async (tx) => {
    const [current] = await tx.select().from(paypalCreditOrders).where(eq(paypalCreditOrders.id, attempt.id)).limit(1);
    if (!current?.orderId) return null;
    if (["REFUNDED", "REVERSED"].includes(current.status)) return { status: current.status };
    // PayPal declined this order's payment method: the buyer was told to start a new checkout, so this order is never captured
    // automatically again (a later webhook or a repeated confirmation must not charge them). A capture PayPal reports as completed
    // (authoritativeCapture) is still honoured.
    if (current.status === "DECLINED" && !authoritativeCapture) return { status: "DECLINED" };
    const path = `/v2/checkout/orders/${current.orderId}`;
    let order = await client.request(path);
    const [unit] = order.purchase_units ?? [];
    if (order.id !== current.orderId || order.intent !== "CAPTURE" || order.purchase_units?.length !== 1
      || unit.custom_id !== current.id || !paypalAmountMatches(unit.amount, current.amountCents)) {
      throw new Error("PayPal order did not match the local checkout.");
    }
    if (order.status === "APPROVED" && capture && !authoritativeCapture) {
      try {
        order = await client.request(`${path}/capture`, { method: "POST", requestId: captureRequestId(current.id), body: {}, representation: true });
      } catch (error) {
        if (error?.issue !== "INSTRUMENT_DECLINED") throw error;
        await tx.update(paypalCreditOrders).set({ status: "DECLINED", updatedAt: new Date() }).where(eq(paypalCreditOrders.id, current.id));
        return { status: "DECLINED" };
      }
    }
    const captures = order.purchase_units?.[0]?.payments?.captures ?? [];
    const verified = authoritativeCapture ?? captures[0];
    if (!verified) return { status: order.status };
    if (captures.length !== 1 || captures[0].id !== verified.id || (current.captureId && current.captureId !== verified.id)
      || !providerIdPattern.test(verified.id) || !paypalAmountMatches(verified.amount, current.amountCents)) {
      throw new Error("PayPal capture did not match the local checkout.");
    }
    const status = reversed ? "REVERSED" : verified.status;
    const purchaseReference = `paypal_capture:${verified.id}`;
    if (["COMPLETED", "PARTIALLY_REFUNDED"].includes(status)) {
      await tx.insert(creditLedger).values({
        userId: current.userId, credits: current.credits, kind: "paypal_purchase", externalReference: purchaseReference,
      }).onConflictDoNothing();
    } else if (["REFUNDED", "REVERSED"].includes(status)) {
      const [purchase] = await tx.select({ id: creditLedger.id }).from(creditLedger).where(eq(creditLedger.externalReference, purchaseReference)).limit(1);
      if (purchase) await tx.insert(creditLedger).values({
        userId: current.userId, credits: -current.credits, kind: "paypal_purchase_reversal", externalReference: `paypal_reversal:${verified.id}`,
      }).onConflictDoNothing();
    }
    await tx.update(paypalCreditOrders).set({ captureId: verified.id, status, updatedAt: new Date() })
      .where(eq(paypalCreditOrders.id, current.id));
    return { status };
  });
}

export async function confirmPayPalCreditOrder(userId, attemptId, executor = db) {
  const client = getPayPalClient();
  if (!client) throw new PayPalCheckoutError("PayPal billing is temporarily unavailable.", 503);
  if (!attemptIdPattern.test(attemptId ?? "")) throw new PayPalCheckoutError("Invalid PayPal checkout attempt.", 400);
  const [attempt] = await executor.select().from(paypalCreditOrders)
    .where(and(eq(paypalCreditOrders.id, attemptId), eq(paypalCreditOrders.userId, userId))).limit(1);
  if (!attempt) throw new PayPalCheckoutError("PayPal checkout was not found.", 404);
  const result = await settleCreditOrder(attempt, client, { capture: true, executor }) ?? { status: "PENDING" };
  if (result.status === "DECLINED") {
    throw new PayPalCheckoutError("PayPal declined that payment method. Start a new checkout and select another payment method.", 422);
  }
  return result;
}

function capturedPaymentId(event) {
  const resource = event.resource ?? {};
  const relatedCaptureId = resource.supplementary_data?.related_ids?.capture_id;
  if (relatedCaptureId) return relatedCaptureId;
  if (event.event_type !== "PAYMENT.CAPTURE.REFUNDED") return resource.id;
  for (const link of resource.links ?? []) {
    const match = link.rel === "up" && /^https:\/\/[^/]+\/v2\/payments\/captures\/([A-Z0-9]+)$/.exec(link.href);
    if (match) return match[1];
  }
  return null;
}

export async function applyPayPalCreditEvent(event, client, executor = db) {
  if (event.event_type === "CHECKOUT.ORDER.APPROVED") {
    const orderId = event.resource?.id;
    if (!providerIdPattern.test(orderId ?? "")) return;
    const [attempt] = await executor.select().from(paypalCreditOrders).where(eq(paypalCreditOrders.orderId, orderId)).limit(1);
    if (attempt) await settleCreditOrder(attempt, client, { capture: true, executor });
    return;
  }
  if (!captureEvents.has(event.event_type)) return;
  const captureId = capturedPaymentId(event);
  if (!providerIdPattern.test(captureId ?? "")) return;
  const directOrderId = event.resource?.supplementary_data?.related_ids?.order_id;
  const [known] = await executor.select().from(paypalCreditOrders)
    .where(providerIdPattern.test(directOrderId ?? "") ? eq(paypalCreditOrders.orderId, directOrderId) : eq(paypalCreditOrders.captureId, captureId)).limit(1);
  if (!known) return;
  const authoritativeCapture = await client.request(`/v2/payments/captures/${captureId}`);
  await settleCreditOrder(known, client, {
    authoritativeCapture, reversed: event.event_type === "PAYMENT.CAPTURE.REVERSED", executor,
  });
}

export async function paypalCreditPurchaseHistory(userId, executor = db) {
  const orders = await executor.select().from(paypalCreditOrders)
    .where(eq(paypalCreditOrders.userId, userId)).orderBy(desc(paypalCreditOrders.createdAt));
  return orders.filter((order) => ["COMPLETED", "PARTIALLY_REFUNDED", "REFUNDED", "REVERSED"].includes(order.status))
    .map((order) => ({
      id: order.id, purchasedAt: order.createdAt, creditsGranted: order.credits, amountCents: order.amountCents,
      currency: "usd", status: { COMPLETED: "paid", PARTIALLY_REFUNDED: "partially refunded", REFUNDED: "refunded", REVERSED: "reversed" }[order.status],
      receiptUrl: null, provider: "paypal",
    }));
}
