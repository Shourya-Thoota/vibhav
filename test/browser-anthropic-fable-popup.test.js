import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { serve, systemBrowser, CONVERSATION_ID } from "../scripts/design-capture.mjs";
import { HOUSE_MODELS, THIRD_PARTY_MODELS, providerName } from "../frontend/src/model-marketplace.js";

const skip = fs.existsSync(path.resolve("frontend/dist/index.html")) ? false : "frontend/dist is not built";
const CHAT = `/app/chat?conversation=${CONVERSATION_ID}`;
const LINEUP = {
  models: [],
  groups: [],
  userPlan: "max",
  lineup: {
    house: HOUSE_MODELS.map((m) => ({ id: m.id, name: m.name, house: true })),
    providers: ["gpt-6", "gemini-4", "anthropic", "glm"].map((p) => ({
      id: p,
      name: providerName(p),
      models: THIRD_PARTY_MODELS.filter((m) => m.provider === p).map((m) => ({ id: m.id, name: m.name })),
    })),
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

async function openChat(width) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    reducedMotion: "reduce",
    ...(width < 500 ? { isMobile: true, hasTouch: true } : {}),
  });
  const page = await context.newPage();
  const sent = [];
  await page.route("**/api/models/catalog", (route) => route.fulfill({ json: LINEUP }));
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
    if (route.request().method() === "PATCH") return route.fulfill({ json: { conversation: { id: CONVERSATION_ID } } });
    const response = await route.fetch();
    const body = await response.json();
    return route.fulfill({ json: { ...body, conversation: { ...body.conversation, model: "lumen" } } });
  });
  await page.route("**/api/chat/stream", async (route) => {
    const payload = JSON.parse(route.request().postData() || "{}");
    sent.push(payload);
    const events = [
      ["complete", { reply: `An answer from ${payload.model}.`, modelKey: payload.model, messageId: "m-reply", userMessageId: "m-user", conversationId: CONVERSATION_ID, sources: [], activitySummary: [] }],
    ]
      .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      .join("");
    return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: events });
  });
  await page.goto(`${base}${CHAT}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  return { context, page, sent };
}

async function openPicker(page, width) {
  if (width < 500) {
    await page.locator('button[aria-label="Add to message"]').first().click();
    await page.locator(".add-sheet__row", { hasText: "Model" }).click();
  } else {
    await page.locator(".model-trigger").first().click();
  }
  await page.locator(".model-modal").waitFor();
  await page.waitForTimeout(150);
}

for (const width of [1280, 375]) {
  test(`${width}px: Anthropic section lists Haiku 5.5, Sonnet 5.6 and Opus 5.5 without Fable, and Sonnet 5.6 can be chosen and sent`, { skip }, async () => {
    const { context, page, sent } = await openChat(width);
    try {
      await openPicker(page, width);
      const modal = page.locator(".model-modal");

      // Lumen stays in the VibhavGPT house section; Haiku 5.5, Sonnet 5.6 and Opus 5.5 are separate under Anthropic with no linking copy and no Fable.
      const houseSection = modal.locator('[data-section="house"]');
      const anthropicSection = modal.locator('[data-section="anthropic"]');
      assert.equal(await houseSection.locator('[data-model-option="lumen"]').count(), 1, "Lumen stays in house section");
      assert.equal(await houseSection.locator(".model-modal__option", { hasText: /Haiku|Anthropic/i }).count(), 0, "House section has no Haiku/Anthropic copy");
      assert.equal(await anthropicSection.locator(".model-modal__option", { hasText: /Lumen/i }).count(), 0, "Anthropic section has no Lumen copy");
      for (const name of ["Haiku 5.5", "Sonnet 5.6", "Opus 5.5"]) {
        assert.equal(await anthropicSection.locator(".model-modal__option", { hasText: name }).count(), 1, name);
      }
      assert.equal(await modal.locator(".model-modal__option", { hasText: "Fable" }).count(), 0, "Fable stays off the picker");
      const mark = modal.locator('img[src="/brand/providers/anthropic.png"]').first();
      assert.equal(await mark.count(), 1, "Anthropic local mark rendered");
      await page.waitForFunction(() => {
        const img = document.querySelector('.model-modal img[src="/brand/providers/anthropic.png"]');
        return Boolean(img && img.complete && img.naturalWidth > 0);
      });
      assert.equal(await mark.evaluate((img) => img.complete && img.naturalWidth > 0), true, "Anthropic mark loads");

      // Fable's reason is in "Why are some models not available?" (browser-retired-models-popup.test.js); it has no link of its own.
      assert.equal(await modal.getByText(/Fable/).count(), 0, "no separate Fable link");

      // Selecting Sonnet 5.6 sends claude-sonnet-5.6 to /api/chat/stream.
      await modal.locator('[data-model-option="claude-sonnet-5.6"]').click();
      await modal.waitFor({ state: "detached" });
      const composer = page.locator("textarea").first();
      await composer.fill("Hello Anthropic");
      await page.locator('button[aria-label="Send message"]').first().click();
      await page.waitForTimeout(300);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].model, "claude-sonnet-5.6");
    } finally {
      await context.close();
    }
  });
}
