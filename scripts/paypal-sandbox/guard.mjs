// Refuses to run any PayPal sandbox tool unless the configuration is provably isolated: PayPal's sandbox only, a database on this machine
// only, Stripe in test mode or not at all, and no hosted service of ours. Every script in this folder calls assertIsolated() first.
// Nothing here prints a secret: values are checked, only their names and verdicts are reported.
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const SANDBOX_HOME = process.env.PAYPAL_SANDBOX_HOME || path.join(homedir(), ".vibhavgpt-paypal-sandbox");
export const SANDBOX_ENV = path.join(SANDBOX_HOME, "sandbox.env");
export const PAYPAL_API = "https://api-m.sandbox.paypal.com";
export const DB_NAME = "vibhavgpt_paypal_sandbox";
export const DB_PORT = 54329;
export const SIMULATED_STRIPE_KEY = "sk_test_SIMULATED_NO_NETWORK";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const HOSTED = /railway|rlwy|neon\.tech|supabase|vibhavgpt\.com|amazonaws|render\.com|herokuapp/i;

/** Reads the sandbox env file (KEY=value lines) without exporting it or touching the repository's .env. */
export function readSandboxEnv(file = SANDBOX_ENV) {
  const mode = statSync(file).mode & 0o077;
  if (mode) throw new Error(`${file} is readable by other users; run: chmod 600 "${file}"`);
  const env = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (match) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return env;
}

/** Throws with every problem found; returns the env when it is isolated. */
export function assertIsolated(env, { needPayPal = true } = {}) {
  const problems = [];
  if (env.PAYPAL_ENVIRONMENT !== "sandbox") problems.push("PAYPAL_ENVIRONMENT must be exactly 'sandbox'.");
  if (needPayPal) for (const name of ["PAYPAL_CLIENT_ID", "PAYPAL_CLIENT_SECRET"]) if (!env[name]) problems.push(`${name} is missing.`);
  let db;
  try { db = new URL(env.DATABASE_URL); } catch { problems.push("DATABASE_URL is missing or invalid."); }
  if (db) {
    if (!LOCAL_HOSTS.has(db.hostname)) problems.push("DATABASE_URL must point at this machine (localhost), never a hosted database.");
    if (db.pathname.slice(1) !== DB_NAME) problems.push(`DATABASE_URL must use the throwaway database '${DB_NAME}'.`);
    if (Number(db.port) !== DB_PORT) problems.push(`DATABASE_URL must use the sandbox cluster's port ${DB_PORT}.`);
  }
  if (env.STRIPE_SECRET_KEY && !env.STRIPE_SECRET_KEY.startsWith("sk_test_")) problems.push("STRIPE_SECRET_KEY, if set, must be a Stripe test-mode key (sk_test_...).");
  if (env.STRIPE_WEBHOOK_SECRET && !env.STRIPE_SECRET_KEY) problems.push("STRIPE_WEBHOOK_SECRET is set without a test-mode STRIPE_SECRET_KEY.");
  // Simulated Stripe (simulated-stripe.mjs): the placeholder key and the simulated mode only ever go together, so a real key never runs
  // beside the fake, and the placeholder never reaches the real Stripe library.
  const simulated = env.PAYPAL_SANDBOX_STRIPE === "simulated";
  if (env.PAYPAL_SANDBOX_STRIPE && !simulated) problems.push("PAYPAL_SANDBOX_STRIPE, if set, must be 'simulated'.");
  if (simulated && env.STRIPE_SECRET_KEY !== SIMULATED_STRIPE_KEY) problems.push(`With PAYPAL_SANDBOX_STRIPE=simulated, STRIPE_SECRET_KEY must be the placeholder ${SIMULATED_STRIPE_KEY}, never a real key.`);
  if (!simulated && env.STRIPE_SECRET_KEY === SIMULATED_STRIPE_KEY) problems.push("The simulated Stripe placeholder key needs PAYPAL_SANDBOX_STRIPE=simulated.");
  if (simulated && env.STRIPE_WEBHOOK_SECRET) problems.push("STRIPE_WEBHOOK_SECRET must be empty while Stripe is simulated.");
  if (env.RESEND_API_KEY && !/^re_[A-Za-z0-9_]+$/.test(env.RESEND_API_KEY)) problems.push("RESEND_API_KEY, if set, must be a Resend key (re_...).");
  for (const [name, value] of Object.entries(env)) {
    if (name === "PAYPAL_WEBHOOK_URL") continue;
    if (typeof value === "string" && HOSTED.test(value)) problems.push(`${name} points at a hosted service; the sandbox runs on this machine only.`);
  }
  for (const origin of (env.CLIENT_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    try { if (!LOCAL_HOSTS.has(new URL(origin).hostname)) problems.push("CLIENT_ORIGINS must be localhost origins only."); } catch { problems.push("CLIENT_ORIGINS is invalid."); }
  }
  if (env.NODE_ENV === "production") problems.push("NODE_ENV must not be 'production'.");
  if (problems.length) throw new Error(`Refusing to run: the sandbox configuration is not isolated.\n- ${[...new Set(problems)].join("\n- ")}`);
  return env;
}

/** A PayPal sandbox REST call. The origin is fixed: this can never reach live PayPal. */
export async function sandboxRequest(env, pathname, { method = "GET", body, requestId } = {}) {
  const token = await sandboxToken(env);
  const response = await fetch(`${PAYPAL_API}${pathname}`, {
    method, redirect: "error", signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json", Prefer: "return=representation", ...(requestId ? { "PayPal-Request-Id": requestId } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw new Error(`PayPal sandbox ${method} ${pathname} failed: ${response.status} ${payload?.name ?? ""} ${payload?.details?.[0]?.issue ?? ""} (debug id ${payload?.debug_id ?? "none"})`);
  return payload;
}

let cached;
async function sandboxToken(env) {
  if (cached) return cached;
  const response = await fetch(`${PAYPAL_API}/v1/oauth2/token`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Basic ${Buffer.from(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.access_token) throw new Error(`PayPal sandbox sign-in failed (${response.status}). Check PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET are the sandbox app's.`);
  cached = payload.access_token;
  return cached;
}
