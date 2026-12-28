// A Max fixture restores retired Sol and Astra conversations. Earlier replies keep
// their name. Only the successor and a supported effort reach the stubbed send.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { serve, systemBrowser, CONVERSATION_ID } from "../scripts/design-capture.mjs";
import { HOUSE_MODELS, THIRD_PARTY_MODELS, providerName } from "../frontend/src/model-marketplace.js";

const skip = fs.existsSync(path.resolve("frontend/dist/index.html")) ? false : "frontend/dist is not built";
const LINEUP = {
  models: [], groups: [], userPlan: "max",
  lineup: {
    house: HOUSE_MODELS.map((m) => ({ id: m.id, name: m.name, house: true })),
    providers: ["glm", "gpt-6"].map((provider) => ({ id: provider, name: providerName(provider), models: THIRD_PARTY_MODELS.filter((m) => m.provider === provider).map((m) => ({ id: m.id, name: m.name })) })),
  },
};

let browser; let server; let base;
test.before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath: systemBrowser() });
  server = serve({ signedIn: true, onboarding: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { await browser?.close(); server?.close(); });

for (const [width, oldId, oldName, id, name] of [
  [1280, "gpt-6-sol", "GPT-6 Sol", "gpt-6.2-sol", "GPT-6.2 Sol"],
  [375, "gpt-6-sol", "GPT-6 Sol", "gpt-6.2-sol", "GPT-6.2 Sol"],
  [1280, "gpt-6.2-astra", "GPT-6.2 Astra", "gpt-6.3-astra", "GPT-6.3 Astra"],
  [375, "gpt-6-astra", "GPT-6 Astra", "gpt-6.3-astra", "GPT-6.3 Astra"],
]) {
  test(`${width}px: a ${oldName} conversation opens on ${name} with a notice, Low for a remembered none, and the old reply keeps its name`, { skip }, async () => {
    const context = await browser.newContext({ viewport: { width, height: 860 }, reducedMotion: "reduce", ...(width < 500 ? { isMobile: true, hasTouch: true } : {}) });
    await context.addInitScript(key => {
      const older = key === "gpt-6.2-astra" ? { "gpt-6-astra": "high" } : {};
      localStorage.setItem("vibhavgpt-marketplace-thinking", JSON.stringify({ ...older, [key]: "none" }));
    }, oldId);
    const page = await context.newPage();
    const sent = [];
    await page.route("**/api/models/catalog", (route) => route.fulfill({ json: LINEUP }));
    await page.route("**/api/billing/subscription", (route) => route.fulfill({ json: { subscription: { tier: "max", status: "active", billingSource: "stripe", currentPeriodEndsAt: "2026-12-15T00:00:00.000Z", cancelAtPeriodEnd: false }, maxAvailable: true } }));
    const usageReplies = [];
    await page.route("**/api/usage", (route) => {
      const reply = (async () => { const response = await route.fetch(); await route.fulfill({ response, json: { ...(await response.json()), tier: "max" } }); })();
      usageReplies.push(reply);
      return reply;
    });
    await page.route((url) => url.pathname === `/api/chat/conversations/${CONVERSATION_ID}`, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      route.fulfill({ response, json: { ...body, conversation: { ...body.conversation, model: oldId }, history: [
        { id: "u1", role: "user", content: "Plan my week", createdAt: "2026-11-14T10:00:00.000Z" },
        { id: "a1", role: "assistant", content: "Here is a plan for your week.", model: oldId, createdAt: "2026-11-14T10:00:05.000Z" },
      ], hasMore: false, nextCursor: null } });
    });
    await page.route("**/api/chat/stream", (route) => { sent.push(route.request().postDataJSON()); route.fulfill({ status: 503, json: { error: "Stubbed: nothing is sent to a model." } }); });
    await page.goto(`${base}/app/chat?conversation=${CONVERSATION_ID}`, { waitUntil: "networkidle" });

    const notice = `${oldName} is now ${name}.`;
    const banner = page.locator(".ui-banner", { hasText: notice });
    await banner.waitFor({ timeout: 15000 });
    assert.ok((await banner.innerText()).includes(`Your next message uses ${name}. Earlier replies keep the name of the model that wrote them.`));
    assert.equal(await page.locator(".turn__byline").last().innerText(), oldName);
    if (width >= 500) {
      assert.equal(await page.locator(".model-trigger").first().innerText(), name);
      assert.match(await page.locator(".composer__level").first().innerText(), /Low/, "a remembered none becomes Low");
    }
    const box = page.locator("textarea").first();
    await box.fill("Next step?");
    // When a send ends, the app reads the usage once more. Closing the page while that stubbed reply is being made would fail the file.
    const usageAfterSend = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/usage");
    const stream = page.waitForResponse("**/api/chat/stream");
    await box.press("Enter");
    await stream;
    assert.equal(sent[0]?.model, id);
    assert.equal(sent[0]?.thinkingLevel, "low", "with Low, never the unsupported none");
    await (await usageAfterSend).finished();
    await Promise.all(usageReplies);
    assert.equal(sent.length, 1, "a failed send never silently switches models");
    await context.close();
  });
}
