// Creates, once, the PayPal sandbox product and the twelve billing plans the server expects (Plus, Pro and Max; monthly and yearly; each
// paid and with a 7-day free first cycle), priced from the site's own price list, and prints PAYPAL_SUBSCRIPTION_PLANS for sandbox.env.
// Re-running finds the existing plans by name instead of creating more. Sandbox only (guard.mjs).
//   node scripts/paypal-sandbox/setup-plans.mjs            the real cadence: monthly and yearly, 7-day trial
//   node scripts/paypal-sandbox/setup-plans.mjs --daily    renews every day, 1-day trial, for watching a genuine renewal or failed renewal
//                                                          within a day (needs PAYPAL_SANDBOX_DAILY_PLANS=true; sandbox only)
import { PRODUCT_KNOWLEDGE } from "../../frontend/src/product-knowledge.js";
import { assertIsolated, readSandboxEnv, sandboxRequest } from "./guard.mjs";

const env = assertIsolated(readSandboxEnv());
const PRODUCT_NAME = "VibhavGPT (sandbox)";
const DAILY = process.argv.includes("--daily");

const products = await sandboxRequest(env, "/v1/catalogs/products?page_size=20&total_required=true");
let product = products?.products?.find((item) => item.name === PRODUCT_NAME);
if (!product) {
  product = await sandboxRequest(env, "/v1/catalogs/products", { method: "POST", requestId: "vibhavgpt-sandbox-product", body: { name: PRODUCT_NAME, type: "SERVICE", category: "SOFTWARE" } });
  console.log(`Created sandbox product ${product.id}`);
}

const existing = [];
for (let page = 1; page <= 10; page += 1) {
  const listed = await sandboxRequest(env, `/v1/billing/plans?product_id=${product.id}&page_size=20&page=${page}&total_required=true`);
  existing.push(...(listed?.plans ?? []));
  if (!listed?.plans?.length || page >= (listed.total_pages ?? 1)) break;
}

const plans = {};
for (const plan of PRODUCT_KNOWLEDGE.plans.filter(({ id }) => id !== "free")) {
  for (const interval of ["monthly", "yearly"]) {
    const key = `vibhavgpt_${plan.id}_${interval}`;
    const price = plan[interval].slice(1);
    if (!/^\d+\.\d{2}$/.test(price)) throw new Error(`Unexpected price for ${key}: ${plan[interval]}`);
    const unit = DAILY ? "DAY" : interval === "monthly" ? "MONTH" : "YEAR";
    const regular = (sequence) => ({ frequency: { interval_unit: unit, interval_count: 1 }, tenure_type: "REGULAR", sequence, total_cycles: 0, pricing_scheme: { fixed_price: { value: price, currency_code: "USD" } } });
    plans[key] = {};
    for (const kind of ["paid", "trial"]) {
      const name = `${DAILY ? "daily-test " : ""}${key} ${kind} ${price} USD`;
      let found = existing.find((item) => item.name === name && item.status === "ACTIVE");
      if (!found) {
        found = await sandboxRequest(env, "/v1/billing/plans", {
          method: "POST",
          requestId: `vibhavgpt-sandbox-${DAILY ? "daily-" : ""}${key}-${kind}-${price}`,
          body: {
            product_id: product.id, name, status: "ACTIVE",
            billing_cycles: kind === "trial"
              ? [{ frequency: { interval_unit: "DAY", interval_count: DAILY ? 1 : 7 }, tenure_type: "TRIAL", sequence: 1, total_cycles: 1 }, regular(2)]
              : [regular(1)],
            payment_preferences: { auto_bill_outstanding: true, setup_fee_failure_action: "CANCEL", payment_failure_threshold: 1 },
          },
        });
        console.log(`Created ${name}: ${found.id}`);
      }
      plans[key][kind] = found.id;
    }
  }
}

console.log(`\nAdd this line to sandbox.env${DAILY ? ", with PAYPAL_SANDBOX_DAILY_PLANS=true" : " (and PAYPAL_SANDBOX_DAILY_PLANS=false)"}:\n`);
console.log(`PAYPAL_SUBSCRIPTION_PLANS=${JSON.stringify(plans)}`);
