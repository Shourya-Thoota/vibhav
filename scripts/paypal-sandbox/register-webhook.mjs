// Registers (or updates) the sandbox app's webhook for the tunnel URL and prints PAYPAL_WEBHOOK_ID for sandbox.env. Sandbox only.
//   PAYPAL_WEBHOOK_URL=https://<tunnel>/api/webhooks/paypal node scripts/paypal-sandbox/register-webhook.mjs
import { assertIsolated, readSandboxEnv, sandboxRequest } from "./guard.mjs";

const env = assertIsolated({ ...readSandboxEnv(), ...(process.env.PAYPAL_WEBHOOK_URL ? { PAYPAL_WEBHOOK_URL: process.env.PAYPAL_WEBHOOK_URL } : {}) });
const target = env.PAYPAL_WEBHOOK_URL;
let url;
try { url = new URL(target); } catch { throw new Error("Set PAYPAL_WEBHOOK_URL to the tunnel's https URL ending in /api/webhooks/paypal."); }
if (url.protocol !== "https:" || url.pathname !== "/api/webhooks/paypal") throw new Error("PAYPAL_WEBHOOK_URL must be https and end in /api/webhooks/paypal.");
if (/vibhavgpt\.com|railway|rlwy/i.test(url.hostname)) throw new Error("The webhook must point at this machine's tunnel, never at a hosted VibhavGPT.");

// Every event the server handles (src/billing/paypal-subscriptions.js, paypal-credits.js).
export const EVENTS = [
  "CHECKOUT.ORDER.APPROVED", "PAYMENT.CAPTURE.COMPLETED", "PAYMENT.CAPTURE.PENDING", "PAYMENT.CAPTURE.DENIED", "PAYMENT.CAPTURE.REFUNDED",
  "PAYMENT.CAPTURE.REVERSED", "BILLING.SUBSCRIPTION.ACTIVATED", "BILLING.SUBSCRIPTION.UPDATED", "BILLING.SUBSCRIPTION.CANCELLED",
  "BILLING.SUBSCRIPTION.EXPIRED", "BILLING.SUBSCRIPTION.SUSPENDED", "BILLING.SUBSCRIPTION.PAYMENT.FAILED", "PAYMENT.SALE.COMPLETED",
  "PAYMENT.SALE.REFUNDED", "PAYMENT.SALE.REVERSED",
];
const eventTypes = EVENTS.map((name) => ({ name }));
const { webhooks = [] } = await sandboxRequest(env, "/v1/notifications/webhooks");
let hook = webhooks.find((item) => item.url === url.href);
if (hook) {
  await sandboxRequest(env, `/v1/notifications/webhooks/${hook.id}`, { method: "PATCH", body: [{ op: "replace", path: "/event_types", value: eventTypes }] });
  console.log(`Updated the existing sandbox webhook for ${url.host}.`);
} else {
  if (webhooks.length >= 10) throw new Error("The sandbox app already has 10 webhooks (PayPal's limit); delete an old tunnel's webhook in the developer dashboard.");
  hook = await sandboxRequest(env, "/v1/notifications/webhooks", { method: "POST", body: { url: url.href, event_types: eventTypes } });
  console.log(`Registered a sandbox webhook for ${url.host}.`);
}
console.log(`\nAdd this line to sandbox.env (a new tunnel URL means a new webhook and a new id):\n\nPAYPAL_WEBHOOK_ID=${hook.id}`);
