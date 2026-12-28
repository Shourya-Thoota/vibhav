import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { usagePercentage, overallTokenPercentage, combinedTokenUsage } from "../frontend/src/usage-percentage.js";

test("usage percentages round to whole numbers and stay within progress bar bounds", () => {
  assert.equal(usagePercentage(123905, 12000000), 1);
  assert.equal(usagePercentage(0, 100000), 0);
  assert.equal(usagePercentage(150000, 100000), 100);
  assert.equal(usagePercentage(-5, 100), 0);
  assert.equal(usagePercentage(10, 0), 0);
  assert.equal(usagePercentage(10, Infinity), 0);
});

test("overall percentage divides all model usage by total monthly allowances", () => {
  const usage = { tokensThisPeriod: 999999, limits: { lumen: { monthly: 1000000 }, study: { monthly: 500000 }, nebula: { monthly: 0 } }, tokenBreakdown: { lumen: { total: 100000 }, study: { total: 50000 }, nebula: { total: 900000 } } };
  assert.equal(overallTokenPercentage(usage, ["lumen", "study", "nebula"]), 70);
  assert.equal(overallTokenPercentage(null, ["lumen"]), 0);
});

// The per-window token dashboard this file once described ("Current usage" and "This month" cards) was removed from the product. What the
// Usage page shows now (one percent of the month's allowance, never raw or reserved token counts) is checked on the rendered page in
// test/browser-app-wiring.test.js.

test("pending holds count in both the model percentages and the overall summary", async () => {
  const { modelTokenUsage } = await import("../frontend/src/usage-percentage.js");
  const usage = { limits: { vesper: { monthly: 800000, rolling: 80000 } }, tokenBreakdown: { vesper: { total: 16682 } }, rollingTokenBreakdown: { vesper: { total: 16682 } }, reservedTokenBreakdown: { vesper: 34894 }, rollingReservedTokenBreakdown: { vesper: 34894 } };
  const counted = modelTokenUsage(usage, "vesper");
  assert.equal(counted.rolling, 51576);
  assert.equal(usagePercentage(counted.rolling, 80000), 64);
  assert.equal(overallTokenPercentage(usage, ["vesper"]), 6);
});

test("combined monthly and rolling totals include each window's pending holds exactly once", () => {
  const usage = {
    limits: { lumen: { monthly: 1000, rolling: 100 }, nova: { monthly: 3000, rolling: 300 }, nebula: { monthly: 0, rolling: 0 } },
    tokenBreakdown: { lumen: { total: 100 }, nova: { total: 400 }, nebula: { total: 100 } },
    rollingTokenBreakdown: { lumen: { total: 10 }, nova: { total: 40 }, nebula: { total: 5 } },
    reservedTokenBreakdown: { lumen: 100, nova: 200 },
    rollingReservedTokenBreakdown: { lumen: 20, nova: 30 },
  };
  const combined = combinedTokenUsage(usage);
  assert.deepEqual(combined, { monthly: { used: 900, limit: 4000 }, rolling: { used: 105, limit: 400 } });
  assert.equal(usagePercentage(combined.monthly.used, combined.monthly.limit), 23);
  assert.equal(usagePercentage(combined.rolling.used, combined.rolling.limit), 26);
  assert.deepEqual(combinedTokenUsage(null), { monthly: { used: 0, limit: 0 }, rolling: { used: 0, limit: 0 } });
});
