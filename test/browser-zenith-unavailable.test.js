import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { serve, systemBrowser, CONVERSATION_ID } from "../scripts/design-capture.mjs";
import { HOUSE_MODELS } from "../frontend/src/model-marketplace.js";

const skip = fs.existsSync(path.resolve("frontend/dist/index.html")) ? false : "frontend/dist is not built";
const CHAT = `/app/chat?conversation=${CONVERSATION_ID}`;
const UNAVAILABLE_COPY = "Unavailable until a strict zero-data-retention endpoint tag is configured.";

const UNAVAILABLE_ZENITH_LINEUP = {
  models: [],
  groups: [],
  userPlan: "max",
  lineup: {
    house: HOUSE_MODELS.map((m) => (
      m.id === "zenith"
        ? { id: m.id, name: m.name, house: true, allowed: true, available: false, unavailableCopy: UNAVAILABLE_COPY }
        : { id: m.id, name: m.name, house: true, allowed: true, available: true }
    )),
    providers: [],
  },
};

let browser;
let server;
let base;

test.before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath: systemBrowser() });
  server = serve({ signedIn: true, emptyLibrary: false, images: false, onboarding: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await browser?.close();
  server?.closeAllConnections?.();
  server?.close();
});

async function openChat({ conversationModel = "lumen" } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const requests = { stream: [], modelSave: [], prefSave: [] };
  await page.route("**/api/models/catalog", (route) => route.fulfill({ json: UNAVAILABLE_ZENITH_LINEUP }));
  await page.route("**/api/billing/subscription", (route) =>
    route.fulfill({
      json: {
        subscription: { tier: "max", status: "active", billingSource: "stripe", currentPeriodEndsAt: "2026-12-30T00:00:00.000Z", cancelAtPeriodEnd: false },
        maxAvailable: true,
      },
    }),
  );
  await page.route("**/api/usage", async (route) => {
    const response = await route.fetch();
    route.fulfill({ response, json: { ...(await response.json()), tier: "max" } });
  });
  await page.route(`**/api/chat/conversations/${CONVERSATION_ID}*`, async (route) => {
    if (route.request().method() === "PATCH") {
      requests.modelSave.push(JSON.parse(route.request().postData() || "{}"));
      return route.fulfill({ json: { conversation: { id: CONVERSATION_ID } } });
    }
    const response = await route.fetch();
    const body = await response.json();
    return route.fulfill({ json: { ...body, conversation: { ...body.conversation, model: conversationModel } } });
  });
  await page.route("**/api/profile/preferences", async (route) => {
    if (route.request().method() === "PATCH") {
      requests.prefSave.push(JSON.parse(route.request().postData() || "{}"));
      return route.fulfill({ json: { ok: true } });
    }
    return route.continue();
  });
  await page.route("**/api/chat/stream", async (route) => {
    requests.stream.push(JSON.parse(route.request().postData() || "{}"));
    return route.fulfill({ status: 503, json: { error: "should-not-send" } });
  });
  await page.goto(`${base}${CHAT}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  return { context, page, requests };
}

test("picker explains why Zenith is unavailable when no tag is configured and selecting it sends no inference request", { skip }, async () => {
  const { context, page, requests } = await openChat({ conversationModel: "lumen" });
  try {
    await page.locator(".model-trigger").first().click();
    const modal = page.locator(".model-modal");
    await modal.waitFor();

    const zenithOption = modal.locator('[data-model-option="zenith"]');
    assert.equal(await zenithOption.count(), 1);
    assert.equal(await zenithOption.getAttribute("aria-disabled"), "true");
    assert.equal(await zenithOption.isDisabled(), true);
    assert.equal((await zenithOption.locator(".model-row__desc").innerText()).trim(), UNAVAILABLE_COPY);
    assert.equal((await zenithOption.locator(".model-row__lock").innerText()).trim(), "Unavailable");

    await zenithOption.click({ force: true });
    await page.waitForTimeout(150);

    // Picker refuses the switch and triggers 0 model/preference saves and 0 inference calls.
    assert.equal(await modal.isVisible(), true);
    assert.equal(requests.modelSave.length, 0);
    assert.equal(requests.prefSave.length, 0);
    assert.equal(requests.stream.length, 0);
    assert.match(await page.locator(".model-trigger").first().innerText(), /Lumen/);
  } finally {
    await context.close();
  }
});

test("sending while a saved conversation points at unavailable Zenith refuses locally with 0 inference requests", { skip }, async () => {
  const { context, page, requests } = await openChat({ conversationModel: "zenith" });
  try {
    const input = page.locator('textarea[aria-label="Message"], textarea').first();
    await input.fill("Hello Zenith");
    await page.locator('button[aria-label="Send message"], button[type="submit"]').first().click();
    await page.waitForTimeout(200);
    assert.equal(requests.stream.length, 0);
    assert.ok((await page.locator("body").innerText()).includes(UNAVAILABLE_COPY));
  } finally {
    await context.close();
  }
});
