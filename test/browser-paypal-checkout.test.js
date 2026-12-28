// Choosing how to pay (Batch 7, roadmap #9 and #10) in a real browser: the plans page and the usage-credit purchase each offer Stripe or
// PayPal, with each provider's own mark, at desktop and phone widths in both skies. Checkout is a stub that records what the screen asked
// for; no payment page is opened and nothing is charged. Screenshots go outside the repository (PAYPAL_SCREENSHOT_DIR, else the OS temp).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import { serve, systemBrowser } from "../scripts/design-capture.mjs";
import { usagePayload } from "./support/usage-fixture.js";

const skip = fs.existsSync(path.resolve("frontend/dist/index.html")) ? false : "frontend/dist is not built";
const SHOTS = process.env.PAYPAL_SCREENSHOT_DIR || path.join(os.tmpdir(), "vibhavgpt-paypal-screenshots");
fs.mkdirSync(SHOTS, { recursive: true });
const ALL_KEYS = ["plus", "pro", "max"].flatMap((tier) => ["monthly", "yearly"].map((period) => `vibhavgpt_${tier}_${period}`));
const FREE = { subscription: null, plan: { tier: "free", source: "none" }, maxAvailable: true, complimentary: false };
const SIZES = [["desktop", 1280, 900], ["mobile", 390, 844]];

let browser; let server; let base;
test.before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath: systemBrowser() });
  server = serve({ signedIn: true, emptyLibrary: true });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { await browser?.close(); server?.close(); });

async function open({ width, height, sky, route, billing = FREE, usage, methods = { paypalPlanKeys: ALL_KEYS, paypalCredits: true } }) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: sky, reducedMotion: "reduce", hasTouch: width < 500, isMobile: width < 500, timezoneId: "UTC", locale: "en-US" });
  await context.addInitScript(([value]) => { try { localStorage.setItem("vibhavgpt-theme", value); localStorage.setItem("vibhavgpt-theme-chosen", "1"); } catch { /* none */ } }, [sky]);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error.message || error)));
  const requests = [];
  if (usage) await page.route("**/api/usage", (r) => r.fulfill({ json: usage }));
  else await page.route("**/api/usage", async (r) => { const res = await r.fetch(); await r.fulfill({ json: { ...(await res.json()), tier: billing.plan.tier } }); });
  await page.route("**/api/billing/subscription", (r) => r.fulfill({ json: billing }));
  await page.route("**/api/billing/checkout-methods", (r) => r.fulfill({ json: methods }));
  await page.route("**/api/billing/credit-purchases", (r) => r.fulfill({ json: { purchases: [] } }));
  for (const endpoint of ["checkout", "credits/checkout"]) {
    await page.route(`**/api/billing/${endpoint}`, (r) => { requests.push({ endpoint, body: r.request().postDataJSON() }); return r.fulfill({ status: 409, json: { error: "Stubbed: no payment page in tests." } }); });
  }
  await page.goto(`${base}${route}`, { waitUntil: "domcontentloaded" });
  return { context, page, errors, requests };
}

const noOverflow = (page, scope) => page.evaluate((selector) => ({
  overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  clipped: [...document.querySelectorAll(`${selector} .pay-choice, ${selector} .pay-choice *`)].filter((el) => { const r = el.getBoundingClientRect(); return r.width && (r.right > innerWidth + 0.5 || r.left < -0.5); }).length,
}), scope);

for (const [size, width, height] of SIZES) {
  for (const sky of ["light", "dark"]) {
    test(`plans, ${size}, ${sky}: each paid plan offers Stripe and PayPal with their marks, and a choice sends only that provider`, { skip }, async () => {
      const { context, page, errors, requests } = await open({ width, height, sky, route: "/app/billing" });
      const plus = page.locator("article.plan").filter({ has: page.locator(".plan__name", { hasText: /^Plus$/ }) });
      const stripe = plus.getByRole("button", { name: "Upgrade with Stripe" });
      const paypal = plus.getByRole("button", { name: "Upgrade with PayPal" });
      await paypal.waitFor({ timeout: 20000 });
      assert.equal(await page.locator(".pay-choice").count(), 3, "Plus, Pro and Max each offer the choice; Free does not");
      for (const button of [stripe, paypal]) {
        assert.equal(await button.locator("svg[role=img]").count(), 1, "the provider's own mark");
        const box = await button.boundingBox();
        assert.ok(box.height >= 39.5, `a comfortable target (${box.height}px)`);
      }
      // The marks are never recoloured: each sits on its own white tile in both skies.
      const tiles = await page.locator(".pay-mark").evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor));
      assert.ok(tiles.every((color) => color === "rgb(255, 255, 255)"), tiles.join());
      assert.equal(await page.locator(".pay-mark--paypal path[fill='#003087']").count() > 0, true, "PayPal blue");
      assert.equal(await page.locator(".pay-mark--stripe g[fill='#635BFF']").count() > 0, true, "Stripe blurple");
      const layout = await noOverflow(page, "main");
      assert.ok(layout.overflow <= 1, `no sideways scroll (${layout.overflow}px)`);
      assert.equal(layout.clipped, 0);
      await plus.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOTS, `plans-${size}-${sky}.png`), fullPage: false });

      await paypal.click();
      await page.getByText("Stubbed: no payment page in tests.").first().waitFor();
      await stripe.click();
      await page.waitForFunction(() => document.querySelectorAll(".note--error, [role=alert]").length > 0);
      await expectRequests(requests, 2);
      assert.deepEqual(requests.map((r) => [r.endpoint, r.body.priceLookupKey, r.body.provider ?? "stripe"]), [
        ["checkout", requests[0].body.priceLookupKey, "paypal"],
        ["checkout", requests[0].body.priceLookupKey, "stripe"],
      ]);
      assert.match(requests[0].body.priceLookupKey, /^vibhavgpt_plus_(monthly|yearly)$/);
      assert.equal("provider" in requests[1].body, false, "a Stripe checkout is sent exactly as before");
      assert.deepEqual(errors, []);
      await context.close();
    });

    test(`credits, ${size}, ${sky}: the amount comes first, then Stripe or PayPal, and only the chosen provider is sent`, { skip }, async () => {
      const { context, page, errors, requests } = await open({ width, height, sky, route: "/app/usage", usage: usagePayload({ tier: "plus" }) });
      await page.getByRole("radio", { name: /^\$10 / }).click({ timeout: 20000 });
      const stripe = page.getByRole("button", { name: "Pay $10.00 with Stripe" });
      const paypal = page.getByRole("button", { name: "Pay $10.00 with PayPal" });
      await paypal.waitFor();
      assert.equal(await stripe.locator("svg[role=img]").count(), 1);
      assert.equal(await paypal.locator("svg[role=img]").count(), 1);
      const layout = await noOverflow(page, "main");
      assert.ok(layout.overflow <= 1, `no sideways scroll (${layout.overflow}px)`);
      assert.equal(layout.clipped, 0);
      await page.locator(".pay-choice").scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOTS, `credits-${size}-${sky}.png`), fullPage: false });
      await paypal.click();
      await expectRequests(requests, 1);
      assert.equal(requests[0].body.provider, "paypal");
      assert.equal(requests[0].body.amount, 10);
      assert.match(requests[0].body.attemptId, /^[0-9a-f-]{36}$/);
      assert.deepEqual(errors, []);
      await context.close();
    });
  }
}

test("no PayPal choice where it does not apply: PayPal off, a current subscriber, or a PayPal subscriber (cancel, never a second plan)", { skip }, async () => {
  const off = await open({ width: 1280, height: 900, sky: "light", route: "/app/billing", methods: { paypalPlanKeys: [], paypalCredits: false } });
  await off.page.locator("article.plan button").first().waitFor({ timeout: 20000 });
  assert.equal(await off.page.locator(".pay-choice").count(), 0);
  assert.equal(await off.page.getByRole("button", { name: "Upgrade" }).count() > 0, true, "the single Upgrade button, as before");
  await off.context.close();

  const end = new Date(Date.now() + 20 * 86_400_000).toISOString();
  const paypalPlan = { subscription: { tier: "plus", status: "active", billingSource: "paypal", currentPeriodEndsAt: end, cancelAtPeriodEnd: false }, plan: { tier: "plus", source: "paypal" }, maxAvailable: true, complimentary: false };
  const subscriber = await open({ width: 390, height: 844, sky: "dark", route: "/app/billing", billing: paypalPlan });
  const subscription = subscriber.page.locator("section.subscription").first();
  await subscription.filter({ hasText: /Billed through PayPal/ }).waitFor({ timeout: 20000 });
  const card = await subscription.innerText();
  assert.match(card, /Billed through PayPal/);
  assert.equal(await subscriber.page.getByRole("button", { name: /Payment method & invoices/ }).count(), 0, "no Stripe portal for a PayPal plan");
  assert.equal(await subscriber.page.locator(".pay-choice").count(), 0);
  assert.equal(await subscriber.page.locator("article.plan button").count(), 0, "no second plan can be bought");
  await subscriber.page.screenshot({ path: path.join(SHOTS, "paypal-subscriber-mobile-dark.png") });
  await subscriber.context.close();
});

// The browser agent stuck on "Opening checkout…" (Batch 7 sandbox): a failed or slow checkout request, or a payment page the browser
// never shows, gives the buttons back with a message saying what to do, and pressing again reuses the same PayPal attempt (the
// server then reopens the order it already made instead of creating a second one).
test("checkout recovery: a failed request, a payment page that never opens and a timed-out request each give the buttons back", { skip, timeout: 90_000 }, async () => {
  const { context, page, errors } = await open({ width: 1280, height: 900, sky: "light", route: "/app/usage", usage: usagePayload({ tier: "plus" }) });
  const sent = [];
  let reply = "fail";
  await page.route("**/__payment-page-stub**", (r) => r.fulfill({ status: 204, body: "" })); // the navigation is dropped: this page stays
  await page.route("**/api/billing/credits/checkout", (r) => {
    sent.push(r.request().postDataJSON());
    if (reply === "fail") return r.abort("connectionreset");
    if (reply === "hang") return undefined; // never answered
    return r.fulfill({ json: { url: `${base}/__payment-page-stub?order=1`, credits: 1000, dollars: 10 } });
  });
  await page.getByRole("radio", { name: /^\$10 / }).click({ timeout: 20000 });
  const stripe = page.locator('.pay-choice__button[data-provider="stripe"]');
  const paypal = page.locator('.pay-choice__button[data-provider="paypal"]');
  const usable = async () => { assert.equal(await paypal.isEnabled(), true); assert.equal(await stripe.isEnabled(), true); assert.match(await paypal.innerText(), /Pay \$10\.00 with/); };

  await paypal.click();
  await page.getByRole("alert").filter({ hasText: "Couldn't reach VibhavOS. Check your connection. We couldn't confirm whether your checkout went through." }).waitFor({ timeout: 5000 });
  await usable();

  reply = "page";
  await paypal.click();
  assert.equal(await paypal.innerText(), "Opening checkout…", "busy while the browser leaves for the payment page");
  const stalled = page.locator("[data-checkout-stalled]");
  await stalled.waitFor({ timeout: 15000 });
  assert.match(await stalled.innerText(), /PayPal didn't open\. You were not charged\./);
  assert.equal(await stalled.getByRole("link", { name: "Continue to PayPal" }).getAttribute("href"), `${base}/__payment-page-stub?order=1`);
  await usable();

  reply = "hang";
  await paypal.click();
  await page.getByRole("alert").filter({ hasText: "We couldn't confirm whether your checkout went through. Before trying again, check your billing status" }).waitFor({ timeout: 30000 });
  await usable();
  assert.equal(await stalled.count(), 0, "the old link is cleared when a new checkout starts");

  assert.equal(sent.length, 3);
  assert.ok(sent.every((body) => body.provider === "paypal" && body.amount === 10));
  assert.equal(new Set(sent.map((body) => body.attemptId)).size, 1, "every retry reuses one attempt, so no second PayPal order");
  assert.deepEqual(errors, []);
  await context.close();
});

test("checkout recovery on the plans page: a PayPal page that never opens gives the plan buttons back with a link", { skip, timeout: 60_000 }, async () => {
  const { context, page, errors } = await open({ width: 390, height: 844, sky: "dark", route: "/app/billing" });
  const sent = [];
  await page.route("**/__payment-page-stub**", (r) => r.fulfill({ status: 204, body: "" }));
  await page.route("**/api/billing/checkout", (r) => { sent.push(r.request().postDataJSON()); return r.fulfill({ json: { url: `${base}/__payment-page-stub?plan=1` } }); });
  const plus = page.locator("article.plan").filter({ has: page.locator(".plan__name", { hasText: /^Plus$/ }) });
  const paypal = plus.locator('.pay-choice__button[data-provider="paypal"], button[aria-label="Upgrade with PayPal"]').first();
  await paypal.waitFor({ timeout: 20000 });
  await paypal.click();
  await page.locator("[data-checkout-stalled]").waitFor({ timeout: 15000 });
  assert.equal(await page.locator("[data-checkout-stalled] a").getAttribute("href"), `${base}/__payment-page-stub?plan=1`);
  assert.equal(await plus.getByRole("button", { name: "Upgrade with PayPal" }).isEnabled(), true);
  assert.equal(sent.length, 1, "one press, one checkout request");
  assert.deepEqual(errors, []);
  await context.close();
});

async function expectRequests(requests, count) {
  for (let i = 0; i < 50 && requests.length < count; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(requests.length, count);
}
