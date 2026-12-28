// A connector turn's outcome in Chat (2026-11-26), in a real browser against the built app and the design fixture's synthetic API. The
// stream is scripted: GitHub is read, then the turn ends in each way it can. Whatever the outcome, the composer leaves its busy state (no
// Stop response button left behind) and the person sees the right result: the reply, or a "Couldn't reply" banner whose words describe
// what actually happened, never that their own short message was too long.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { startFixture, sampleSkills } from "./support/extensions-fixture.js";
import { CONVERSATION_ID } from "../scripts/design-capture.mjs";

const exe = [process.env.BROWSER_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find((p) => p && fs.existsSync(p));
const skip = !exe ? "no system browser" : fs.existsSync(path.resolve("frontend/dist/index.html")) ? false : "frontend/dist is not built";
const CHAT = `/app/chat?conversation=${CONVERSATION_ID}`;
const TOO_LARGE = "The information gathered for this reply was more than one reply can hold, so it was stopped. Try a narrower request, for example a name, an owner or a smaller number of items.";
let browser; let fixture;
test.before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath: exe });
  fixture = await startFixture({ skills: sampleSkills() });
});
test.after(async () => { await browser?.close(); fixture?.close(); });

const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const reading = event("status", { phase: "connector_reading", service: "GitHub" }) + event("status", { phase: "connector_done", service: "GitHub" });

async function send(body, { width = 1280, height = 860 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, ...(width < 500 ? { isMobile: true, hasTouch: true } : {}) });
  await context.addInitScript(() => { localStorage.setItem("vibhavgpt-theme", "light"); localStorage.setItem("vibhavgpt-theme-chosen", "1"); localStorage.setItem("vibhavgpt-motion", "reduce"); });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error.message || error)));
  await page.route("**/api/chat/stream", (route) => route.fulfill({ status: 200, headers: { "Content-Type": "text/event-stream" }, body }));
  await page.goto(`${fixture.url}${CHAT}`, { waitUntil: "networkidle" });
  await page.locator(".composer__input").first().fill("@GitHub please list out all my repos");
  await page.locator(".composer__send").first().click();
  return { context, page, errors };
}
const notBusy = (page) => page.waitForFunction(() => !document.querySelector(".composer__send--stop"), null, { timeout: 15000 });

for (const [width, height] of [[1280, 860], [390, 844]]) {
  test(`${width}px: tool results too large: the banner says what happened, and the composer is usable again`, { skip }, async () => {
    const { context, page, errors } = await send(reading + event("error", { error: TOO_LARGE, code: "tool-results-too-large", status: 413, requestId: "req-fixture" }), { width, height });
    try {
      const banner = page.locator(".chat-banner");
      await banner.waitFor();
      await notBusy(page);
      assert.equal((await banner.locator(".ui-banner__title").innerText()).trim(), "Couldn't reply");
      const text = await banner.innerText();
      assert.match(text, /information gathered for this reply was more than one reply can hold/);
      assert.doesNotMatch(text, /split the request|needs more context/);
      assert.equal(await page.locator(".composer__send--stop").count(), 0, "no Stop response button left");
      await page.locator(".composer__input").first().fill("list my 20 most recent repositories");
      assert.equal(await page.locator(".composer__send").first().isEnabled(), true, "Send works again");
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test("a connector or model failure after reading also ends the busy state with its own words", { skip }, async () => {
  const { context, page, errors } = await send(reading + event("error", { error: "VibhavGPT couldn't finish this reply. Please try again.", code: "chat-request-failed", requestId: "req-fixture-2" }));
  try {
    await page.locator(".chat-banner").waitFor();
    await notBusy(page);
    assert.match(await page.locator(".chat-banner").innerText(), /couldn't finish this reply/);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test("a stream that ends without a final event (a dropped connection) does not leave the composer busy", { skip }, async () => {
  const { context, page, errors } = await send(reading);
  try {
    await notBusy(page);
    assert.equal(await page.locator(".composer__send--stop").count(), 0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
