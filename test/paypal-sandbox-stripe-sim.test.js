import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { assertIsolated, SIMULATED_STRIPE_KEY } from "../scripts/paypal-sandbox/guard.mjs";

const base = {
  PAYPAL_ENVIRONMENT: "sandbox", PAYPAL_CLIENT_ID: "id", PAYPAL_CLIENT_SECRET: "secret",
  DATABASE_URL: "postgres://127.0.0.1:54329/vibhavgpt_paypal_sandbox", CLIENT_ORIGINS: "http://localhost:5173",
};

test("simulated Stripe: the placeholder key and simulated mode only ever go together, and a live key is always refused", () => {
  assert.doesNotThrow(() => assertIsolated({ ...base, PAYPAL_SANDBOX_STRIPE: "simulated", STRIPE_SECRET_KEY: SIMULATED_STRIPE_KEY }));
  assert.throws(() => assertIsolated({ ...base, STRIPE_SECRET_KEY: SIMULATED_STRIPE_KEY }), /needs PAYPAL_SANDBOX_STRIPE=simulated/);
  assert.throws(() => assertIsolated({ ...base, PAYPAL_SANDBOX_STRIPE: "simulated", STRIPE_SECRET_KEY: "sk_test_real" }), /must be the placeholder/);
  assert.throws(() => assertIsolated({ ...base, PAYPAL_SANDBOX_STRIPE: "simulated" }), /must be the placeholder/);
  assert.throws(() => assertIsolated({ ...base, PAYPAL_SANDBOX_STRIPE: "on" }), /must be 'simulated'/);
  assert.throws(() => assertIsolated({ ...base, STRIPE_SECRET_KEY: "sk_live_x" }), /test-mode key/);
  assert.throws(() => assertIsolated({ ...base, STRIPE_SECRET_KEY: "rk_live_x" }), /test-mode key/);
});

test("simulated Stripe: answers only the history reads, from the local file, and refuses every other call without any network", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "paypal-sim-stripe-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(path.join(home, "stripe-history.json"), JSON.stringify({
    users: { "user-'x": { subscriptions: [{ id: "sub_sim_1" }] } },
    customers: { cus_1: { subscriptions: [{ id: "sub_sim_2" }], openCheckoutSessions: [{ mode: "subscription" }] } },
  }));
  const script = `
    globalThis.fetch = () => { throw new Error("network"); };
    const { default: Stripe } = await import(${JSON.stringify(path.resolve("scripts/paypal-sandbox/fake-stripe.mjs"))});
    const s = new Stripe("ignored"); const out = {};
    out.search = (await s.subscriptions.search({ query: "metadata['userId']:'user-\\\\'x'" })).data.length;
    out.none = (await s.subscriptions.search({ query: "metadata['userId']:'other'" })).data.length;
    out.list = (await s.subscriptions.list({ customer: "cus_1" })).data.length;
    out.sessions = 0; for await (const x of s.checkout.sessions.list({ customer: "cus_1" })) out.sessions += x.mode === "subscription";
    out.refused = [];
    for (const call of [() => s.customers.create({}), () => s.checkout.sessions.create({}), () => s.prices.list({}), () => s.billingPortal.sessions.create({}), () => s.refunds.create({})]) {
      try { await call(); out.refused.push(false); } catch (e) { out.refused.push(/Simulated Stripe/.test(e.message)); }
    }
    console.log(JSON.stringify(out));`;
  const lines = execFileSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, PAYPAL_SANDBOX_HOME: home }, encoding: "utf8" })
    .trim().split("\n");
  const out = JSON.parse(lines.at(-1));
  assert.deepEqual(out, { search: 1, none: 0, list: 1, sessions: 1, refused: [true, true, true, true, true] });
  assert.ok(lines.slice(0, -1).every((line) => JSON.parse(line).event === "simulated_stripe"), "every simulated answer is labelled");
});

test("simulated Stripe: without the sandbox preload the real stripe package is untouched, and the preload refuses a non-sandbox process", () => {
  const real = execFileSync(process.execPath, ["--input-type=module", "-e", "const { default: S } = await import('stripe'); console.log(S.name, typeof S.webhooks?.constructEvent)"], { encoding: "utf8" });
  assert.match(real, /function/);
  assert.doesNotMatch(real, /SimulatedStripe/);
  const home = mkdtempSync(path.join(tmpdir(), "paypal-sim-refuse-"));
  try {
    writeFileSync(path.join(home, "sandbox.env"), "PAYPAL_ENVIRONMENT=live\nPAYPAL_SANDBOX_STRIPE=simulated\n", { mode: 0o600 });
    assert.throws(() => execFileSync(process.execPath, ["--import", path.resolve("scripts/paypal-sandbox/simulated-stripe.mjs"), "-e", "1"],
      { env: { ...process.env, PAYPAL_SANDBOX_HOME: home, PAYPAL_SANDBOX_STRIPE: "simulated" }, stdio: "pipe" }), /PAYPAL_ENVIRONMENT must be exactly 'sandbox'/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
