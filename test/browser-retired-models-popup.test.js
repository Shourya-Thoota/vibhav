// "Why are some models not available?" in the model picker: the one link for every model not offered, its list, logos and keyboard behaviour.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { serve, systemBrowser, CONVERSATION_ID } from "../scripts/design-capture.mjs";
import { HOUSE_MODELS, THIRD_PARTY_MODELS, providerName } from "../frontend/src/model-marketplace.js";
import { retiredModelsFor } from "../frontend/src/model-marketplace.js";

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
      models: THIRD_PARTY_MODELS.filter((m) => m.provider === p && p !== "glm").map((m) => ({ id: m.id, name: m.name })),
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

// WCAG contrast of an element's text against the popup's own background, both read back from the browser as sRGB.
const contrastIn = (page, dialogSelector, textSelector) => page.evaluate(([dialog, text]) => {
  const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  const rgba = (color) => { context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data]; };
  const luminance = (rgb) => rgb.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const popup = document.querySelector(dialog);
  const background = rgba(getComputedStyle(popup).backgroundColor);
  const [high, low] = [luminance(rgba(getComputedStyle(popup.querySelector(text)).color)), luminance(background)].sort((a, b) => b - a);
  return { ratio: (high + 0.05) / (low + 0.05), opaque: background[3] === 255 };
}, [dialogSelector, textSelector]);

const LISTED = THIRD_PARTY_MODELS.filter((m) => m.provider !== "glm").map((m) => m.id);
const EXPECTED = retiredModelsFor([...HOUSE_MODELS.map((m) => m.id), ...LISTED]);

const insideDialog = (page) => page.evaluate(() => {
  const d = document.querySelector('[data-retired-dialog="true"]');
  return Boolean(d && d.contains(document.activeElement));
});

for (const width of [1280, 375]) {
  test(`${width}px: the retired-models popup lists each model with a logo and a reason, and manages keyboard focus`, { skip }, async () => {
    const { context, page } = await openChat(width);
    try {
      await openPicker(page, width);
      const modal = page.locator(".model-modal");
      assert.ok(EXPECTED.length >= 1);
      for (const id of LISTED) assert.equal(await modal.locator(`[data-model-option="${id}"]`).count(), 1, `${id} still offered`);
      assert.equal(await modal.locator('[data-model-option^="glm-"]').count(), 0, "GLM closed in this fixture");
      assert.equal(await modal.getByRole("button", { name: /^Why/ }).count(), 1, "one link, not a separate one for Fable");
      const trigger = modal.locator('[data-retired-why-trigger="true"]');
      assert.equal(await trigger.count(), 1);
      assert.equal((await trigger.innerText()).trim(), "Why are some models not available?");
      await trigger.focus();
      await page.keyboard.press("Enter");
      const dialog = page.locator('[data-retired-dialog="true"]');
      await dialog.waitFor({ state: "visible" });
      assert.equal(await dialog.getAttribute("role"), "dialog");
      assert.equal(await dialog.getAttribute("aria-modal"), "true");

      // Every entry: its name, a loaded logo and a non-empty reason, in the documented order.
      const items = dialog.locator("[data-retired-model]");
      assert.deepEqual(await items.evaluateAll((els) => els.map((el) => el.getAttribute("data-retired-model"))), EXPECTED.map((m) => m.id));
      await page.waitForFunction(() => [...document.querySelectorAll('[data-retired-dialog="true"] img')].every((img) => img.complete && img.naturalWidth > 0));
      for (const model of EXPECTED) {
        const item = dialog.locator(`[data-retired-model="${model.id}"]`);
        assert.equal((await item.locator(".model-modal__retired-name").innerText()).trim(), model.name, `${model.id}: name`);
        const reason = (await item.locator(".model-modal__retired-reason").innerText()).trim();
        assert.ok(reason.length > 0, `${model.id}: reason`);
        assert.equal(reason, model.reason);
        const logo = item.locator("img.model-brand");
        assert.equal(await logo.count(), 1, `${model.id}: logo`);
        assert.match(await logo.getAttribute("src"), /^\/brand\/providers\/(openai|gemini|zai|anthropic)\.png$/, `${model.id}: a local maker mark`);
        assert.equal(await logo.evaluate((img) => img.naturalWidth > 0), true, `${model.id}: logo loads`);
      }
      assert.match(await dialog.innerText(), /GLM 5\.3 Flash/);
      assert.deepEqual(await items.evaluateAll((els) => els.slice(0, 2).map((el) => el.getAttribute("data-retired-model"))), ["claude-fable-5.2", "claude-opus-5.6"], "Fable and Opus 5.6 come first");
      assert.match(await dialog.innerText(), /We value your privacy\. Fable isn’t available because it doesn’t support the zero data retention we require\./);
      assert.match(await dialog.innerText(), /We value your privacy\. Opus 5\.6 isn’t available because it doesn’t support the zero data retention we require\./);
      assert.match(await dialog.innerText(), /We value your privacy\. GLM 5\.3 isn’t available because it doesn’t support the zero data retention we require\./);
      assert.match(await dialog.innerText(), /Replaced by Gemini 4 Neon, a newer model\./);

      // Focus moves in, and Tab and Shift+Tab stay inside.
      assert.equal(await insideDialog(page), true, "focus moves into the popup on open");
      for (const key of ["Tab", "Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab"]) {
        await page.keyboard.press(key);
        assert.equal(await insideDialog(page), true, `${key} stays inside the popup`);
      }

      // Escape closes only this popup; the picker stays open and focus returns to the trigger.
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await modal.isVisible(), true, "the picker stays open");
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-retired-why-trigger")), "true", "focus returns to the trigger");

      // Close returns focus too, and a second Escape then closes the picker as before.
      await trigger.click();
      await dialog.waitFor({ state: "visible" });
      await dialog.locator('[data-retired-close="true"]').click();
      await dialog.waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-retired-why-trigger")), "true");
      await page.keyboard.press("Escape");
      await modal.waitFor({ state: "detached" });
    } finally {
      await context.close();
    }
  });
}

for (const theme of ["dark", "light"]) {
  test(`${theme}: the popup is readable`, { skip }, async () => {
    const { context, page } = await openChat(1280);
    try {
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      await openPicker(page, 1280);
      await page.locator('[data-retired-why-trigger="true"]').click();
      const dialog = '[data-retired-dialog="true"]';
      await page.locator(dialog).waitFor({ state: "visible" });
      for (const text of [".model-modal__why-title", ".model-modal__retired-name", ".model-modal__retired-reason", ".model-modal__why-close"]) {
        const { ratio, opaque } = await contrastIn(page, dialog, text);
        assert.ok(opaque, "a solid background");
        assert.ok(ratio >= 4.5, `${text}: contrast ${ratio.toFixed(2)}`);
      }
    } finally {
      await context.close();
    }
  });
}
