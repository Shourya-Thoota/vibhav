/**
 * "Frequently asked questions" in a real browser (2026-11-26): on a static page (Sources) and a React page (Pricing), every answer is hidden on
 * first render, a click opens it and another closes it, aria-expanded follows, Enter and Space work from the keyboard, several answers can
 * be open at once, and each question is at least 44px tall at 390px. Runs against frontend/dist (npm run build --prefix frontend).
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { serve, systemBrowser } from "../scripts/design-capture.mjs";

const dist = path.resolve("frontend/dist");
const executablePath = systemBrowser();
const skip = !fs.existsSync(path.join(dist, "index.html")) ? "frontend/dist is not built" : !executablePath ? "no Chrome or Edge installed" : false;
let browser; let server; let base;

before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  server = serve({});
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.close(); });

async function open(route, width = 1440) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(base + route, { waitUntil: "load" });
  await page.locator(".public-faq__question").first().waitFor({ timeout: 20000 });
  return { context, page, errors };
}
// Shown means it takes room and is visible; hidden means neither (the text is still in the DOM).
const answerState = (page) => page.locator(".public-faq__answer").evaluateAll((nodes) => nodes.map((node) => ({
  shown: node.getBoundingClientRect().height > 4 && getComputedStyle(node).visibility === "visible",
  text: node.textContent.trim().length > 0,
})));

for (const route of ["/sources", "/pricing"]) {
  test(`${route}: every answer starts hidden but present; a click opens it, another closes it; aria-expanded follows; several can be open`, { skip }, async () => {
    const { context, page, errors } = await open(route);
    const questions = page.locator(".public-faq__question");
    const count = await questions.count();
    assert.ok(count >= 3, `${count} questions`);
    const first = await answerState(page);
    assert.equal(first.length, count);
    assert.ok(first.every((answer) => !answer.shown), "nothing is open on first render");
    assert.ok(first.every((answer) => answer.text), "every answer's text is in the page");
    assert.deepEqual(await questions.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-expanded"))), Array(count).fill("false"));
    // Wiring: each button controls its own region, which is labelled by it.
    for (let i = 0; i < count; i += 1) {
      const button = questions.nth(i);
      const region = page.locator(`#${await button.getAttribute("aria-controls")}`);
      assert.equal(await region.getAttribute("role"), "region");
      assert.equal(await region.getAttribute("aria-labelledby"), await button.getAttribute("id"));
    }
    await questions.nth(0).click();
    assert.equal(await questions.nth(0).getAttribute("aria-expanded"), "true");
    assert.deepEqual((await answerState(page)).map((answer) => answer.shown), [true, ...Array(count - 1).fill(false)]);
    await questions.nth(1).click();
    assert.deepEqual((await answerState(page)).map((answer) => answer.shown).slice(0, 2), [true, true], "several open at once");
    await questions.nth(0).click();
    assert.equal(await questions.nth(0).getAttribute("aria-expanded"), "false");
    assert.deepEqual((await answerState(page)).map((answer) => answer.shown).slice(0, 2), [false, true], "a second click closes only that one");
    assert.deepEqual(errors, []);
    await context.close();
  });

  test(`${route}: the keyboard opens and closes a question with Enter and Space, with a visible focus ring`, { skip }, async () => {
    const { context, page } = await open(route);
    const question = page.locator(".public-faq__question").nth(2);
    await question.focus();
    const ring = await question.evaluate((node) => getComputedStyle(node).outlineStyle);
    assert.equal(ring, "solid", "a focus ring");
    await page.keyboard.press("Enter");
    assert.equal(await question.getAttribute("aria-expanded"), "true");
    assert.equal((await answerState(page))[2].shown, true);
    await page.keyboard.press("Space");
    assert.equal(await question.getAttribute("aria-expanded"), "false");
    assert.equal((await answerState(page))[2].shown, false);
    await context.close();
  });

  test(`${route}: at 390px every question is at least 44px tall and nothing scrolls sideways`, { skip }, async () => {
    const { context, page } = await open(route, 390);
    const heights = await page.locator(".public-faq__question").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
    for (const height of heights) assert.ok(height >= 44, `${height}px`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    await context.close();
  });
}
