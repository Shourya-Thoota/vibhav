// The onboarding survey's use-case step (2026-11-20), in a real browser against the built app and the design fixture's new account. In
// both themes: the header (mark left, step and Skip right) and one progress segment per step; ten tiles in 5 / 3 / 2 columns at
// 1280 / 820 / 375px with no sideways scroll down to 360px; tiles chosen by keyboard (Tab, Space, Enter) with aria-pressed and a visible
// selected state (tint, 2px border, check badge); a cap of three that says why; and finishing sends the answers with the existing
// PATCH /api/profile/onboarding contract, after which a reload does not ask again. Needs `npm run build` in frontend/ first.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "@playwright/test";
import { serve, systemBrowser } from "../scripts/design-capture.mjs";

const executablePath = systemBrowser();
const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;

let browser; let server; let base;
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  server = serve({ signedIn: true, emptyLibrary: true, images: false, onboarding: true });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.close(); });

// A new account in the fixture. `account` plays the server's side of the survey: what PATCH /api/profile/onboarding received, and
// what /api/me says afterwards.
async function open({ width, height, theme }) {
  const touch = width < 760;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" });
  await context.addInitScript((sky) => { localStorage.setItem("vibhavgpt-theme", sky); localStorage.setItem("vibhavgpt-theme-chosen", "1"); }, theme);
  const account = { patches: [], completed: false, answers: null };
  await context.route("**/api/profile/onboarding", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    account.patches.push({ method: route.request().method(), body });
    account.completed = body.completed === true;
    if (body.answers) { const { preferred_name: _name, onboarding_completed: _done, ...answers } = body.answers; account.answers = answers; }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ surveyCompleted: true, surveyCompletedAt: "2026-11-20T12:00:00.000Z", onboarding: account.answers }) });
  });
  await context.route("**/api/me", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    if (account.completed && data.user) data.user = { ...data.user, surveyCompleted: true, onboarding: account.answers };
    await route.fulfill({ response, json: data });
  });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${base}/app`, { waitUntil: "networkidle" });
  await page.locator(".survey").waitFor({ timeout: 20000 });
  return { context, page, account, problems };
}

async function toUseStep(page) {
  for (let i = 0; i < 2; i++) { await page.locator(".survey__cta").click(); await page.waitForTimeout(150); }
  await page.locator(".survey-tiles").waitFor();
}

for (const theme of ["light", "dark"]) {
  test(`${theme}: the header, the segmented progress and the ten tiles in 5 / 3 / 2 columns, with nothing past the edge down to 360px`, { skip }, async () => {
    for (const [width, height, columns] of [[1280, 800, 5], [820, 1180, 3], [375, 667, 2], [360, 640, 2]]) {
      const { context, page, problems } = await open({ width, height, theme });
      try {
        const head = await page.evaluate(() => {
          const bar = document.querySelector(".survey__bar").getBoundingClientRect();
          const brand = document.querySelector(".survey__brand").getBoundingClientRect();
          const meta = document.querySelector(".survey__meta").getBoundingClientRect();
          return { brandLeft: brand.left - bar.left, metaRight: bar.right - meta.right, mark: document.querySelector(".survey__brand img")?.getAttribute("src"), segments: [...document.querySelectorAll(".survey__steps span")].map((s) => s.dataset.state) };
        });
        assert.ok(head.brandLeft < 30 && head.metaRight < 30, `${width}: the mark on the left, step and Skip on the right`);
        assert.equal(head.mark, "/brand/vibhavgpt-icon-64.png", "the mark is this site's own file");
        assert.deepEqual(head.segments, ["current", "next", "next", "next", "next", "next", "next", "next", "next"]);
        await toUseStep(page);
        assert.equal(await page.locator("h1").textContent(), "What will you use VibhavOS for?");
        assert.equal(await page.locator(".survey__subline").textContent(), "Pick up to 3. We'll set things up around them.");
        assert.deepEqual(await page.locator(".survey__steps span").evaluateAll((els) => els.map((s) => s.dataset.state)), ["done", "done", "current", "next", "next", "next", "next", "next", "next"]);
        const grid = await page.evaluate(() => {
          const tiles = [...document.querySelectorAll(".survey-tile")];
          const tops = new Set(tiles.map((t) => Math.round(t.getBoundingClientRect().top)));
          const firstRow = tiles.filter((t) => Math.round(t.getBoundingClientRect().top) === Math.min(...tops)).length;
          return { count: tiles.length, firstRow, overflowX: document.documentElement.scrollWidth - innerWidth, svgs: tiles.filter((t) => t.querySelector("svg.survey-tile__svg")).length, external: tiles.flatMap((t) => [...t.querySelectorAll("img, image, use")]).length };
        });
        assert.equal(grid.count, 10);
        assert.equal(grid.firstRow, columns, `${width}px: ${columns} across`);
        assert.equal(grid.overflowX, 0, `${width}px: no sideways scroll`);
        assert.equal(grid.svgs, 10, "every tile has its own inline mark");
        assert.equal(grid.external, 0, "no image request or external symbol in a tile");
        assert.deepEqual(problems, []);
      } finally { await context.close(); }
    }
  });

  test(`${theme}: tiles by keyboard, the selected state, a cap of three that says why, and the answers saved with the same PATCH`, { skip }, async () => {
    const { context, page, account } = await open({ width: 1280, height: 800, theme });
    try {
      await toUseStep(page);
      // Keyboard: Tab to the first tile, Space chooses it; Tab on, Enter chooses the next.
      // Reached by real Tab presses (a scripted focus is not keyboard focus, and shows no ring).
      let tabs = 0;
      while (!(await page.locator(".survey-tile").first().evaluate((el) => el === document.activeElement)) && tabs < 25) { await page.keyboard.press("Tab"); tabs += 1; }
      assert.ok(tabs < 25, "Tab reaches the first tile");
      assert.notEqual(await page.locator(".survey-tile").first().evaluate((el) => getComputedStyle(el).outlineStyle), "none", "a visible focus ring");
      await page.keyboard.press("Space");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await page.locator('.survey-tile[data-value="images"]').focus();
      await page.keyboard.press("Space");
      const pressed = await page.locator('.survey-tile[aria-pressed="true"]').evaluateAll((els) => els.map((el) => el.dataset.value));
      assert.deepEqual(pressed, ["study", "code", "images"]);
      assert.equal(await page.locator("h1").textContent(), "What will you use VibhavOS for?", "Enter on a tile chose it, and did not move on");
      const look = await page.evaluate(() => {
        const on = document.querySelector('.survey-tile[aria-pressed="true"]'); const off = document.querySelector('.survey-tile[aria-pressed="false"]');
        const so = getComputedStyle(on); const sf = getComputedStyle(off); const badge = getComputedStyle(on.querySelector(".survey-tile__check"));
        const offBadge = getComputedStyle(off.querySelector(".survey-tile__check"));
        return { border: so.borderTopWidth, offBorder: sf.borderTopWidth, bg: so.backgroundColor, offBg: sf.backgroundColor, badge: badge.opacity, offBadge: offBadge.opacity, badgeRadius: badge.borderTopLeftRadius, badgeRight: on.getBoundingClientRect().right - on.querySelector(".survey-tile__check").getBoundingClientRect().right, blocked: off.getAttribute("aria-disabled") };
      });
      assert.equal(look.border, "2px", "a 2px border when chosen");
      assert.notEqual(look.bg, look.offBg, "a tinted fill when chosen");
      assert.equal(look.badge, "1"); assert.equal(look.offBadge, "0");
      assert.equal(look.badgeRadius, "50%", "the check badge is round");
      assert.ok(look.badgeRight < 16, "in the top right corner");
      assert.equal(look.blocked, "true", "at three, the others read as unavailable");
      assert.match(await page.locator(".survey-tiles__status").textContent(), /3 of 3 chosen/);
      // A fourth: refused, with the reason read out.
      await page.locator('.survey-tile[data-value="docs"]').focus();
      await page.keyboard.press("Space");
      assert.equal(await page.locator('.survey-tile[data-value="docs"]').getAttribute("aria-pressed"), "false");
      assert.equal(await page.locator(".survey-tiles__status").textContent(), "You can pick up to 3. Unselect one to choose Docs & sheets.");
      assert.equal(await page.locator(".survey-tiles__status").getAttribute("aria-live"), "polite");
      // Unchoose one, and the fourth can be chosen.
      await page.locator('.survey-tile[data-value="code"]').click();
      await page.locator('.survey-tile[data-value="docs"]').click();
      assert.deepEqual(await page.locator('.survey-tile[aria-pressed="true"]').evaluateAll((els) => els.map((el) => el.dataset.value)), ["study", "images", "docs"]);
      // Through the rest of the survey to the end.
      for (let i = 0; i < 10 && await page.locator(".survey").count(); i++) { await page.locator(".survey__cta").click(); await page.waitForTimeout(200); }
      await page.locator(".survey").waitFor({ state: "detached", timeout: 10000 });
      assert.equal(account.patches.length, 1, "one save");
      const { method, body } = account.patches[0];
      assert.equal(method, "PATCH");
      assert.equal(body.completed, true);
      assert.deepEqual(body.answers.role, ["study", "images", "docs"], "the picks, in the order chosen, in the same role field");
      assert.deepEqual(Object.keys(body).sort(), ["answers", "completed"], "the request has the same shape as before");
      // A reload: the account says it is done, so the survey does not come back.
      await page.reload({ waitUntil: "networkidle" });
      await page.locator(".opening__title, .composer").first().waitFor({ timeout: 20000 });
      assert.equal(await page.locator(".survey").count(), 0, "no second survey after reload");
    } finally { await context.close(); }
  });
}

test("reduced motion: the tiles and steps change state without transitions", { skip }, async () => {
  const { context, page } = await open({ width: 1280, height: 800, theme: "light" });
  try {
    await toUseStep(page);
    const durations = await page.evaluate(() => [getComputedStyle(document.querySelector(".survey-tile")).transitionDuration, getComputedStyle(document.querySelector(".survey-tile__check")).transitionDuration, getComputedStyle(document.querySelector(".survey__steps span")).transitionDuration]);
    // 0s from the survey's own rule, or the app's global reduced-motion floor of 0.01ms (1e-05s).
    for (const value of durations) assert.match(value, /^(0s|1e-05s)(, (0s|1e-05s))*$/, `no transition (${value})`);
  } finally { await context.close(); }
});
