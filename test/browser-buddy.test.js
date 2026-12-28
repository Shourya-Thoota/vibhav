// The VibhavGPT Buddy (frontend/src/buddy), in a real browser against the built app and the design fixture. The fixture has no
// preferences API, so each test answers /api/me/preferences itself: a saved buddy comes back on load, and a PATCH is echoed the way the
// server merges it. Covers the signed-in home (centred above the greeting, a button named after the buddy, no layout shift, no
// overflow, the composer on screen, the saved shape and colour, nothing at all when it is off), the motion (blinks, eyes follow the
// pointer by 2.5 units at most, look down at a focused composer) and reduced motion (completely still), Settings > Appearance (a change
// is saved to the account and survives a reload; Hide removes it from home), and the public homepage's default buddy.
// Also: the welcome survey's buddy step (customising and opting out are saved as only what changed; an untouched step writes nothing, even
// when the account's buddy arrives late; a failed read still saves only what was changed), failed saves (the buddy goes back and says
// so), overlapping saves (a slow earlier answer never undoes a later change), and the saved buddy restored from this device's copy before
// the account answers. Needs `npm run build`.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "@playwright/test";
import { serve, systemBrowser } from "../scripts/design-capture.mjs";
import { DEFAULT_BUDDY, normalizeBuddy, validateBuddyChange } from "../frontend/src/buddy/buddy-model.js";

const executablePath = systemBrowser();
const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;

let browser; let server; let base; let surveyServer; let surveyBase;
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  server = serve({ signedIn: true, emptyLibrary: true, images: false, onboarding: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  // The same fixture with the welcome survey not yet done.
  surveyServer = serve({ signedIn: true, emptyLibrary: true, images: false, onboarding: true });
  await new Promise((resolve) => surveyServer.listen(0, "127.0.0.1", resolve));
  surveyBase = `http://127.0.0.1:${surveyServer.address().port}`;
});
after(async () => { await browser?.close(); server?.close(); surveyServer?.close(); });

// A stand-in account: `store.buddy` is what the server holds, and every PATCH is checked and merged as src/profile/preferences.js does.
// `account` shapes how it answers: getDelay holds every read back (ms), and store.answered counts the reads answered so far; getFails answers reads with a server error; patchFails
// answers the next N buddy saves with a server error (nothing saved); patchDelays holds back the answer to the Nth save (0-based), which
// is applied the moment it arrives, the way the database applies it, and answers with the record as it was then; processDelays holds
// the Nth save back before it is applied (a slow server: a later request could be applied first if it were allowed to overlap);
// failAt answers the Nth save with a server error after its processDelays. store.peak is the most buddy saves ever in flight at once.
async function withAccount(context, saved, { getDelay = 0, getFails = false, patchFails = 0, patchDelays = {}, processDelays = {}, failAt = [] } = {}) {
  const store = { buddy: saved === undefined ? null : saved, patches: [], reads: 0, answered: 0, open: 0, peak: 0 };
  const respond = (route, buddy, status = 200) => route.fulfill(status === 200
    // The rest of the account's preferences as a new account has them, so the other settings on the page load as usual.
    ? { json: { preferences: { accent: null, sidebarHidden: [], imageWatermark: { enabled: true, locked: true }, matureContent: { enabled: false }, imageContext: { enabled: true }, buddy } } }
    : { status, json: { error: "The server had a problem. Try again.", code: "server_error" } });
  let patchFailuresLeft = patchFails;
  await context.route("**/api/me/preferences", async (route) => {
    const request = route.request();
    if (request.method() === "PATCH") {
      const body = JSON.parse(request.postData() || "{}");
      const index = store.patches.length;
      store.patches.push(body);
      if (!("buddy" in body)) return respond(route, normalizeBuddy(store.buddy));
      store.open += 1;
      store.peak = Math.max(store.peak, store.open);
      try {
        if (processDelays[index]) await new Promise((resolve) => setTimeout(resolve, processDelays[index]));
        if (failAt.includes(index)) return await respond(route, null, 500);
        if (patchFailuresLeft > 0) { patchFailuresLeft -= 1; return await respond(route, null, 500); }
        const checked = validateBuddyChange(body.buddy);
        if (!checked.ok) return await route.fulfill({ status: 400, json: { code: checked.code, error: checked.error } });
        store.buddy = normalizeBuddy({ ...normalizeBuddy(store.buddy), ...checked.change });
        const answer = normalizeBuddy(store.buddy);
        if (patchDelays[index]) await new Promise((resolve) => setTimeout(resolve, patchDelays[index]));
        return await respond(route, answer);
      } finally {
        store.open -= 1;
      }
    }
    store.reads += 1;
    if (getFails) return respond(route, null, 500);
    if (getDelay) await new Promise((resolve) => setTimeout(resolve, getDelay));
    store.answered += 1;
    return respond(route, normalizeBuddy(store.buddy));
  });
  return store;
}
const buddyPatches = (store) => store.patches.filter((body) => "buddy" in body).map((body) => body.buddy);

async function open(route, { width = 1280, height = 800, theme = "light", reducedMotion = "no-preference", saved, account, at = base, waitUntil = "networkidle", cache } = {}) {
  const touch = width < 760;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion, isMobile: touch, hasTouch: touch });
  const store = await withAccount(context, saved, account);
  await context.addInitScript(({ sky, cached }) => {
    localStorage.setItem("vibhavgpt-theme", sky); localStorage.setItem("vibhavgpt-theme-chosen", "1");
    if (cached && !sessionStorage.getItem("buddy-cache-set")) { localStorage.setItem("vibhavgpt-buddy:usr_design_sample", JSON.stringify(cached)); sessionStorage.setItem("buddy-cache-set", "1"); }
    window.__shift = 0;
    try { new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.__shift += e.value; }).observe({ type: "layout-shift", buffered: true }); } catch {}
  }, { sky: theme, cached: cache ?? null });
  const page = await context.newPage();
  const problems = []; const external = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("request", (request) => { if (!request.url().startsWith(at) && !request.url().startsWith("data:")) external.push(request.url()); });
  await page.goto(`${at}${route}`, { waitUntil });
  return { context, page, problems, external, store };
}
const home = async (options) => {
  const opened = await open("/app/chat", options);
  await opened.page.locator(".opening__title").waitFor({ timeout: 20000 });
  return opened;
};
const look = (page) => page.locator(".buddy-home .buddy").evaluate((el) => ({ x: parseFloat(el.style.getPropertyValue("--buddy-look-x")) || 0, y: parseFloat(el.style.getPropertyValue("--buddy-look-y")) || 0 }));

for (const theme of ["light", "dark"]) for (const [width, height] of [[1280, 800], [375, 667]]) {
  test(`${width}x${height}, ${theme}: the buddy sits centred above the greeting, named, with no layout shift, no overflow and the composer on screen`, { skip }, async () => {
    const { context, page, problems, external } = await home({ width, height, theme });
    try {
      await page.waitForTimeout(800);
      const m = await page.evaluate(() => {
        const buddy = document.querySelector(".buddy-home .buddy"); const svg = buddy.querySelector("svg");
        const title = document.querySelector(".opening__title"); const composer = document.querySelector(".composer");
        const b = buddy.getBoundingClientRect(); const t = title.getBoundingClientRect(); const c = composer.getBoundingClientRect();
        const range = document.createRange(); range.selectNodeContents(title); const text = range.getBoundingClientRect();
        return {
          tag: buddy.tagName, label: buddy.getAttribute("aria-label"), svgHidden: svg.getAttribute("aria-hidden"), shape: buddy.dataset.shape,
          gap: t.top - b.bottom, centre: Math.abs((b.left + b.width / 2) - (text.left + text.width / 2)), size: Math.round(b.width),
          composerBottom: c.bottom, composerTop: c.top, buddyBottom: b.bottom, view: innerHeight, overflowX: document.documentElement.scrollWidth - innerWidth,
          shift: window.__shift, images: buddy.querySelectorAll("img, image, use, foreignObject").length,
          eyes: buddy.querySelectorAll(".buddy__eye").length,
        };
      });
      assert.equal(m.tag, "BUTTON");
      assert.equal(m.label, DEFAULT_BUDDY.name, "named after the buddy");
      assert.equal(m.svgHidden, "true");
      assert.equal(m.shape, DEFAULT_BUDDY.shape);
      assert.equal(m.eyes, 2);
      assert.ok(m.gap >= 4 && m.gap <= 24, `${m.gap.toFixed(1)}px above the greeting`);
      assert.ok(m.centre <= 2, `centred on the greeting (${m.centre.toFixed(1)}px off)`);
      assert.equal(m.size, width >= 760 ? 64 : 56);
      assert.ok(m.composerBottom <= m.view + 0.5, "the composer is whole on screen");
      assert.ok(m.buddyBottom <= m.composerTop, "and the buddy does not overlap it");
      assert.equal(m.overflowX, 0, "no sideways scroll");
      assert.ok(m.shift < 0.01, `layout shift ${m.shift}`);
      assert.equal(m.images, 0, "drawn inline: no image or external symbol");
      assert.deepEqual(external, [], "no request leaves the site");
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });
}

test("the account's saved buddy is the one on home, and a buddy that is off leaves nothing behind", { skip }, async () => {
  let opened = await home({ saved: { v: 1, enabled: true, name: "Pebble", shape: "bean", color: "#f26d3d" } });
  try {
    const buddy = opened.page.locator(".buddy-home .buddy");
    await assert.doesNotReject(buddy.waitFor());
    assert.equal(await buddy.getAttribute("aria-label"), "Pebble");
    assert.equal(await buddy.getAttribute("data-shape"), "bean");
    const stop = await buddy.locator("radialGradient stop").nth(1).getAttribute("stop-color");
    assert.equal(stop, "#f26d3d");
  } finally { await opened.context.close(); }

  opened = await home({ saved: { v: 1, enabled: false, name: "Pebble", shape: "bean", color: "#f26d3d" } });
  try {
    await opened.page.waitForTimeout(500);
    assert.equal(await opened.page.locator("[data-buddy-surface], .buddy").count(), 0, "off: no buddy and no empty slot");
    const composer = await opened.page.locator(".composer").boundingBox();
    assert.ok(composer.y + composer.height <= 800.5);
  } finally { await opened.context.close(); }
});

test("with motion: blinks, follows the pointer by 2.5 units at most and comes back, looks down at a focused composer", { skip }, async () => {
  const { context, page } = await home();
  try {
    const blinked = await page.evaluate(() => new Promise((resolve) => {
      const el = document.querySelector(".buddy-home .buddy");
      const observer = new MutationObserver(() => { if (el.hasAttribute("data-blink")) { observer.disconnect(); resolve(true); } });
      observer.observe(el, { attributes: true, attributeFilter: ["data-blink"] });
      setTimeout(() => { observer.disconnect(); resolve(false); }, 7500);
    }));
    assert.ok(blinked, "a blink within 7.5 seconds");
    const box = await page.locator(".buddy-home .buddy").boundingBox();
    await page.mouse.move(box.x + box.width / 2 + 400, box.y + box.height / 2, { steps: 4 });
    await page.waitForTimeout(250);
    let eyes = await look(page);
    assert.ok(eyes.x > 1.5 && eyes.x <= 2.5 + 1e-6 && Math.abs(eyes.y) < 0.5, `looks right, within the face (${JSON.stringify(eyes)})`);
    await page.mouse.move(box.x - 300, box.y + 400, { steps: 4 });
    await page.waitForTimeout(250);
    eyes = await look(page);
    assert.ok(Math.hypot(eyes.x, eyes.y) <= 2.5 + 1e-6 && eyes.x < 0 && eyes.y > 0, `down and left, capped (${JSON.stringify(eyes)})`);
    await page.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent("pointerleave")));
    await page.waitForTimeout(250);
    assert.deepEqual(await look(page), { x: 0, y: 0 }, "back to centre when the pointer leaves");
    await page.locator(".composer textarea").first().focus();
    await page.waitForTimeout(250);
    assert.deepEqual(await look(page), { x: 0, y: 2.5 }, "looks down at the composer while it has focus");
  } finally { await context.close(); }
});

for (const [name, setup] of [
  ["the device's reduced motion", { reducedMotion: "reduce" }],
  ["the app's own Reduce motion setting", { appMotion: true }],
]) {
  test(`${name}: completely still: no blink, no tracking, no looking down, no transitions, no bounce`, { skip }, async () => {
    const { context, page } = await open("/app/chat", { theme: "dark", reducedMotion: setup.reducedMotion ?? "no-preference" });
    try {
      if (setup.appMotion) await page.evaluate(() => document.documentElement.setAttribute("data-motion", "reduce"));
      await page.locator(".buddy-home .buddy").waitFor();
      const box = await page.locator(".buddy-home .buddy").boundingBox();
      await page.mouse.move(box.x + 400, box.y + 200, { steps: 4 });
      await page.locator(".composer textarea").first().focus();
      const blinked = await page.evaluate(() => new Promise((resolve) => {
        const el = document.querySelector(".buddy-home .buddy");
        const observer = new MutationObserver(() => { if (el.hasAttribute("data-blink")) resolve(true); });
        observer.observe(el, { attributes: true, attributeFilter: ["data-blink"] });
        setTimeout(() => { observer.disconnect(); resolve(false); }, 7000);
      }));
      assert.equal(blinked, false, "no blink in 7 seconds");
      assert.deepEqual(await look(page), { x: 0, y: 0 }, "the eyes stay centred");
      const still = await page.evaluate(() => {
        const figure = document.querySelector(".buddy-home .buddy__figure"); const eyes = document.querySelector(".buddy-home .buddy__eyes");
        return { figure: getComputedStyle(figure).transitionDuration, eyes: getComputedStyle(eyes).transitionDuration, eyesTransform: getComputedStyle(eyes).transform };
      });
      await page.locator(".buddy-home .buddy").click();
      await page.waitForTimeout(100);
      assert.match(still.figure, /^(0s|1e-05s)$/); assert.match(still.eyes, /^(0s|1e-05s)$/);
      assert.equal(still.eyesTransform, "none");
      assert.equal(await page.locator(".buddy-home .buddy[data-pop]").count(), 0, "no bounce on click");
    } finally { await context.close(); }
  });
}

test("Settings > Appearance: a new name, shape and colour are saved to the account and come back after a reload; Hide takes it off home", { skip }, async () => {
  const { context, page, store, problems } = await open("/app/settings/appearance");
  try {
    const card = page.locator("#buddy-settings");
    await card.waitFor({ timeout: 20000 });
    await card.getByLabel("Name").fill("Pebble");
    await card.getByRole("radio", { name: "Bean" }).click();
    await card.getByLabel("Hex colour").fill("#ff9f1c");
    await page.waitForTimeout(100);
    assert.equal(await card.getByLabel("Red, 0 to 255").inputValue(), "255", "hex and RGB agree");
    assert.equal(await card.getByLabel("Green, 0 to 255").inputValue(), "159");
    await card.getByLabel("Red, 0 to 255").fill("20");
    await page.waitForTimeout(100);
    assert.equal(await card.getByLabel("Hex colour").inputValue(), "#149f1c");
    await card.getByRole("button", { name: "Save buddy" }).click();
    await page.waitForTimeout(300);
    assert.deepEqual(normalizeBuddy(store.buddy), { v: 1, enabled: true, name: "Pebble", shape: "bean", color: "#149f1c" });

    await page.goto(`${base}/app/chat`, { waitUntil: "networkidle" });
    const buddy = page.locator(".buddy-home .buddy");
    await buddy.waitFor();
    assert.equal(await buddy.getAttribute("aria-label"), "Pebble");
    assert.equal(await buddy.getAttribute("data-shape"), "bean");

    await page.goto(`${base}/app/settings/appearance`, { waitUntil: "networkidle" });
    await page.locator("#buddy-settings").getByRole("radio", { name: "Hide" }).click();
    await page.waitForTimeout(300);
    assert.equal(store.buddy.enabled, false, "Hide is saved at once");
    await page.goto(`${base}/app/chat`, { waitUntil: "networkidle" });
    await page.locator(".opening__title").waitFor();
    assert.equal(await page.locator(".buddy-home").count(), 0);
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

// Settings polish: one compact status in the footer instead of confirmation boxes. "Buddy enabled" or "Buddy disabled", then whether the
// look has unsaved changes, is saving or was saved; errors (tested below) take its place. The save controls follow the other Settings
// groups, and on a phone they share a row as full touch targets.
for (const [width, theme] of [[1280, "light"], [1280, "dark"], [375, "light"], [375, "dark"]]) {
  test(`Settings at ${width}px ${theme}: one compact status (enabled or disabled, unsaved, saved) and save controls that fit, with no boxes`, { skip }, async () => {
    const { context, page, store, problems } = await open("/app/settings/appearance", { width, height: width < 760 ? 740 : 800, theme });
    try {
      const card = page.locator("#buddy-settings");
      await card.waitFor({ timeout: 20000 });
      const status = card.locator(".buddy-status [role='status']");
      await page.waitForFunction(() => /Buddy enabled/.test(document.querySelector("#buddy-settings .buddy-status")?.textContent ?? ""), null, { timeout: 5000 });
      assert.equal((await status.innerText()).trim(), "Buddy enabled");
      assert.match(await card.locator(".settings-group__head").innerText(), /across your workspace/);
      assert.doesNotMatch(await card.innerText(), /homepage/i, "no homepage-only wording");

      await card.getByLabel("Name").fill("Pebble");
      assert.match(await status.innerText(), /Buddy enabled\s*·\s*Unsaved changes/);
      await card.getByRole("button", { name: "Save buddy" }).click();
      await page.waitForFunction(() => /Saved/.test(document.querySelector("#buddy-settings .buddy-status")?.textContent ?? ""), null, { timeout: 5000 });
      assert.match(await status.innerText(), /Buddy enabled\s*·\s*Saved/);
      assert.equal(store.buddy.name, "Pebble");

      await card.getByRole("radio", { name: "Hide" }).click();
      await page.waitForFunction(() => /Buddy disabled/.test(document.querySelector("#buddy-settings .buddy-status")?.textContent ?? ""), null, { timeout: 5000 });
      assert.equal(store.buddy.enabled, false);
      await card.getByRole("radio", { name: "Show" }).click();
      await page.waitForFunction(() => /Buddy enabled/.test(document.querySelector("#buddy-settings .buddy-status")?.textContent ?? ""), null, { timeout: 5000 });

      const m = await card.evaluate((el) => {
        const footer = el.querySelector(".settings-group__footer").getBoundingClientRect();
        const buttons = [...el.querySelectorAll(".buddy-settings__actions .btn")].map((b) => b.getBoundingClientRect());
        const state = el.querySelector(".buddy-status__state");
        return {
          notes: el.querySelectorAll(".settings-group__footer .note").length,
          footerHeight: footer.height,
          buttons: buttons.map((b) => ({ w: b.width, h: b.height, top: b.top, left: b.left, right: b.right })),
          inFooter: buttons.every((b) => b.left >= footer.left - 0.5 && b.right <= footer.right + 0.5),
          overflowX: document.documentElement.scrollWidth - innerWidth,
          fg: getComputedStyle(state).color, bg: getComputedStyle(el.querySelector(".settings-group__panel")).backgroundColor,
        };
      });
      assert.equal(m.notes, 0, "no confirmation boxes");
      assert.equal(m.inFooter, true);
      assert.equal(m.overflowX, 0);
      assert.equal(m.buttons.length, 2);
      assert.ok(Math.abs(m.buttons[0].h - m.buttons[1].h) < 1, "the two buttons match");
      if (width < 760) {
        assert.ok(m.buttons.every((b) => b.h >= 44), "44px touch targets");
        assert.ok(Math.abs(m.buttons[0].top - m.buttons[1].top) < 1, "side by side on one row");
        assert.ok(Math.abs(m.buttons[0].w - m.buttons[1].w) < 3, "sharing it equally (within the secondary button's border)");
        // Appearance ends with this group: scrolled to the end, its buttons sit clear of the corner buddy.
        const clear = await page.evaluate(() => {
          const scroller = document.querySelector(".settings__sections");
          scroller.scrollTo(0, scroller.scrollHeight);
          const dock = document.querySelector(".buddy-dock").getBoundingClientRect();
          return [...document.querySelectorAll("#buddy-settings .buddy-settings__actions .btn")].every((b) => {
            const r = b.getBoundingClientRect();
            return r.bottom <= dock.top || r.right <= dock.left;
          });
        });
        assert.equal(clear, true, "the corner buddy never covers the save buttons");
      } else {
        assert.ok(m.footerHeight < 80, `a compact footer (${m.footerHeight})`);
      }
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });
}
// The buddy as this page shows it (the Settings preview, or home), as this device has it cached, and as the account holds it.
async function threeViews(page, store) {
  const cached = await page.evaluate(() => JSON.parse(localStorage.getItem("vibhavgpt-buddy:usr_design_sample") || "null"));
  return { cached: cached && normalizeBuddy(cached), account: normalizeBuddy(store.buddy) };
}
async function shownInSettings(card) {
  return normalizeBuddy({
    enabled: (await card.getByRole("radio", { name: "Show" }).getAttribute("aria-checked")) === "true",
    name: await card.getByLabel("Name").inputValue(),
    shape: await card.locator(".buddy-editor__stage .buddy").getAttribute("data-shape"),
    color: await card.getByLabel("Hex colour").inputValue(),
  });
}

/* --- The welcome survey's buddy step ----------------------------------------------------------------------------------------------- */

// With reduced motion, so the survey's step entrance animation is off: these tests are about what is saved, and a step still sliding in
// could keep a control from settling long enough to click on a busy machine.
const surveyAt = (options = {}) => open("/app", { at: surveyBase, waitUntil: "domcontentloaded", reducedMotion: "reduce", ...options });
async function toBuddyStep(page) {
  await page.locator(".survey").waitFor({ timeout: 20000 });
  for (let i = 0; i < 20 && !(await page.locator('.survey[data-step="buddy"]').count()); i += 1) {
    await page.locator(".survey__cta").click();
    await page.waitForTimeout(120);
  }
  await page.locator('.survey[data-step="buddy"]').waitFor();
  return page.locator(".survey__buddy");
}
async function finishSurvey(page) {
  for (let i = 0; i < 6 && (await page.locator(".survey").count()); i += 1) {
    await page.locator(".survey__cta").click();
    await page.waitForTimeout(250);
  }
  await page.locator(".survey").waitFor({ state: "detached", timeout: 10000 });
  await page.locator(".opening__title").waitFor({ timeout: 20000 });
  await page.waitForTimeout(400);
}

test("survey: a new account customises its buddy, and only what was changed is saved; home shows it", { skip }, async () => {
  const { context, page, store, problems } = await surveyAt();
  try {
    const step = await toBuddyStep(page);
    assert.equal(await step.getByLabel("Name").inputValue(), "Vibhav", "the official default name, ready to change");
    await step.getByLabel("Name").fill("Pebble");
    await step.getByRole("radio", { name: "Bean" }).click();
    await step.getByRole("radio", { name: "Cherry" }).click();
    assert.equal(await step.locator(".buddy-editor__stage .buddy").getAttribute("data-shape"), "bean", "the preview follows");
    await finishSurvey(page);
    assert.deepEqual(buddyPatches(store), [{ name: "Pebble", shape: "bean", color: "#e23a3f" }], "the three changes, and not the untouched on/off");
    assert.deepEqual(store.buddy, { v: 1, enabled: true, name: "Pebble", shape: "bean", color: "#e23a3f" });
    const buddy = page.locator(".buddy-home .buddy");
    assert.equal(await buddy.getAttribute("aria-label"), "Pebble");
    assert.equal(await buddy.getAttribute("data-shape"), "bean");
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

test("survey: opting out saves only enabled: false, and home has no buddy", { skip }, async () => {
  const { context, page, store } = await surveyAt();
  try {
    const step = await toBuddyStep(page);
    await step.getByRole("radio", { name: "No buddy" }).click();
    assert.equal(await step.locator(".buddy-editor__stage[data-off]").count(), 1, "the preview shows it hidden");
    await finishSurvey(page);
    assert.deepEqual(buddyPatches(store), [{ enabled: false }]);
    assert.equal(await page.locator("[data-buddy-surface], .buddy-home").count(), 0);
  } finally { await context.close(); }
});

test("survey: the account's buddy arrives late; the step waits for it, shows it, and an untouched step overwrites nothing", { skip }, async () => {
  const saved = { v: 1, enabled: true, name: "Mochi", shape: "puff", color: "#2b4a8b" };
  const { context, page, store } = await surveyAt({ saved, account: { getDelay: 6000 } });
  try {
    const step = await toBuddyStep(page);
    const loading = await step.evaluate((el) => ({ note: el.querySelector(".survey__buddy-note")?.textContent ?? "", disabled: el.querySelector(".buddy-editor__name-input").disabled }));
    assert.equal(store.answered, 0, "reached the step before the account answered");
    assert.match(loading.note, /Getting your buddy/);
    assert.equal(loading.disabled, true, "nothing can be changed until the account's buddy is here");
    await step.locator(".buddy-editor__name-input:not([disabled])").waitFor({ timeout: 12000 });
    assert.equal(await step.getByLabel("Name").inputValue(), "Mochi", "the account's own buddy, not the default");
    assert.equal(await step.locator(".buddy-editor__stage .buddy").getAttribute("data-shape"), "puff");
    await finishSurvey(page);
    assert.deepEqual(buddyPatches(store), [], "nothing changed, nothing sent");
    assert.deepEqual(store.buddy, saved, "the customisation is intact");
    assert.equal(await page.locator(".buddy-home .buddy").getAttribute("aria-label"), "Mochi");
  } finally { await context.close(); }
});

test("survey: when the account's buddy cannot be read, the step says so and a change saves only that change", { skip }, async () => {
  const saved = { v: 1, enabled: true, name: "Mochi", shape: "puff", color: "#2b4a8b" };
  const { context, page, store } = await surveyAt({ saved, account: { getFails: true } });
  try {
    const step = await toBuddyStep(page);
    await step.locator(".survey__buddy-note").waitFor();
    assert.match(await step.locator(".survey__buddy-note").textContent(), /couldn't be loaded/);
    await step.getByRole("radio", { name: "Tangerine" }).click();
    await finishSurvey(page);
    assert.deepEqual(buddyPatches(store), [{ color: "#f26d3d" }]);
    assert.deepEqual(store.buddy, { ...saved, color: "#f26d3d" }, "the saved name and shape survive");
  } finally { await context.close(); }
});

/* --- Failed and overlapping saves; restoring ------------------------------------------------------------------------------------- */

test("Settings: a failed Hide puts the buddy back and says so; a failed Save keeps the draft and says so", { skip }, async () => {
  const { context, page, store } = await open("/app/settings/appearance", { account: { patchFails: 2 } });
  try {
    const card = page.locator("#buddy-settings");
    await card.waitFor({ timeout: 20000 });
    await card.getByRole("radio", { name: "Hide" }).click();
    await card.locator('[role="alert"]').waitFor();
    assert.equal(await card.getByRole("radio", { name: "Show" }).getAttribute("aria-checked"), "true", "back to shown");
    assert.equal(await card.locator(".buddy-editor__stage[data-off]").count(), 0);
    await card.getByLabel("Name").fill("Pebble");
    await card.getByRole("button", { name: "Save buddy" }).click();
    await page.waitForTimeout(400);
    assert.match(await card.locator('[role="alert"]').last().textContent(), /problem|couldn't|Try again/i);
    assert.equal(await card.getByLabel("Name").inputValue(), "Pebble", "the draft is kept to try again");
    assert.equal(await card.getByRole("button", { name: "Save buddy" }).isEnabled(), true);
    assert.equal(store.buddy, null, "nothing was saved");
    await card.getByRole("button", { name: "Save buddy" }).click();
    await page.waitForTimeout(400);
    assert.deepEqual(store.buddy, { ...DEFAULT_BUDDY, name: "Pebble" }, "the retry saves");
  } finally { await context.close(); }
});

test("Settings: saves go out one at a time, so a slowly processed earlier save cannot land after a later one", { skip }, async () => {
  // The server takes 1.5s to process the first save (Hide). If the second (Show) were sent meanwhile it would be applied first and then
  // overwritten by Hide. The client holds Show until Hide is answered, so the account ends as the person left it: shown.
  const { context, page, store } = await open("/app/settings/appearance", { account: { processDelays: { 0: 1500 } } });
  try {
    const card = page.locator("#buddy-settings");
    await card.waitFor({ timeout: 20000 });
    await card.getByRole("radio", { name: "Hide" }).click();
    await page.waitForTimeout(100);
    await card.getByRole("radio", { name: "Show" }).click();
    assert.equal(await card.getByRole("radio", { name: "Show" }).getAttribute("aria-checked"), "true", "the click shows at once");
    await page.waitForTimeout(2500);
    assert.equal(store.peak, 1, "never two buddy saves in flight from one client");
    assert.deepEqual(buddyPatches(store), [{ enabled: false }, { enabled: true }], "sent in the order chosen");
    const shown = await shownInSettings(card);
    const { cached, account } = await threeViews(page, store);
    assert.equal(account.enabled, true, "the account holds the latest choice");
    assert.deepEqual(shown, account, "the screen agrees with the account");
    assert.deepEqual(cached, account, "and so does this device's copy");
    await page.goto(`${base}/app/chat`, { waitUntil: "networkidle" });
    await page.locator(".opening__title").waitFor();
    assert.equal(await page.locator(".buddy-home .buddy").count(), 1);
  } finally { await context.close(); }
});

test("Settings: rapid toggles settle on the last click, with changes made meanwhile sent together", { skip }, async () => {
  // The first save takes 3s to process (longer than nine clicks take, even on a slow runner), the rest 300ms. The first click goes out
  // alone; the other eight are made while it is on its way, so they are merged into one write.
  const { context, page, store, problems } = await open("/app/settings/appearance", { account: { processDelays: { 0: 3000, 1: 300, 2: 300 } } });
  try {
    const card = page.locator("#buddy-settings");
    await card.waitFor({ timeout: 20000 });
    // Clicked from inside the page, 30ms apart, so they are rapid however slow the runner is; each one must show at once.
    const clicks = ["Hide", "Show", "Hide", "Show", "Hide", "Show", "Hide", "Show", "Hide"];
    await card.getByRole("radio", { name: "Hide" }).waitFor();
    const shownAfterEach = await card.evaluate(async (el, labels) => {
      const seen = [];
      for (const label of labels) {
        const button = [...el.querySelectorAll('[role="radio"]')].find((b) => b.textContent.trim() === label);
        button.click();
        await new Promise((resolve) => setTimeout(resolve, 30));
        seen.push(button.getAttribute("aria-checked"));
      }
      return seen;
    }, clicks);
    assert.deepEqual(shownAfterEach, clicks.map(() => "true"), "every click shows at once");
    await card.locator('[role="status"]', { hasText: "hidden" }).waitFor({ timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(800);
    assert.equal(store.peak, 1, "one at a time");
    assert.deepEqual(buddyPatches(store), [{ enabled: false }, { enabled: false }], "the first click, then the eight made meanwhile, merged");
    assert.deepEqual(buddyPatches(store).at(-1), { enabled: false }, "the last write is the last click");
    const shown = await shownInSettings(card);
    const { cached, account } = await threeViews(page, store);
    assert.deepEqual(account, { ...DEFAULT_BUDDY, enabled: false });
    assert.deepEqual(shown, account);
    assert.deepEqual(cached, account);
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

test("Settings: a failed save overlapped by a later one: the later one still lands, the failure is reported, the draft survives", { skip }, async () => {
  // Hide is processed slowly and then fails. While it is on its way, the person renames the buddy and saves, and starts another edit.
  const { context, page, store } = await open("/app/settings/appearance", { account: { processDelays: { 0: 1200 }, failAt: [0] } });
  try {
    const card = page.locator("#buddy-settings");
    await card.waitFor({ timeout: 20000 });
    await card.getByRole("radio", { name: "Hide" }).click();
    await card.getByLabel("Name").fill("Pebble");
    await card.getByRole("button", { name: "Save buddy" }).click();
    await card.getByRole("radio", { name: "Bean" }).click();
    await card.locator('[role="alert"]').waitFor({ timeout: 5000 });
    await page.waitForTimeout(1200);
    assert.equal(store.peak, 1);
    assert.deepEqual(buddyPatches(store), [{ enabled: false }, { name: "Pebble" }], "the rename waited for the failed Hide, then went out");
    const { cached, account } = await threeViews(page, store);
    assert.deepEqual(account, { ...DEFAULT_BUDDY, name: "Pebble" }, "Hide failed, the rename landed");
    assert.deepEqual(cached, account, "this device's copy matches the account");
    assert.equal(await card.getByRole("radio", { name: "Show" }).getAttribute("aria-checked"), "true", "the failed Hide is undone on screen");
    assert.equal(await card.getByLabel("Name").inputValue(), "Pebble");
    assert.equal(await card.locator(".buddy-editor__stage .buddy").getAttribute("data-shape"), "bean", "the unsaved shape edit is still there");
    assert.equal(await card.getByRole("button", { name: "Save buddy" }).isEnabled(), true, "and can be saved");
    assert.match(await card.locator('[role="alert"]').textContent(), /problem|couldn't|Try again/i, "the failure is reported");
  } finally { await context.close(); }
});

test("the saved buddy is restored from this device's copy before the account answers, then confirmed by it", { skip }, async () => {
  const saved = { v: 1, enabled: true, name: "Pebble", shape: "bloom", color: "#8a5cf0" };
  const { context, page, store } = await open("/app/chat", { saved, cache: saved, account: { getDelay: 15000 }, waitUntil: "domcontentloaded" });
  try {
    const buddy = page.locator(".buddy-home .buddy");
    await buddy.waitFor({ timeout: 14000 });
    assert.equal(store.answered, 0, "the account has not answered yet");
    assert.equal(await buddy.getAttribute("data-shape"), "bloom", "the device's copy, while the account is still answering");
    assert.equal(await buddy.getAttribute("aria-label"), "Pebble");
    // The account's answer is held back long enough for a slow machine to draw the page first; wait for it rather than for a fixed time.
    const deadline = Date.now() + 20000;
    while (store.answered === 0 && Date.now() < deadline) await page.waitForTimeout(100);
    assert.ok(store.answered > 0, "the account answered");
    await page.waitForTimeout(300);
    assert.equal(await buddy.getAttribute("data-shape"), "bloom", "and the account agrees");
  } finally { await context.close(); }
});

test("the colour wheel picks a colour, and the hex, RGB and preview follow; typing a hex moves the wheel", { skip }, async () => {
  const { context, page } = await open("/app/settings/appearance");
  try {
    const card = page.locator("#buddy-settings");
    await card.waitFor({ timeout: 20000 });
    const disc = card.getByTestId("buddy-wheel");
    await disc.scrollIntoViewIfNeeded();
    const box = await disc.boundingBox();
    // Straight down from the centre, at the edge: hue 180 (cyan), full strength.
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 2);
    await page.waitForTimeout(200);
    const hex = await card.getByLabel("Hex colour").inputValue();
    const [r, g, b] = await Promise.all(["Red", "Green", "Blue"].map((c) => card.getByLabel(`${c}, 0 to 255`).inputValue()));
    assert.match(hex, /^#[0-9a-f]{6}$/);
    assert.ok(Number(r) < 40 && Number(g) > 120 && Math.abs(Number(g) - Number(b)) < 12, `cyan-ish: ${hex} ${r},${g},${b}`);
    assert.equal(`#${[r, g, b].map((n) => Number(n).toString(16).padStart(2, "0")).join("")}`, hex, "hex and RGB agree");
    assert.equal(await card.locator(".buddy-editor__stage radialGradient stop").nth(1).getAttribute("stop-color"), hex, "the preview is that colour");
    // Keyboard: Right turns the hue.
    await card.getByRole("slider", { name: /Colour wheel/ }).focus();
    const before = await card.getByRole("slider", { name: /Colour wheel/ }).getAttribute("aria-valuenow");
    await page.keyboard.press("ArrowRight");
    assert.equal(Number(await card.getByRole("slider", { name: /Colour wheel/ }).getAttribute("aria-valuenow")), (Number(before) + 5) % 360);
    // Typing a hex moves the wheel's handle to that hue.
    await card.getByLabel("Hex colour").fill("#ff0000");
    await page.waitForTimeout(150);
    assert.equal(await card.getByRole("slider", { name: /Colour wheel/ }).getAttribute("aria-valuenow"), "0");
    assert.equal(await card.getByLabel("Brightness").inputValue(), "100");
  } finally { await context.close(); }
});
