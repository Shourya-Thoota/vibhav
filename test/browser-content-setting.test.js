// The NSFW setting in Settings > Personalization (2026-11-24; named NSFW and moved from Media on 2026-11-26), in a real browser against the built app and the shared design fixture (a
// fictitious account). Off by default; switched by pointer, keyboard and touch; it says what changes and what always stays blocked; and the
// choice is sent to the server, which is what enforces it (test/content-safety.test.js). The stored setting and the API keep their names
// (account_preferences.mature_content, matureContent). Needs `npm run build` in frontend/ first.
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
  server = serve({ signedIn: true, emptyLibrary: true, images: false, onboarding: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.close(); });

async function open({ width, height }) {
  const touch = width < 760;
  const context = await browser.newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  // The account's preferences, held here as the server would hold them.
  const state = { matureContent: false, patches: [] };
  await page.route("**/api/me/preferences", async (route) => {
    const request = route.request();
    if (request.method() === "PATCH") {
      const body = JSON.parse(request.postData() || "{}");
      state.patches.push(body);
      if ("matureContent" in body) state.matureContent = body.matureContent === true;
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ preferences: { accent: null, sidebarHidden: [], imageWatermark: { enabled: true, locked: true }, matureContent: { enabled: state.matureContent } } }) });
  });
  await page.goto(`${base}/app/settings/personalization`, { waitUntil: "networkidle" });
  await page.locator("#nsfw-content").waitFor({ timeout: 20000 });
  return { context, page, problems, state };
}

for (const [width, height] of [[1280, 800], [390, 844]]) {
  test(`${width}x${height}: NSFW is in Personalization, off by default, says what changes and what stays blocked, and switches by ${width < 760 ? "touch" : "pointer"} and keyboard`, { skip }, async () => {
    const { context, page, problems, state } = await open({ width, height });
    try {
      const card = page.locator("#nsfw-content");
      // Since the 2026-12 polish, an off/on choice is one switch (components/ui/switch.jsx), not an Off | On pair.
      const sw = card.getByRole("switch", { name: "NSFW content in replies" });
      await assert.doesNotReject(sw.waitFor({ state: "attached" }));
      assert.match(await card.innerText(), /^NSFW$/m, "named NSFW");
      assert.doesNotMatch(await card.innerText(), /Mature content/, "the old name is gone");
      // Not in Media any more.
      assert.equal(await page.locator("#image-watermark").count(), 0);
      assert.equal(await sw.isChecked(), false, "off by default");
      assert.match(await card.innerText(), /Off: profanity is masked, and explicit sexual content and graphic violence are not shown\. Hateful or abusive content and slurs are always blocked\./);
      assert.match(await card.innerText(), /Detection is careful but not perfect\./);
      assert.doesNotMatch(await card.innerText(), /uncensored|100%|completely safe/i);
      // The switch's hit area is at least 44 px on a phone and fits the screen.
      const target = card.locator("label.ui-switch", { has: page.getByRole("switch", { name: "NSFW content in replies" }) });
      const box = await target.boundingBox();
      if (width < 760) assert.ok(box.height >= 44 && box.width >= 44, `touch target ${box.width}x${box.height}px`);
      assert.ok(box.x + box.width <= width, "fits the screen");
      if (width < 760) await target.tap(); else await target.click();
      await page.waitForFunction(() => document.querySelector("#nsfw-content input[role=switch]")?.checked === true);
      assert.deepEqual(state.patches.at(-1), { matureContent: true }, "the choice is sent to the server");
      assert.match(await card.innerText(), /On: replies may include profanity and descriptive violence\. Explicit sexual content, hateful or abusive content, slurs, and anything involving minors stay blocked\./);
      // Keyboard: Space toggles it back once the save has finished (the switch is disabled while it saves).
      await page.waitForFunction(() => !document.querySelector("#nsfw-content input[role=switch]")?.disabled);
      await sw.press("Space");
      await page.waitForFunction(() => document.querySelector("#nsfw-content input[role=switch]")?.checked === false);
      assert.deepEqual(state.patches.at(-1), { matureContent: false });
      // A reload reads it back from the account.
      await page.reload({ waitUntil: "networkidle" });
      await page.locator("#nsfw-content").waitFor();
      assert.equal(await page.locator("#nsfw-content input[role=switch]").isChecked(), false);
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(sideways <= 0, `no sideways overflow (${sideways})`);
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });
}

test("Media no longer holds the NSFW setting, and every off/on choice in Settings is one switch", { skip }, async () => {
  const { context, page, problems } = await open({ width: 1280, height: 800 });
  try {
    await page.goto(`${base}/app/settings/media`, { waitUntil: "networkidle" });
    await page.locator("#image-watermark").waitFor({ timeout: 20000 });
    assert.equal(await page.locator("#nsfw-content, #mature-content").count(), 0, "not in Media");
    assert.equal(await page.locator("#image-watermark").getByRole("switch").count(), 1, "the watermark is one switch");
    await page.goto(`${base}/app/settings/personalization`, { waitUntil: "networkidle" });
    await page.locator("#memory-settings [role=switch]").first().waitFor({ state: "attached", timeout: 20000 });
    for (const root of ["#memory-settings", "#nsfw-content"]) {
      assert.equal(await page.locator(`${root} [role=radiogroup]`).count(), 0, `${root} has no Off | On pair left`);
      assert.ok(await page.locator(`${root} [role=switch]`).count() >= 1, `${root} uses a switch`);
    }
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`${width}x${height}: every Settings page spaces its groups the same, with room to breathe`, { skip }, async () => {
    const { context, page, problems } = await open({ width, height });
    try {
      for (const section of ["general", "appearance", "personalization"]) {
        await page.goto(`${base}/app/settings/${section}`, { waitUntil: "networkidle" });
        await page.locator(".settings-group").first().waitFor({ timeout: 20000 });
        const gaps = await page.evaluate(() => {
          const groups = [...document.querySelectorAll(".settings-group")].filter((g) => g.offsetParent);
          return groups.slice(1).map((g, i) => Math.round(g.getBoundingClientRect().top - groups[i].getBoundingClientRect().bottom));
        });
        assert.ok(gaps.length >= 2, `${section}: groups found (${gaps})`);
        assert.equal(new Set(gaps).size, 1, `${section}: one gap between every pair of groups (${gaps})`);
        assert.ok(gaps[0] >= 32, `${section}: at least 32px between groups (${gaps[0]})`);
      }
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });
}
