// Batch 4 in a real browser against the built app and the design fixture: the buddy name check in Settings (#21: a link is caught as it
// is typed, a refusal from the server shows under the name, a withheld saved name is explained) and the opt-in personalization card
// (#20: off by default with its disclosure, turned on, edited, paused and reset). /api/me/preferences is answered here the way
// src/profile/preferences.js answers it. Desktop and phone, light and dark; screenshots go to SCREENSHOT_DIR when it is set.
// Needs `npm run build`.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { serve, systemBrowser } from "../scripts/design-capture.mjs";
import { BUDDY_NAME_NOT_ALLOWED, DEFAULT_BUDDY, normalizeBuddy, validateBuddyChange } from "../frontend/src/buddy/buddy-model.js";
import { EMPTY_BUDDY_PROFILE, normalizeBuddyProfile, validateBuddyProfileChange } from "../frontend/src/buddy/buddy-profile.js";

const executablePath = systemBrowser();
const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;
const shots = process.env.SCREENSHOT_DIR || "";

let browser; let server; let base;
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  server = serve({ signedIn: true, emptyLibrary: true, images: false, onboarding: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.close(); });

// A stand-in account. `refuse` is the server's word list for this test (the real one is NAME_BLOCKLIST).
async function withAccount(context, { buddy = null, profile = null, withheld = false, refuse = [] } = {}) {
  const store = { buddy, profile, withheld, patches: [] };
  const answer = () => ({
    preferences: {
      accent: null, sidebarHidden: [], imageWatermark: { enabled: true, locked: true }, matureContent: { enabled: false }, imageContext: { enabled: true },
      buddy: store.withheld ? { ...normalizeBuddy(store.buddy), name: DEFAULT_BUDDY.name } : normalizeBuddy(store.buddy),
      buddyNameWithheld: store.withheld,
      buddyProfile: normalizeBuddyProfile(store.profile),
    },
  });
  await context.route("**/api/me/preferences", async (route) => {
    const request = route.request();
    if (request.method() !== "PATCH") return route.fulfill({ json: answer() });
    const body = JSON.parse(request.postData() || "{}");
    store.patches.push(body);
    if ("buddy" in body) {
      const checked = validateBuddyChange(body.buddy);
      if (!checked.ok) return route.fulfill({ status: 400, json: { code: checked.code, error: checked.error } });
      if ("name" in checked.change && refuse.some((term) => checked.change.name.toLowerCase().includes(term))) {
        return route.fulfill({ status: 400, json: { code: "buddy_name_not_allowed", error: BUDDY_NAME_NOT_ALLOWED } });
      }
      store.buddy = normalizeBuddy({ ...normalizeBuddy(store.buddy), ...checked.change });
      if ("name" in checked.change) store.withheld = false;
    }
    if ("buddyProfile" in body) {
      const checked = validateBuddyProfileChange(body.buddyProfile);
      if (!checked.ok) return route.fulfill({ status: 400, json: { code: checked.code, error: checked.error } });
      store.profile = checked.reset ? null : normalizeBuddyProfile({ ...EMPTY_BUDDY_PROFILE, ...normalizeBuddyProfile(store.profile), ...checked.change });
    }
    return route.fulfill({ json: answer() });
  });
  return store;
}

async function open({ width = 1280, height = 800, theme = "light", account } = {}) {
  const touch = width < 760;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" });
  const store = await withAccount(context, account);
  await context.addInitScript((sky) => { localStorage.setItem("vibhavgpt-theme", sky); localStorage.setItem("vibhavgpt-theme-chosen", "1"); }, theme);
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${base}/app/settings/appearance`, { waitUntil: "networkidle" });
  await page.locator("#buddy-settings").waitFor({ timeout: 20000 });
  await page.locator("#buddy-personalization").waitFor({ timeout: 20000 });
  return { context, page, store, problems };
}
async function shot(page, locator, name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await locator.scrollIntoViewIfNeeded();
  await page.waitForTimeout(150);
  await locator.screenshot({ path: path.join(shots, `${name}.png`) });
}

for (const theme of ["light", "dark"]) for (const [width, height] of [[1280, 800], [390, 844]]) {
  const tag = `${width < 760 ? "mobile" : "desktop"}-${theme}`;

  test(`${tag}: a link in the name is caught as typed and Save waits; a server refusal shows under the name and saves nothing`, { skip }, async () => {
    const { context, page, store, problems } = await open({ width, height, theme, account: { refuse: ["meanie"] } });
    try {
      const card = page.locator("#buddy-settings");
      const name = card.getByLabel("Name");
      await name.fill("visit example.com");
      const error = card.locator(".buddy-editor__name-error");
      await error.waitFor();
      assert.equal(await error.innerText(), BUDDY_NAME_NOT_ALLOWED);
      assert.equal(await name.getAttribute("aria-invalid"), "true");
      assert.equal(await card.getByRole("button", { name: "Save buddy" }).isDisabled(), true, "Save waits for a different name");
      await shot(page, card, `buddy-name-error-${tag}`);

      await name.fill("Mr Meanie");
      assert.equal(await error.count(), 0, "the typed check clears");
      await card.getByRole("button", { name: "Save buddy" }).click();
      await error.waitFor();
      assert.equal(await error.innerText(), BUDDY_NAME_NOT_ALLOWED, "the server's refusal shows under the name");
      assert.equal(normalizeBuddy(store.buddy).name, DEFAULT_BUDDY.name, "nothing saved");
      await name.fill("Pebble");
      assert.equal(await error.count(), 0, "a new name clears it");
      await card.getByRole("button", { name: "Save buddy" }).click();
      await page.waitForFunction(() => /Saved/.test(document.querySelector("#buddy-settings .buddy-status")?.textContent ?? ""), null, { timeout: 5000 });
      assert.equal(store.buddy.name, "Pebble");
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });

  test(`${tag}: personalization is off by default with its disclosure; on, edited, saved, paused and reset`, { skip }, async () => {
    const { context, page, store, problems } = await open({ width, height, theme });
    try {
      const card = page.locator("#buddy-personalization");
      assert.match(await card.innerText(), /Off unless you turn it on/);
      assert.match(await card.innerText(), /Buddy chats stay temporary and are deleted after 24 hours, and nothing from them is saved here unless you tap Remember/);
      assert.equal(await card.getByLabel("Interests").count(), 0, "nothing to fill in until it is on");
      assert.equal(store.patches.length, 0, "opening Settings saves nothing");
      await shot(page, card, `buddy-personalization-off-${tag}`);

      await card.getByRole("radio", { name: "On" }).click();
      await card.getByLabel("Interests").waitFor();
      assert.deepEqual(store.patches.at(-1), { buddyProfile: { enabled: true } }, "turning it on sends only that");
      assert.equal(await card.getByRole("radio", { name: "Don't ask" }).getAttribute("aria-checked"), "true", "offers stay off when personalization is turned on");
      await card.getByRole("radio", { name: "Ask me" }).click();
      await card.getByRole("radio", { name: "Brief" }).click();
      await card.getByRole("radio", { name: "Lively" }).click();
      await card.getByLabel("Interests").fill("chess, astronomy");
      await card.getByLabel("Goals").fill("Learn Spanish");
      await card.getByLabel("Anything else").fill("my email is me@mail.com");
      await card.locator(".note--error").waitFor();
      assert.equal(await card.getByRole("button", { name: "Save preferences" }).isDisabled(), true, "nothing private is sent");
      await card.getByLabel("Anything else").fill("Call me Sam");
      await card.getByRole("button", { name: "Save preferences" }).click();
      await page.waitForFunction(() => /Saved/.test(document.querySelector("#buddy-personalization .buddy-status")?.textContent ?? ""), null, { timeout: 5000 });
      assert.deepEqual(normalizeBuddyProfile(store.profile), { v: 1, enabled: true, suggest: true, detail: "brief", energy: "lively", humor: "playful", interests: ["chess", "astronomy"], goals: ["Learn Spanish"], notes: "Call me Sam" });
      await shot(page, card, `buddy-personalization-on-${tag}`);
      if (width < 760) {
        // Appearance now ends with this card: scrolled to the end, its buttons are whole touch targets clear of the corner buddy.
        const clear = await page.evaluate(() => {
          const scroller = document.querySelector(".settings__sections");
          scroller.scrollTo(0, scroller.scrollHeight);
          const dock = document.querySelector(".buddy-dock")?.getBoundingClientRect();
          return [...document.querySelectorAll("#buddy-personalization .buddy-settings__actions .btn")].every((button) => {
            const r = button.getBoundingClientRect();
            return r.height >= 44 && (!dock || r.bottom <= dock.top || r.right <= dock.left);
          });
        });
        assert.equal(clear, true, "the corner buddy never covers the save buttons");
      }

      await card.getByRole("radio", { name: "Off" }).click();
      await page.waitForFunction(() => /Paused/.test(document.querySelector("#buddy-personalization")?.textContent ?? ""), null, { timeout: 5000 });
      assert.equal(store.profile.enabled, false);
      assert.deepEqual(store.profile.interests, ["chess", "astronomy"], "paused keeps what was written");

      await card.getByRole("button", { name: "Reset personalization…" }).click();
      await shot(page, card, `buddy-personalization-reset-${tag}`);
      await card.getByRole("button", { name: "Delete preferences" }).click();
      await page.waitForFunction(() => !document.querySelector("#buddy-personalization .buddy-profile__reset"), null, { timeout: 5000 });
      assert.equal(store.profile, null, "reset deletes it");
      assert.deepEqual(store.patches.at(-1), { buddyProfile: null });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, "no sideways scroll");
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });
}

test("a withheld saved name is explained, the look is kept, and a new name clears it", { skip }, async () => {
  const { context, page, store, problems } = await open({ account: { buddy: { v: 1, enabled: true, name: "Hidden", shape: "bean", color: "#f26d3d" }, withheld: true } });
  try {
    const card = page.locator("#buddy-settings");
    const note = card.locator("[data-buddy-name-withheld]");
    await note.waitFor();
    assert.match(await note.innerText(), new RegExp(`going by ${DEFAULT_BUDDY.name} for now`));
    assert.equal(await card.getByLabel("Name").inputValue(), DEFAULT_BUDDY.name);
    assert.equal(await card.getByRole("radio", { name: "Bean" }).getAttribute("aria-checked"), "true", "its shape is kept");
    await shot(page, card, "buddy-name-withheld-desktop-light");
    await card.getByLabel("Name").fill("Mochi");
    await card.getByRole("button", { name: "Save buddy" }).click();
    await note.waitFor({ state: "detached", timeout: 5000 });
    assert.equal(store.buddy.name, "Mochi");
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});
