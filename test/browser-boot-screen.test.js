// The loading screen (2026-11-29), in a real browser against the built app and the design fixture's synthetic API. Its first frame is drawn
// by index.html before the app's script has loaded, in the reader's saved sky, accent and motion choice: no blank or white frame. The app's
// BootScreen then takes over with the same layout (nothing moves), says so after eight seconds when the session check is slow and offers
// Try again, and is completely still under reduced motion. The name is wiped in by a block of the accent colour, and the screen wipes away
// to show the app (2026-12-26). It is blue on white or navy whatever accent is saved. Public legal pages never show it. The session check (/api/me) is held open so the screen can be inspected.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { startFixture } from "./support/extensions-fixture.js";

const exe = [process.env.BROWSER_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"]
  .find((candidate) => candidate && fs.existsSync(candidate)) ?? (fs.existsSync(chromium.executablePath()) ? chromium.executablePath() : null);
const skip = !exe ? "no system browser" : fs.existsSync(path.resolve("frontend/dist/index.html")) ? false : "frontend/dist is not built";
let browser; let fixture;
test.before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath: exe });
  fixture = await startFixture({});
});
test.after(async () => { await browser?.close(); fixture?.close(); });

/**
 * A page whose session check is held open. `shellOnly` also holds the app's script back, so only index.html's first frame is on screen.
 * Returns { page, context, release } where release() lets the session check answer.
 */
async function open({ theme = "dark", accent = "ember", motion = "system", device = "no-preference", width = 1280, height = 860, shellOnly = false, clock = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: device, ...(width < 500 ? { isMobile: true, hasTouch: true } : {}) });
  await context.addInitScript(({ theme, accent, motion }) => {
    localStorage.setItem("vibhavgpt-theme", theme);
    localStorage.setItem("vibhavgpt-theme-chosen", "1");
    localStorage.setItem("vibhavgpt-accent", accent);
    localStorage.setItem("vibhavgpt-accent-chosen", "1");   // a picked accent: the loading screen stays blue even then
    localStorage.setItem("vibhavgpt-motion", motion);
  }, { theme, accent, motion });
  const page = await context.newPage();
  if (clock) await page.clock.install();
  // A check the app sends after release() answers at once: the app can paint its screen before it asks, so on a slow machine the request
  // may arrive after release() and would otherwise be held for good.
  const held = []; let released = false;
  await page.route("**/api/me", (route) => (released ? route.fallback() : held.push(route)));
  if (shellOnly) await page.route(/\/assets\/.+\.js(\?.*)?$/, () => {});
  await page.goto(`${fixture.url}/app`, { waitUntil: "commit" });
  await page.locator(shellOnly ? ".boot[data-boot-shell]" : ".boot:not([data-boot-shell])").waitFor();
  const release = async () => { released = true; for (const route of held.splice(0)) await route.fallback(); };
  return { page, context, release };
}

const layout = (page) => page.evaluate(() => {
  const box = (selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
  return { mark: box(".boot__mark"), name: box(".boot__word"), status: box(".boot__status") };
});
const close = (a, b, label) => {
  for (const part of ["mark", "name", "status"]) {
    for (const key of ["x", "y", "w", "h"]) assert.ok(Math.abs(a[part][key] - b[part][key]) <= 1, `${label}: ${part}.${key} ${a[part][key]} vs ${b[part][key]}`);
  }
};

test("the first frame is the loading screen in the saved sky: Deep Space is dark from the start, Daybreak is white", { skip }, async () => {
  for (const theme of ["dark", "light"]) {
    const { page, context } = await open({ theme, shellOnly: true });
    try {
      // The stylesheet loads before the first paint, so what shows is the page wash (body::before) for the sky the script set; before this
      // change no sky was set yet, so every reader's first frame was Deep Space's and empty.
      const look = await page.evaluate(() => {
        const boot = document.querySelector(".boot[data-boot-shell]");
        return {
          theme: document.documentElement.dataset.theme,
          accent: document.documentElement.dataset.accent,
          ground: `${getComputedStyle(boot).backgroundImage} ${getComputedStyle(boot).backgroundColor}`,
          text: boot.innerText.trim(),
          block: getComputedStyle(boot.querySelector(".boot__block")).backgroundColor,
          name: boot.querySelector(".boot__word").dataset.word,
        };
      });
      assert.equal(look.theme, theme, "the saved sky is set before the first paint");
      assert.equal(look.accent, "ember");
      assert.equal(look.text, "Opening your workspace…", "the name is drawn by CSS, so the screen reads as its status line");
      assert.equal(look.name, "VibhavOS");
      if (theme === "dark") {
        assert.match(look.ground, /rgb\(16, 26, 44\)/, "Deep Space's navy");
        assert.equal(look.block, "rgb(10, 132, 255)", "the wipe is blue, not the saved ember accent");
      } else {
        assert.match(look.ground, /rgb\(255, 255, 255\)/, "Daybreak's white, not a dark frame");
        assert.equal(look.block, "rgb(0, 102, 204)", "the wipe is blue, not the saved ember accent");
      }
    } finally { await context.close(); }
  }
});

for (const [width, height] of [[1280, 860], [375, 812]]) {
  test(`${width}px: the app's loading screen takes over from the first frame without anything moving`, { skip }, async () => {
    for (const theme of ["dark", "light"]) {
      const shell = await open({ theme, width, height, shellOnly: true });
      const before = await layout(shell.page);
      await shell.context.close();
      const app = await open({ theme, width, height });
      try {
        const after = await layout(app.page);
        close(before, after, `${width}px ${theme}`);
        assert.equal(after.mark.w, width < 761 ? 56 : 64, "the mark is 64px, 56px on phones");
        assert.equal(await app.page.locator(".boot__status").innerText(), "Opening your workspace…");
        assert.equal(await app.page.locator(".boot__status").getAttribute("role"), "status");
      } finally { await app.context.close(); }
    }
  });
}

test("a slow session check: at 8 seconds the screen says so and offers Try again (44px), which reloads; nothing before that", { skip }, async () => {
  const { page, context } = await open({ clock: true });
  try {
    await page.clock.fastForward(7000);
    assert.equal(await page.locator(".boot__slow").count(), 0, "nothing at 7 seconds");
    const statusBefore = await page.locator(".boot__status").boundingBox();
    await page.clock.fastForward(1500);
    await page.locator(".boot__slow").waitFor();
    assert.equal((await page.locator(".boot__slow p").innerText()).trim(), "This is taking longer than usual.");
    const button = page.getByRole("button", { name: "Try again" });
    const box = await button.boundingBox();
    assert.ok(box.height >= 44 && box.width >= 44, `Try again is at least 44px (${box.width}x${box.height})`);
    assert.deepEqual(await page.locator(".boot__status").boundingBox(), statusBefore, "the status line does not move when the slow line appears");
    const reloaded = page.waitForEvent("load");
    await button.click();
    await reloaded;
    await page.locator(".boot").first().waitFor();
    assert.equal(await page.locator(".boot__slow").count(), 0, "after the reload the screen starts over");
  } finally { await context.close(); }
});

test("reduced motion: no wipe in the first frame or in the app, from the device or the reader's choice; Allow keeps it wiping", { skip }, async () => {
  const cases = [
    { motion: "reduce", device: "no-preference", still: true },
    { motion: "system", device: "reduce", still: true },
    { motion: "full", device: "reduce", still: false },
    { motion: "system", device: "no-preference", still: false },
  ];
  for (const { motion, device, still } of cases) {
    for (const shellOnly of [true, false]) {
      const { page, context } = await open({ motion, device, shellOnly });
      try {
        const where = `${motion}/${device}/${shellOnly ? "first frame" : "app"}`;
        const wipe = await page.locator(".boot__word").evaluate((el) => ({
          block: getComputedStyle(el.querySelector(".boot__block")).animationName,
          name: getComputedStyle(el, "::after").animationName,
          shown: getComputedStyle(el, "::after").opacity,
        }));
        assert.equal(wipe.block === "none", still, `${where}: ${wipe.block}`);
        assert.equal(wipe.name === "none", still, `${where}: ${wipe.name}`);
        if (still) assert.equal(wipe.shown, "1", `${where}: the name simply shows`);
      } finally { await context.close(); }
    }
  }
});

test("the screen leaves once the session check answers", { skip }, async () => {
  const { page, context, release } = await open({});
  try {
    await release();
    await page.waitForFunction(() => !document.querySelector(".boot"), null, { timeout: 15000 });
  } finally { await context.close(); }
});

test("the wipe carries on from the first frame, and the screen wipes away over the app without taking clicks", { skip }, async () => {
  // The app's script is held until the first frame's wipe has visibly run, so there is a place to carry on from.
  const context = await browser.newContext();
  const page = await context.newPage();
  const scripts = []; const checks = [];
  await page.route(/\/assets\/.+\.js(\?.*)?$/, (route) => (scripts.open ? route.fallback() : scripts.push(route)));
  await page.route("**/api/me", (route) => (checks.open ? route.fallback() : checks.push(route)));
  const release = async () => { checks.open = true; for (const route of checks.splice(0)) await route.fallback(); };
  try {
    await page.goto(`${fixture.url}/app`, { waitUntil: "commit" });
    await page.waitForFunction(() => Number(document.querySelector("[data-boot-shell] .boot__block")?.getAnimations()[0]?.currentTime) > 400);
    scripts.open = true;
    for (const route of scripts.splice(0)) await route.fallback();
    const word = page.locator(".boot:not([data-boot-shell]) .boot__word");
    await word.waitFor();
    const at = await word.evaluate((el) => el.style.getPropertyValue("--boot-at"));
    assert.ok(/^-[\d.]+ms$/.test(at) && -parseFloat(at) > 400, `React's copy starts where the first frame had got to (${at})`);
    await page.evaluate(() => {
      window.__exit = null;
      new MutationObserver((_, observer) => {
        const layer = document.querySelector(".boot-exit");
        if (!layer) return;
        window.__exit = { hidden: layer.getAttribute("aria-hidden"), clicks: getComputedStyle(layer).pointerEvents, status: layer.querySelectorAll("[role=status]").length, main: layer.querySelectorAll("main").length };
        observer.disconnect();
      }).observe(document.body, { childList: true });
    });
    await release();
    await page.waitForFunction(() => window.__exit);
    assert.deepEqual(await page.evaluate(() => window.__exit), { hidden: "true", clicks: "none", status: 0, main: 0 });
    await page.waitForFunction(() => !document.querySelector(".boot-exit"), null, { timeout: 5000 });
  } finally { await context.close(); }
});

test("under reduced motion the app simply appears: no copy of the screen is left to wipe", { skip }, async () => {
  const { page, context, release } = await open({ device: "reduce" });
  try {
    await page.evaluate(() => {
      window.__wiped = false;
      new MutationObserver(() => { if (document.querySelector(".boot-exit")) window.__wiped = true; }).observe(document.body, { childList: true });
    });
    await release();
    await page.waitForFunction(() => !document.querySelector(".boot"), null, { timeout: 15000 });
    assert.equal(await page.evaluate(() => window.__wiped), false);
  } finally { await context.close(); }
});

test("the Guarantee, Terms and Privacy show at once: no loading screen while the session check is unanswered", { skip }, async () => {
  for (const [route, heading] of [["/guarantee", "The VibhavOS Guarantee"], ["/terms", "Terms of Service"], ["/privacy", "Privacy Policy"]]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.route("**/api/me", () => {});
      await page.goto(`${fixture.url}${route}`);
      await page.getByRole("heading", { level: 1, name: heading }).waitFor();
      assert.equal(await page.locator(".boot").count(), 0, `${route}: no loading screen`);
    } finally { await context.close(); }
  }
});
