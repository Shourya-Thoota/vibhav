import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const launcher = path.resolve("scripts/paypal-sandbox/run-with-env.mjs");

test("the sandbox launcher applies sandbox.env as data: JSON intact, caller's values overridden, nothing in a value executed", () => {
  const home = mkdtempSync(path.join(tmpdir(), "paypal-sandbox-env-"));
  const marker = path.join(home, "executed");
  try {
    const plans = JSON.stringify({ vibhavgpt_plus_monthly: { paid: "P-1AAAAAAAAAAAAAAAAAAAAAAA", trial: "P-2AAAAAAAAAAAAAAAAAAAAAAA" } });
    writeFileSync(path.join(home, "sandbox.env"), [
      `PAYPAL_SUBSCRIPTION_PLANS=${plans}`,
      "DATABASE_URL=postgres://127.0.0.1:54329/vibhavgpt_paypal_sandbox",
      `PAYPAL_CLIENT_SECRET='$(touch ${marker})\`touch ${marker}\`'`,
    ].join("\n"), { mode: 0o600 });
    const out = execFileSync(process.execPath, [launcher, process.execPath, "-e",
      "console.log(JSON.stringify({ plans: process.env.PAYPAL_SUBSCRIPTION_PLANS, db: process.env.DATABASE_URL, secret: process.env.PAYPAL_CLIENT_SECRET, dotenv: process.env.DOTENV_CONFIG_PATH }))"],
    { env: { ...process.env, PAYPAL_SANDBOX_HOME: home, DATABASE_URL: "postgres://hosted.example.com/prod" }, encoding: "utf8" });
    const seen = JSON.parse(out);
    assert.deepEqual(JSON.parse(seen.plans), JSON.parse(plans));
    assert.equal(seen.db, "postgres://127.0.0.1:54329/vibhavgpt_paypal_sandbox");
    assert.equal(seen.secret, `$(touch ${marker})\`touch ${marker}\``);
    assert.equal(seen.dotenv, path.join(home, "sandbox.env"));
    assert.equal(existsSync(marker), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
