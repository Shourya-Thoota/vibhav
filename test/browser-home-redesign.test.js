// The redesigned homepage (2026-11-20): a slim header, one ember hero, the existing model showcase directly under it, the Study and
// Build stories, a closing call to action and the shared footer. In a real browser against frontend/dist with production's routes.
// Covers: the main call to action signed out and signed in, the phone menu by keyboard, no sideways scroll at any size, measured
// contrast of the hero's text over its real texture, Inter on the heading, navigation, buttons and model labels (same-origin, and
// legible when the font fails), the heading and button on the first screen of a small phone and in landscape, and reduced motion.
// The showcase's own scrolling, in and out in both directions, is covered by test/browser-orbit-showcase.test.js.
import test, { describe, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { systemBrowser } from "../scripts/design-capture.mjs";
import { worstCaseContrastMany } from "./support/contrast-measure.js";

const dist = path.resolve("frontend/dist");
const built = fs.existsSync(path.join(dist, "home/index.html"));
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".webp": "image/webp", ".json": "application/json", ".txt": "text/plain" };
const ROUTES = { "/": "home/index.html", "/home": "home/index.html", "/home/": "home/index.html" };
const SIGNED_IN = { user: { id: "u1", email: "reader@example.com", name: "Sam Reader" } };

describe("The redesigned homepage", { concurrency: false, timeout: 600000, skip: !built && "frontend/dist is not built" }, () => {
  let server; let base; let browser; let signedIn = false;
  before(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname === "/api/me") {
        res.writeHead(signedIn ? 200 : 401, { "Content-Type": "application/json" });
        res.end(JSON.stringify(signedIn ? SIGNED_IN : {}));
        return;
      }
      if (url.pathname.startsWith("/api/")) { res.writeHead(404, { "Content-Type": "application/json" }); res.end("{}"); return; }
      let file = path.join(dist, ROUTES[url.pathname] ?? url.pathname.slice(1));
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, "index.html");
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true, executablePath: systemBrowser() });
  });
  after(async () => { await browser?.close(); server?.close(); });

  async function open({ width = 1440, height = 900, theme = "light", reducedMotion = "no-preference", touch = false, user = false, blockFonts = false } = {}) {
    signedIn = user;
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion, colorScheme: theme, hasTouch: touch, isMobile: touch });
    await context.addInitScript((sky) => { try { localStorage.setItem("vibhavgpt-theme", sky); localStorage.setItem("vibhavgpt-theme-chosen", "1"); } catch {} }, theme);
    if (blockFonts) await context.route(/\.woff2$/, (route) => route.abort());
    const page = await context.newPage();
    const problems = []; const requests = [];
    page.on("request", (request) => requests.push(request.url()));
    page.on("pageerror", (error) => problems.push(`pageerror: ${error.message.slice(0, 200)}`));
    page.on("console", (message) => { if (message.type() === "error" && !/401|Unauthorized|Failed to load resource|404/.test(message.text())) problems.push(`console: ${message.text().slice(0, 200)}`); });
    await page.goto(`${base}/home`, { waitUntil: "networkidle" });
    if (user) await page.waitForFunction(() => document.documentElement.dataset.signedIn !== undefined, null, { timeout: 10000 });
    return { context, page, problems, requests };
  }

  test("signed out: the hero's one call to action is Get started free, to the signup flow; the header offers Sign in", async () => {
    const { context, page, problems } = await open();
    try {
      const hero = page.locator(".hero");
      assert.deepEqual(await hero.getByRole("link").allTextContents(), ["Get started free"], "one call to action in the hero");
      assert.equal(await hero.getByRole("link", { name: "Get started free" }).getAttribute("href"), "/signup");
      const signin = page.locator("#nav-signin");
      assert.equal((await signin.textContent()).trim(), "Sign in");
      assert.equal(await signin.getAttribute("href"), "/app");
      assert.equal(await page.locator("#closing-start").getAttribute("href"), "/signup");
      assert.equal(await page.locator("h1").textContent(), "Think, study, and build with AI that respects your privacy.");
      assert.match(await page.locator(".hero__lead").textContent(), /No ads\. We never sell your data or train on your chats\./);
      // The privacy claim links to the published policy and the Guarantee, which say the same.
      assert.equal(await page.locator(".closing a[href='/privacy']").count(), 1);
      assert.equal(await page.locator(".closing a[href='/guarantee']").count(), 1);
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });

  test("signed in: the hero, the closing section and the phone menu say Open VibhavGPT and go to the app; the header says Open app", async () => {
    const { context, page, problems } = await open({ user: true });
    try {
      for (const id of ["hero-start", "closing-start", "menu-start"]) {
        const link = page.locator(`#${id}`);
        assert.equal((await link.textContent()).trim(), "Open VibhavOS", id);
        assert.equal(await link.getAttribute("href"), "/app", id);
      }
      assert.equal((await page.locator("#nav-signin").textContent()).trim(), "Open app");
      assert.equal(await page.locator("#nav-signin").getAttribute("href"), "/app");
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });

  test("desktop header: about 72px, white in light, the wordmark left, real links in the middle, Sign in on the right", async () => {
    const { context, page } = await open();
    try {
      const m = await page.evaluate(() => {
        const bar = document.querySelector(".site-header").getBoundingClientRect();
        const links = [...document.querySelectorAll(".site-nav a")].map((a) => [a.textContent, a.getAttribute("href")]);
        return { height: Math.round(bar.height), background: getComputedStyle(document.querySelector(".site-header")).backgroundColor, links, menuToggle: getComputedStyle(document.querySelector(".menu-toggle")).display };
      });
      assert.ok(m.height >= 70 && m.height <= 74, `header ${m.height}px`);
      assert.equal(m.background, "rgb(255, 255, 255)");
      assert.deepEqual(m.links, [["Models", "#models"], ["Study", "#study"], ["Build", "#build"], ["Pricing", "/pricing"], ["Apps", "/apps"]]);
      assert.equal(m.menuToggle, "none", "no menu button on a desktop");
      // Every in-page link has somewhere to go.
      for (const id of ["models", "study", "build"]) assert.equal(await page.locator(`#${id}`).count(), 1, `#${id} exists`);
    } finally { await context.close(); }
  });

  test("phone menu: reachable by keyboard, opens with Enter, focus moves in with a visible ring, Escape closes and returns focus", async () => {
    const { context, page, problems } = await open({ width: 390, height: 844, touch: true });
    try {
      assert.equal(await page.locator(".site-nav").isVisible(), false, "the desktop links are hidden");
      // By its class: its accessible name changes from "Open menu" to "Close menu" as it opens.
      const toggle = page.locator(".menu-toggle");
      assert.equal(await toggle.getAttribute("aria-label"), "Open menu");
      let tabs = 0;
      while (!(await toggle.evaluate((el) => el === document.activeElement)) && tabs < 10) { await page.keyboard.press("Tab"); tabs += 1; }
      assert.ok(tabs < 10, "the menu button is reached with Tab");
      assert.notEqual(await toggle.evaluate((el) => getComputedStyle(el).outlineStyle), "none", "the button shows a focus ring");
      await page.keyboard.press("Enter");
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      assert.equal(await toggle.getAttribute("aria-label"), "Close menu");
      assert.equal(await page.locator("#site-menu").isVisible(), true);
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Models", "focus moves to the first link");
      const target = await page.evaluate(() => { const r = document.activeElement.getBoundingClientRect(); return { h: r.height, ring: getComputedStyle(document.activeElement).outlineStyle }; });
      assert.ok(target.h >= 44, `menu links are finger-sized (${target.h}px)`);
      assert.notEqual(target.ring, "none", "the focused link shows a ring");
      assert.deepEqual(await page.locator("#site-menu a").allTextContents(), ["Models", "Study", "Build", "Pricing", "Apps", "Get started free"]);
      await page.keyboard.press("Escape");
      assert.equal(await page.locator("#site-menu").isVisible(), false);
      assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("menu-toggle")), true, "focus returns to the button");
      // A link closes it and goes there.
      await toggle.click();
      await page.locator("#site-menu").getByRole("link", { name: "Study" }).click();
      assert.equal(await page.locator("#site-menu").isVisible(), false);
      assert.match(page.url(), /#study$/);
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });

  for (const theme of ["light", "dark"]) for (const [width, height] of [[320, 640], [390, 844], [768, 1024], [844, 390], [1440, 900]]) {
    test(`${width}x${height}, ${theme}: nothing scrolls sideways, top to bottom`, async () => {
      const { context, page } = await open({ width, height, theme, touch: width < 900 });
      try {
        const total = await page.evaluate(() => document.documentElement.scrollHeight);
        for (let y = 0; y <= total; y += Math.round(height * 0.8)) {
          await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), y);
          await page.waitForTimeout(40);
          const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          assert.ok(over <= 0, `${over}px of sideways scroll at ${y}px`);
        }
        const wide = await page.evaluate(() => [...document.querySelectorAll("main *, header *")].filter((el) => !el.closest(".osh-root") && el.getBoundingClientRect().right > innerWidth + 1 && getComputedStyle(el).visibility !== "hidden").map((el) => el.className || el.tagName).slice(0, 5));
        assert.deepEqual(wide, [], "no element reaches past the right edge");
      } finally { await context.close(); }
    });
  }

  for (const theme of ["light", "dark"]) for (const [width, height] of [[1440, 900], [390, 844]]) {
    test(`${width}x${height}, ${theme}: the hero's text is AA over its texture, measured on the pixels behind it, including the brightest`, async () => {
      const { context, page } = await open({ width, height, theme, touch: width < 900 });
      try {
        await page.evaluate(() => document.fonts.ready);
        const results = await worstCaseContrastMany(page, [{ zone: "heading", selector: ".hero h1" }, { zone: "lead", selector: ".hero__lead" }, { zone: "button", selector: ".hero__cta" }], { frames: 2, intervalMs: 100 });
        assert.deepEqual(results.map((r) => r.zone).sort(), ["button", "heading", "lead"], "every zone was measured");
        for (const { zone, ratio } of results) assert.ok(ratio >= 4.5, `${zone}: ${ratio}:1 is below 4.5:1`);
        console.log(`contrast ${width}x${height} ${theme}: ${results.map((r) => `${r.zone} ${r.ratio}:1`).join(", ")}`);
        // The brightest part of the panel (the glow at the bottom) is never behind the words.
        const layout = await page.evaluate(() => { const panel = document.querySelector(".hero__panel").getBoundingClientRect(); const cta = document.querySelector(".hero__cta").getBoundingClientRect(); return { ctaBottomShare: (cta.bottom - panel.top) / panel.height }; });
        assert.ok(layout.ctaBottomShare < 0.9, `the words end above the glow (${layout.ctaBottomShare.toFixed(2)} of the panel)`);
      } finally { await context.close(); }
    });
  }

  // The page's other text sits on flat paper; it is measured the same way, on the pixels behind it, in both themes.
  for (const theme of ["light", "dark"]) {
    test(`${theme}: the header, story and closing text are AA on what is painted behind them`, async () => {
      const { context, page } = await open({ theme });
      try {
        await page.evaluate(() => document.fonts.ready);
        const zones = [{ zone: "nav", selector: ".site-nav a" }, { zone: "sign in", selector: "#nav-signin" }];
        let results = await worstCaseContrastMany(page, zones, { frames: 2, intervalMs: 100 });
        for (const id of ["study", "build", "closing-title"]) {
          await page.locator(`#${id}`).scrollIntoViewIfNeeded();
          await page.waitForTimeout(150);
          // Sections fade and rise in as they arrive (the [data-reveal] entrances): measure once they have settled, not mid-entrance.
          await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running" || !animation.effect?.target?.closest?.("[data-reveal]")), null, { timeout: 5000 });
          results = results.concat(await worstCaseContrastMany(page, [{ zone: `${id} eyebrow`, selector: `#${id} .story__eyebrow` }, { zone: `${id} heading`, selector: `#${id} h2` }, { zone: `${id} text`, selector: `#${id} .story__copy > p:not(.story__eyebrow), #${id} li` }, { zone: `${id} caption`, selector: `#${id} figcaption` }, { zone: "closing text", selector: ".closing p" }], { frames: 2, intervalMs: 100 }));
        }
        assert.ok(results.length >= 8, `measured ${results.length} zones`);
        for (const { zone, ratio } of results) assert.ok(ratio >= 4.5, `${zone}: ${ratio}:1 is below 4.5:1`);
        console.log(`contrast ${theme} page text: lowest ${Math.min(...results.map((r) => r.ratio))}:1 over ${results.length} zones`);
      } finally { await context.close(); }
    });
  }

  test("Inter, and only Inter: on the heading, navigation, call to action and the model labels, from this site, with no other face loaded", async () => {
    const { context, page, requests } = await open();
    try {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(() => document.querySelector('[data-home-effect="orbit-showcase"]')?.dataset.homeEffectState === "live", null, { timeout: 25000 });
      await page.evaluate(() => { const t = document.querySelector(".osh-trk"); window.scrollTo({ top: t.getBoundingClientRect().top + scrollY - 72, behavior: "instant" }); });
      await page.waitForTimeout(800);
      const m = await page.evaluate(() => {
        const family = (sel) => getComputedStyle(document.querySelector(sel)).fontFamily;
        const rendersInter = (sel) => { const el = document.querySelector(sel); const s = getComputedStyle(el); return document.fonts.check(`${s.fontWeight} ${s.fontSize} "Inter Variable"`, el.textContent.trim().slice(0, 20)); };
        const targets = { heading: "h1", nav: ".site-nav a", cta: ".hero__cta", signin: "#nav-signin", modelTitle: ".osh-t2", modelThumb: ".osh-th span", footer: ".site-footer a" };
        return {
          families: Object.fromEntries(Object.entries(targets).map(([k, sel]) => [k, family(sel)])),
          renders: Object.fromEntries(Object.entries(targets).map(([k, sel]) => [k, rendersInter(sel)])),
          loaded: [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/["']/g, "")),
          heading: (() => { const s = getComputedStyle(document.querySelector("h1")); return { weight: s.fontWeight, size: parseFloat(s.fontSize), lineHeight: parseFloat(s.lineHeight) / parseFloat(s.fontSize), tracking: parseFloat(s.letterSpacing) / parseFloat(s.fontSize), style: s.fontStyle }; })(),
          body: (() => { const s = getComputedStyle(document.querySelector(".story__copy > p:not(.story__eyebrow)")); return { weight: s.fontWeight, size: parseFloat(s.fontSize) }; })(),
          modelWeights: [getComputedStyle(document.querySelector(".osh-t1")).fontWeight, getComputedStyle(document.querySelector(".osh-t2")).fontWeight],
        };
      });
      // Inter first, then the generic sans-serif. (The showcase's own stack appends "system-ui, sans-serif" after the page's; the generic
      // before it always resolves, so no named second family is ever reached.)
      for (const [k, f] of Object.entries(m.families)) assert.match(f, /^"Inter Variable", sans-serif(, system-ui, sans-serif)?$/, `${k} is set in Inter (${f})`);
      for (const [k, ok] of Object.entries(m.renders)) assert.ok(ok, `${k}: Inter is loaded for its text`);
      assert.deepEqual([...new Set(m.loaded)], ["Inter Variable"], `only Inter is loaded (${m.loaded})`);
      assert.equal(m.heading.weight, "500");
      assert.equal(m.heading.style, "normal", "upright");
      assert.ok(m.heading.size >= 32 && m.heading.size <= 56, `heading ${m.heading.size}px`);
      assert.ok(m.heading.lineHeight >= 1 && m.heading.lineHeight <= 1.06, `line height ${m.heading.lineHeight}`);
      assert.ok(Math.abs(m.heading.tracking + 0.025) < 0.002, `tracking ${m.heading.tracking}em`);
      assert.equal(m.body.weight, "400");
      assert.ok(m.body.size >= 16 && m.body.size <= 18, `body ${m.body.size}px`);
      assert.deepEqual(m.modelWeights, ["200", "600"], "the model titles keep a thin and a heavy line, without extra-bold");
      const fonts = requests.filter((u) => /\.(woff2?|ttf|otf)(\?|$)/.test(u) || /fonts\.(googleapis|gstatic)|typekit|cloudflare/.test(u));
      assert.ok(fonts.length >= 1, "a font file was requested");
      for (const u of fonts) assert.ok(u.startsWith(base), `same-origin font request: ${u}`);
      for (const u of fonts) assert.match(u, /\/fonts\/v1\/inter\/inter-latin(-ext)?-wght-normal\.woff2$/);
    } finally { await context.close(); }
  });

  for (const [label, width, height, touch] of [["desktop", 1440, 900, false], ["phone", 390, 844, true]]) {
    test(`${label}: the swap to Inter does not shift the first screen (layout shift under 0.01 while it loads)`, async () => {
      signedIn = false;
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
      await context.addInitScript(() => { window.__shift = 0; try { new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.__shift += e.value; }).observe({ type: "layout-shift", buffered: true }); } catch {} });
      try {
        const page = await context.newPage();
        await page.goto(`${base}/home`, { waitUntil: "networkidle" });
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(500);
        const m = await page.evaluate(() => ({ shift: window.__shift, inter: [...document.fonts].some((f) => f.status === "loaded" && /Inter/.test(f.family)) }));
        assert.ok(m.inter, "Inter loaded");
        assert.ok(m.shift < 0.01, `layout shift ${m.shift}`);
      } finally { await context.close(); }
    });
  }

  test("if the font fails to load, the page is still legible in the generic sans-serif", async () => {
    const { context, page, problems } = await open({ blockFonts: true });
    try {
      const m = await page.evaluate(() => ({ loaded: [...document.fonts].filter((f) => f.status === "loaded").length, heading: document.querySelector("h1").getBoundingClientRect(), lead: document.querySelector(".hero__lead").getBoundingClientRect(), cta: document.querySelector(".hero__cta").getBoundingClientRect() }));
      assert.equal(m.loaded, 0, "no font loaded");
      for (const box of [m.heading, m.lead, m.cta]) assert.ok(box.width > 100 && box.height > 20 && box.bottom <= 900, "the hero's words and button are laid out on the first screen");
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });

  test("1440x900: the headline is two balanced lines, and the hero is an inset panel with rounded corners", async () => {
    const { context, page } = await open();
    try {
      await page.evaluate(() => document.fonts.ready);
      const m = await page.evaluate(() => {
        const h1 = document.querySelector("h1");
        const range = document.createRange(); range.selectNodeContents(h1);
        const lines = [...new Set([...range.getClientRects()].map((r) => Math.round(r.top)))];
        const panel = document.querySelector(".hero__panel"); const r = panel.getBoundingClientRect();
        return { lines: lines.length, left: Math.round(r.left), right: Math.round(innerWidth - r.right), height: Math.round(r.height), radius: getComputedStyle(panel).borderTopLeftRadius };
      });
      assert.equal(m.lines, 2, "two lines");
      assert.deepEqual([m.left, m.right], [16, 16], "16px from each edge");
      assert.equal(m.radius, "16px");
      assert.ok(m.height >= 640 && m.height <= 720, `hero ${m.height}px tall`);
    } finally { await context.close(); }
  });

  for (const [label, width, height] of [["smallest phone", 320, 568], ["phone landscape", 844, 390]]) {
    test(`${label} (${width}x${height}): the heading and the button are on the first screen`, async () => {
      const { context, page } = await open({ width, height, touch: true });
      try {
        await page.evaluate(() => document.fonts.ready);
        const m = await page.evaluate(() => ({ h1: document.querySelector("h1").getBoundingClientRect().top, cta: document.querySelector(".hero__cta").getBoundingClientRect().bottom, view: innerHeight }));
        assert.ok(m.h1 >= 64, "below the header");
        assert.ok(m.cta <= m.view, `the button ends at ${Math.round(m.cta)}px of ${m.view}px`);
      } finally { await context.close(); }
    });
  }

  for (const theme of ["light", "dark"]) {
    test(`${theme}: the Study and Build stories show real captures in the matching theme, captioned, and load when reached`, async () => {
      const { context, page } = await open({ theme });
      try {
        for (const id of ["study", "build"]) {
          await page.locator(`#${id}`).scrollIntoViewIfNeeded();
          const img = page.locator(`#${id} .story__art--${theme}`);
          await img.waitFor({ state: "visible" });
          await page.waitForFunction((sel) => { const el = document.querySelector(sel); return el.complete && el.naturalWidth > 0; }, `#${id} .story__art--${theme}`, { timeout: 10000 });
          assert.equal(await page.locator(`#${id} .story__art--${theme === "light" ? "dark" : "light"}`).isVisible(), false, "the other theme's capture is hidden");
          assert.ok((await img.getAttribute("alt")).length > 40, "described");
        }
        assert.match(await page.locator("#build figcaption").textContent(), /^Example project/);
        assert.match(await page.locator("#build .story__copy").textContent(), /Not every request works on the first try/);
        assert.match(await page.locator("#study figcaption").textContent(), /example notes/);
      } finally { await context.close(); }
    });
  }

  test("reduced motion: nothing transitions, the showcase does not pin, and every section is readable", async () => {
    const { context, page, problems } = await open({ reducedMotion: "reduce" });
    try {
      await page.waitForFunction(() => document.querySelector('[data-home-effect="orbit-showcase"]')?.dataset.homeEffectState === "live", null, { timeout: 25000 });
      const m = await page.evaluate(() => ({
        cta: getComputedStyle(document.querySelector(".hero__cta")).transitionDuration,
        track: document.querySelector(".osh-trk").getBoundingClientRect().height,
        root: document.querySelector(".osh-root").getBoundingClientRect().height,
        titles: [...document.querySelectorAll(".osh-t2")].map((el) => el.textContent),
      }));
      assert.match(m.cta, /^(0s|1e-05s|0\.00001s)$/, `no transition (${m.cta})`);
      assert.equal(Math.round(m.track), Math.round(m.root), "the showcase is one stage tall: nothing to scroll through");
      assert.ok(m.titles.length >= 7, "every model is there");
      for (const id of ["hero-title", "models-title", "study-title", "build-title", "closing-title"]) assert.ok(await page.locator(`#${id}`).isVisible() || (await page.locator(`#${id}`).scrollIntoViewIfNeeded(), await page.locator(`#${id}`).isVisible()), id);
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });

  test("the old homepage is gone: no background effect, no glass logo, no features slideshow, and no reference site's words or files", async () => {
    const { context, page, requests } = await open();
    try {
      for (const sel of [".splash-bg", "[data-home-effect='splash-cursor']", "[data-home-effect='logo-reveal']", "#showcase", "#presenter", ".hero__mark"]) assert.equal(await page.locator(sel).count(), 0, sel);
      assert.deepEqual(await page.locator("[data-home-effect]").evaluateAll((els) => els.map((el) => el.dataset.homeEffect)), ["orbit-showcase"]);
      const html = fs.readFileSync(path.join(dist, "home/index.html"), "utf8");
      assert.doesNotMatch(html, /cloudflare|STK Bureau|Aper[cç]u/i);
      assert.equal(requests.filter((u) => !u.startsWith(base)).length, 0, `no third-party requests (${requests.filter((u) => !u.startsWith(base))})`);
      // Terms, Privacy, support and the other footer links are kept.
      for (const href of ["/terms", "/privacy", "/guarantee", "/account-deletion", "mailto:support@vibhavgpt.com"]) assert.equal(await page.locator(`footer a[href='${href}']`).count(), 1, href);
    } finally { await context.close(); }
  });
});
