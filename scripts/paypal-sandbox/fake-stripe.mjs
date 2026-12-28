// The offline Stripe stand-in for the PayPal sandbox (see simulated-stripe.mjs). Answers only the read-only calls PayPal checkout makes,
// from stripe-history.json, re-read on every call so a test can change it while the API runs:
//   { "users": { "<userId>": { "subscriptions": [{ "id": "sub_sim_1" }] } },
//     "customers": { "<customerId>": { "subscriptions": [...], "openCheckoutSessions": [{ "mode": "subscription" }] } } }
// Any other Stripe call throws, so nothing can quietly pretend to be Stripe.
import { readFileSync } from "node:fs";
import path from "node:path";
import { SANDBOX_HOME } from "./guard.mjs";

const historyFile = path.join(SANDBOX_HOME, "stripe-history.json");
function history() {
  try { return JSON.parse(readFileSync(historyFile, "utf8")); } catch { return {}; }
}
function log(method, detail) {
  console.log(JSON.stringify({ event: "simulated_stripe", method, ...detail }));
}
function refuse(name) {
  return () => { throw new Error(`Simulated Stripe: ${name} is not available in the PayPal sandbox. Nothing was sent to Stripe.`); };
}
function surface(name, methods) {
  return new Proxy(methods, { get: (target, key) => (typeof key === "string" && !(key in target) ? refuse(`${name}.${key}`) : target[key]) });
}

export default class SimulatedStripe {
  constructor() {
    this.subscriptions = surface("subscriptions", {
      async list({ customer } = {}) {
        const data = history().customers?.[customer]?.subscriptions ?? [];
        log("subscriptions.list", { customer, found: data.length });
        return { data, has_more: false };
      },
      async search({ query } = {}) {
        const userId = /metadata\['userId'\]:'((?:[^'\\]|\\.)*)'/.exec(query ?? "")?.[1]?.replace(/\\'/g, "'");
        const data = history().users?.[userId]?.subscriptions ?? [];
        log("subscriptions.search", { userId, found: data.length });
        return { data, has_more: false };
      },
    });
    this.checkout = { sessions: surface("checkout.sessions", {
      list({ customer } = {}) {
        const sessions = history().customers?.[customer]?.openCheckoutSessions ?? [];
        log("checkout.sessions.list", { customer, found: sessions.length });
        return (async function* list() { yield* sessions; })();
      },
      async retrieve(id) {
        log("checkout.sessions.retrieve", { id });
        throw new Error("Simulated Stripe: no Stripe checkout sessions exist in the PayPal sandbox.");
      },
    }) };
    for (const name of ["customers", "prices", "webhooks", "paymentIntents", "charges", "refunds", "invoices"]) {
      this[name] = surface(name, {});
    }
    this.billingPortal = { sessions: surface("billingPortal.sessions", {}) };
  }
}
SimulatedStripe.webhooks = surface("webhooks", {});
