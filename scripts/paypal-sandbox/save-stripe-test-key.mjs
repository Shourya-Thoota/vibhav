// Called by "sandbox.sh stripe-test-key" only. PayPal checkout checks the account's Stripe history too (one trial per account across both
// providers), so the sandbox needs a Stripe TEST-mode key. Reads it from this process's environment (STRIPE_TEST_KEY, never an argument),
// refuses anything but a test secret key (sk_test_, as the isolation guard requires), proves it with one read-only call to Stripe, and only then writes it into the
// mode-600 sandbox.env. Test mode moves no money. Prints a verdict, never the value.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { SANDBOX_ENV } from "./guard.mjs";

const file = process.env.ENV_FILE || SANDBOX_ENV;
const key = process.env.STRIPE_TEST_KEY ?? "";
delete process.env.STRIPE_TEST_KEY;
if (!/^sk_test_[A-Za-z0-9]+$/.test(key)) {
  console.error("That is not a Stripe test-mode secret key (it must start with sk_test_). Nothing was saved.");
  process.exit(1);
}
const response = await fetch("https://api.stripe.com/v1/customers?limit=1", {
  redirect: "error", signal: AbortSignal.timeout(15_000), headers: { Authorization: `Bearer ${key}` },
}).catch(() => null);
const body = await response?.json().catch(() => null);
if (!response?.ok || body?.livemode !== false) {
  console.error(`Stripe did not accept this as a test-mode key (HTTP ${response?.status ?? "no answer"}). Nothing was saved.`);
  process.exit(1);
}
let text = readFileSync(file, "utf8");
const pattern = /^STRIPE_SECRET_KEY=.*$/m;
text = pattern.test(text) ? text.replace(pattern, () => `STRIPE_SECRET_KEY=${key}`) : `${text.replace(/\n?$/, "\n")}STRIPE_SECRET_KEY=${key}\n`;
writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
renameSync(`${file}.tmp`, file);
console.log("Saved. Stripe confirmed this is a test-mode key; live mode was never used.");
