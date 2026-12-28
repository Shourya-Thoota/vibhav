// Flashcards and quizzes in a reply (frontend/src/components/InteractiveQuiz.jsx, InteractiveFlashcards.jsx), in a real browser against the
// built app and the design fixture's Study conversation. Needs `npm run build` in frontend/ first.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { STUDY_ID, serve, systemBrowser } from "../scripts/design-capture.mjs";

const skip = fs.existsSync(path.resolve("frontend/dist/index.html")) ? false : "frontend/dist is not built";
let browser; let server; let base;
test.before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath: systemBrowser() });
  server = serve({ signedIn: true, tier: "pro" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { await browser?.close(); server?.close(); });

const SIZES = [[1280, 800], [375, 667]];
async function open([width, height], reducedMotion = "no-preference") {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion, ...(width < 700 ? { isMobile: true, hasTouch: true } : {}) });
  const page = await context.newPage();
  await page.goto(`${base}/app/study?conversation=${STUDY_ID}`);
  await page.locator(".quiz__option").first().waitFor();
  return { context, page };
}

for (const size of SIZES) for (const reducedMotion of ["no-preference", "reduce"]) {
  test(`quiz, ${size.join("x")}, ${reducedMotion} motion: the answer's explanation and Next question come into view inside the card`, { skip }, async () => {
    const { context, page } = await open(size, reducedMotion);
    try {
      const card = page.locator(".quiz__card");
      const height = (await card.boundingBox()).height;
      // The conversation opens at its end; the quiz is brought to the middle, and left until nothing moves.
      await page.waitForTimeout(600);
      await card.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await page.waitForTimeout(300);
      const thread = await page.locator(".chat__scroll").evaluate((el) => el.scrollTop);
      await page.locator(".quiz__option").first().click();
      await page.waitForFunction(() => {
        const box = document.querySelector(".quiz__card").getBoundingClientRect();
        const next = document.querySelector(".quiz__feedback .btn--primary").getBoundingClientRect();
        const verdict = document.querySelector(".quiz__verdict").getBoundingClientRect();
        return verdict.top >= box.top - 1 && next.bottom <= box.bottom + 1;
      }, null, { timeout: 4000 });
      assert.equal((await card.boundingBox()).height, height, "the card keeps its size");
      assert.equal(await page.locator(".chat__scroll").evaluate((el) => el.scrollTop), thread, "the conversation did not move");
      await page.locator(".quiz__feedback .btn--primary").click();
      await page.getByText("Question 2 of 2").waitFor();
      assert.equal(await card.evaluate((el) => el.scrollTop), 0, "the next question starts at its top");
    } finally { await context.close(); }
  });
}

test("flashcards on a touch screen: after Know it, the next card's button is not left looking pressed", { skip }, async () => {
  const { context, page } = await open(SIZES[1]);
  try {
    const mark = page.locator('.flashcards__mark[data-tone="positive"]');
    const colour = () => mark.evaluate((el) => getComputedStyle(el).backgroundColor);
    await mark.scrollIntoViewIfNeeded();
    const before = await colour();
    await mark.tap();
    await page.getByText("Card 2 of 3").waitFor();
    await page.waitForTimeout(300);
    assert.equal(await colour(), before);
  } finally { await context.close(); }
});
