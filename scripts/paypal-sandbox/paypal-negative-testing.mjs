// Sandbox only, never production: loaded solely by "sandbox.sh api" through `node --import`. Inert unless armed with
// "sandbox.sh decline-next-capture", which writes ~/.vibhavgpt-paypal-sandbox/mock-next-capture. The next credits order the app captures
// at PayPal's SANDBOX (POST api-m.sandbox.paypal.com/v2/checkout/orders/<id>/capture) is then bound to the switch, and every capture of
// that one order carries PayPal's own negative-testing header, PayPal-Mock-Response {"mock_application_codes":"INSTRUMENT_DECLINED"}:
// a really declined payment method is declined on every attempt, not just the first (a first version declined only one request, and
// a second request from the same return page then captured). Other orders are untouched. "sandbox.sh decline-off" disarms it, and
// it disarms itself 30 minutes after arming. PayPal itself produces the declined response; the app's handling is what is tested.
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assertIsolated, readSandboxEnv, SANDBOX_HOME } from "./guard.mjs";

const armed = path.join(SANDBOX_HOME, "mock-next-capture");
const allowed = new Set(["INSTRUMENT_DECLINED"]);
assertIsolated(readSandboxEnv(), { needPayPal: true });
if (process.env.PAYPAL_ENVIRONMENT !== "sandbox") throw new Error("PayPal negative testing refused: not the sandbox.");
const lifetimeMs = 30 * 60 * 1000;
function armedState() {
  if (!existsSync(armed)) return null;
  const [code, orderId = null] = readFileSync(armed, "utf8").trim().split(/\s+/);
  if (!allowed.has(code) || Date.now() - statSync(armed).birthtimeMs > lifetimeMs) { rmSync(armed, { force: true }); return null; }
  return { code, orderId };
}
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  const match = url.origin === "https://api-m.sandbox.paypal.com" && (init.method ?? "GET").toUpperCase() === "POST"
    && /^\/v2\/checkout\/orders\/([A-Z0-9]+)\/capture$/.exec(url.pathname);
  const state = match && armedState();
  if (!state || (state.orderId && state.orderId !== match[1])) return realFetch(input, init);
  if (!state.orderId) writeFileSync(armed, `${state.code} ${match[1]}\n`, { mode: 0o600 });
  console.log(JSON.stringify({ event: "paypal_negative_testing", code: state.code, order: match[1], note: "PayPal sandbox asked to decline this capture" }));
  return realFetch(input, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers ?? {})), "PayPal-Mock-Response": JSON.stringify({ mock_application_codes: state.code }) } });
};
