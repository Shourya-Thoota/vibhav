// Sandbox only, never production: loaded solely by "sandbox.sh api" through `node --import`, and only acts when sandbox.env sets
// PAYPAL_SANDBOX_STRIPE=simulated. It then replaces the "stripe" package, for this one process, with fake-stripe.mjs: a local, offline
// stand-in that answers only the read-only history calls PayPal checkout makes (one trial per account across both providers) from
// ~/.vibhavgpt-paypal-sandbox/stripe-history.json, and refuses every other Stripe call. No Stripe key is needed or used, and nothing is
// sent to Stripe. Every answer is logged as {"event":"simulated_stripe"} so simulated results are never mistaken for genuine ones.
// It refuses to load at all unless the process is the isolated sandbox (PayPal sandbox, local database, no production settings).
import { register } from "node:module";
import { assertIsolated, readSandboxEnv } from "./guard.mjs";

if (process.env.PAYPAL_SANDBOX_STRIPE === "simulated") {
  // The sandbox file must be isolated (this also requires STRIPE_SECRET_KEY to be exactly the placeholder), and this process must be
  // running on that file's values, not on something inherited.
  const file = assertIsolated(readSandboxEnv(), { needPayPal: true });
  for (const name of ["DATABASE_URL", "PAYPAL_ENVIRONMENT", "STRIPE_SECRET_KEY", "PAYPAL_SANDBOX_STRIPE", "NODE_ENV"]) {
    if ((process.env[name] ?? "") !== (file[name] ?? "")) throw new Error(`Simulated Stripe refused: ${name} differs from sandbox.env.`);
  }
  register("./simulated-stripe-hooks.mjs", import.meta.url);
  console.log(JSON.stringify({ event: "simulated_stripe", mode: "on", note: "Stripe is SIMULATED in this process; nothing is sent to Stripe" }));
}
