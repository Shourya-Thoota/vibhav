// The chat's reading backdrop (owner report, 2026-11-13): the translucent scrim behind the messages ended in a hard horizontal line partway
// down the screen, because it was sized to the conversation column and stopped where the last message did. Now one liquid-glass layer
// (translucent paper + soft backdrop blur) covers the whole chat viewport, edge to edge and top to bottom, on a short chat and on the empty
// new-chat screen, in both skies, at 1280px and 375px. Checked three ways: the layer's own geometry, its style (no mask, a blur), and the
// pixels (no step anywhere down the screen where an edge would be). Text contrast over it is test/browser-readability.test.js.
// Emulated Chromium against the built app. With GLASS_SHOTS_DIR set, it saves the four screenshots there.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "@playwright/test";
import sharp from "sharp";
import { serve, systemBrowser, CONVERSATION_ID } from "../scripts/design-capture.mjs";

const skip = fs.existsSync(path.resolve("frontend/dist/index.html")) ? false : "frontend/dist is not built";
const SHOTS = process.env.GLASS_SHOTS_DIR || null;
let browser; let server; let base;
test.before(async () => {
  if (skip) return;
  // Software WebGL, as in browser-chat-topography.test.js: without it a headless browser may draw no lines, and there is nothing to measure.
  browser = await chromium.launch({ headless: true, executablePath: systemBrowser(), args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"] });
  server = serve({ signedIn: true, emptyLibrary: false, images: false, onboarding: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
});
test.after(async () => { await browser?.close(); server?.close(); });

// The route can be quiet before the history and mobile header have painted.
// Measure the requested state after fonts and header transitions have settled.
async function waitForChatLayout(page, empty) {
  const target = empty ? ".chat__scroll[data-empty]" : ".chat__scroll:not([data-empty]) .chat__thread .turn";
  await page.locator(target).first().waitFor({ state: "visible", timeout: 30_000 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    const painted = () => new Promise(resolve => requestAnimationFrame(resolve));
    await painted();
    const bar = document.querySelector(".topbar-mobile");
    const transitions = bar?.getAnimations().filter(animation => animation instanceof CSSTransition) ?? [];
    await Promise.allSettled(transitions.map(animation => animation.finished));
    await painted();
  });
}

async function open({ width, sky, short = true }) {
  const height = width < 500 ? 812 : 900;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: sky, reducedMotion: "reduce", ...(width < 500 ? { isMobile: true, hasTouch: true } : {}) });
  await context.addInitScript((s) => { localStorage.setItem("vibhavgpt-theme", s); localStorage.setItem("vibhavgpt-theme-chosen", "1"); localStorage.setItem("vibhavgpt-motion", "reduce"); }, sky);
  const page = await context.newPage();
  // A short conversation: two turns, so the thread ends well above the message box (where the old scrim stopped in a hard line).
  if (short) {
    await page.route(`**/api/chat/conversations/${CONVERSATION_ID}*`, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      return route.fulfill({ json: { ...body, history: (body.history ?? []).slice(0, width < 500 ? 1 : 2) } });
    });
  }
  await page.goto(`${base}/app/chat?conversation=${CONVERSATION_ID}`, { waitUntil: "networkidle" });
  await waitForChatLayout(page, false);
  return { context, page, height };
}

const glassState = (page) => page.evaluate(() => {
  // The glass is the chat column's ::after (.workspace__main): from the very top of the screen to the very bottom.
  const chat = document.querySelector(".workspace__main");
  const s = getComputedStyle(chat, "::after");
  const box = chat.getBoundingClientRect();
  // Where the visible conversation ends: the bottom of its last turn (the thread element itself stretches to fill the pane).
  const turns = document.querySelectorAll(".chat__thread .turn");
  const thread = turns.length ? turns[turns.length - 1].getBoundingClientRect() : null;
  return {
    on: document.querySelector(".workspace")?.dataset.topography === "on",
    content: s.content, position: s.position, top: s.top, right: s.right, bottom: s.bottom, left: s.left, zIndex: s.zIndex, pointerEvents: s.pointerEvents,
    mask: s.maskImage ?? s.webkitMaskImage, backdrop: s.backdropFilter || s.webkitBackdropFilter, background: s.backgroundColor,
    chat: { top: box.top, bottom: box.bottom, left: box.left, right: box.right },
    threadBottom: thread?.bottom ?? null,
    viewport: { width: innerWidth, height: innerHeight },
    threadScrim: getComputedStyle(document.querySelector(".chat__thread") ?? chat, "::before").content,
  };
});

// The largest jump in average colour from one pixel row to the next, across the chat's full width, in the empty band between the
// last message and the message box: a scrim edge is a step across every column at once, while the blurred lines are not. The screenshot
// is decoded by the browser's own canvas (no image library needed).
async function largestRowStep(page, shot, { left, right, top, bottom }) {
  return page.evaluate(async ({ data, left, right, top, bottom }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const scale = img.naturalWidth / innerWidth;
    const x0 = Math.max(0, Math.round(left * scale)); const x1 = Math.min(canvas.width, Math.round(right * scale));
    const y0 = Math.max(0, Math.round(top * scale)); const y1 = Math.min(canvas.height, Math.round(bottom * scale));
    const px = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
    const w = x1 - x0;
    const means = [];
    for (let y = 0; y < y1 - y0; y += 1) {
      let sum = 0; let n = 0;
      for (let x = 0; x < w; x += 2) { const i = (w * y + x) * 4; sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; n += 1; }
      means.push(sum / n);
    }
    let step = 0;
    for (let i = 1; i < means.length; i += 1) step = Math.max(step, Math.abs(means[i] - means[i - 1]));
    return { step, rows: means.length };
  }, { data: shot.toString("base64"), left, right, top, bottom });
}

for (const width of [1280, 375]) {
  for (const sky of ["light", "dark"]) {
    test(`${width}px, ${sky}: one glass layer covers the whole chat viewport, with no edge anywhere down the screen`, { skip }, async () => {
      const { context, page, height } = await open({ width, sky });
      const g = await glassState(page);
      assert.equal(g.on, true, "the contour background is on");
      assert.equal(g.content, "\"\"", "the glass exists");
      assert.deepEqual([g.position, g.top, g.right, g.bottom, g.left], ["absolute", "0px", "0px", "0px", "0px"], "it fills the chat viewport");
      assert.equal(g.zIndex, "-1", "behind every message and control");
      assert.equal(g.pointerEvents, "none");
      assert.equal(g.mask, "none", "no feathered or partial mask");
      assert.match(g.backdrop, /blur\(1\.5px\)/, "a soft backdrop blur");
      // color-mix() computes to color(srgb r g b / a); an rgba() form is accepted too. Either way the alpha is below 1: translucent.
      const alpha = Number((g.background.match(/\/\s*([\d.]+)\)$/) ?? g.background.match(/rgba\([^)]*,\s*([\d.]+)\)$/) ?? [])[1]);
      assert.ok(alpha > 0.3 && alpha < 1, `translucent, so the lines show through (${g.background})`);
      assert.equal(g.threadScrim, "none", "the old column scrim is gone");
      assert.ok(g.chat.top <= 0.5 && Math.abs(g.chat.bottom - height) <= 1, `the glass runs from the very top of the screen to the very bottom (${JSON.stringify(g.chat)})`);
      // Nothing near the top paints a second, different glass over it (that made a seam under the phone's top bar).
      const topbar = await page.evaluate(() => { const el = document.querySelector(".topbar-mobile"); if (!el || !el.getBoundingClientRect().height) return null; const s = getComputedStyle(el); return { bg: s.backgroundColor, bf: s.backdropFilter }; });
      if (topbar) assert.deepEqual(topbar, { bg: "rgba(0, 0, 0, 0)", bf: "none" }, "the phone's top bar sits on the one glass");
      assert.ok(Math.abs(g.chat.right - width) <= 1, "and to the right edge");
      // The pixels: from just above the last message's end to just above the message box, there is no step a scrim edge would make.
      const composerTop = await page.locator(".composer").first().evaluate((el) => el.getBoundingClientRect().top);
      assert.ok(g.threadBottom !== null && g.threadBottom < composerTop - 40, "the short thread ends well above the message box");
      // The corner buddy (Buddy Phase 2) floats over the chat and, on a phone, rises into this band above the message box. It is drawn
      // on top of the glass, not part of it, so it is hidden while the glass itself is measured.
      await page.addStyleTag({ content: ".buddy-dock, .buddy-tab { display: none !important; }" });
      // Two frames, so the screenshot is of the page as it is painted without it.
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const band = await largestRowStep(page, await page.screenshot(), { left: g.chat.left + 8, right: g.chat.right - 8, top: g.threadBottom + 6, bottom: composerTop - 12 });
      assert.ok(band.rows > 20, `a band to measure (${band.rows} rows)`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `chat-glass-${width}-${sky}.png`) });
      // Measured in the widest run of columns at the top that no control (tabs, buttons, icons) or message crosses, so only the
      // backdrop is in it.
      // Rows: from the top of the screen to just above the first message, which takes in the bottom edge of the tabs bar or the phone's
      // top bar, where a second layer would have made its seam.
      const free = await page.evaluate(({ left, right }) => {
        const firstTurn = Math.min(...[...document.querySelectorAll(".chat__thread .turn")].map((el) => el.getBoundingClientRect().top), 110);
        const bottom = Math.max(30, Math.min(110, firstTurn - 4));
        // Visible controls only (the closed phone drawer's scrim is an invisible full-screen button).
        const visible = (el) => { const s = getComputedStyle(el); return s.visibility !== "hidden" && Number(s.opacity) > 0 && s.display !== "none"; };
        const taken = [...document.querySelectorAll("button, a, [role=tab], .mode-tabs, img, svg")].filter(visible)
          .map((el) => el.getBoundingClientRect()).filter((b) => b.width && b.height && b.top < bottom && b.bottom > 0).map((b) => [b.left - 6, b.right + 6]);
        let best = [left, left]; let x = left;
        for (const [a, b] of [...taken.sort((p, q) => p[0] - q[0]), [right, right]]) {
          if (a - x > best[1] - best[0]) best = [x, Math.min(a, right)];
          x = Math.max(x, b);
        }
        return { cols: best, bottom };
      }, { left: g.chat.left + 4, right: g.chat.right - 4 });
      assert.ok(free.cols[1] - free.cols[0] >= 16, `a control-free strip at the top (${JSON.stringify(free)})`);
      const topBand = await largestRowStep(page, await page.screenshot(), { left: free.cols[0], right: free.cols[1], top: 2, bottom: free.bottom });
      assert.ok(topBand.step < 3, `${width}px ${sky}: no seam at the top of the screen (largest row-to-row step ${topBand.step.toFixed(2)} of 255)`);
      assert.ok(band.step < 3, `${width}px ${sky}: no hard line (largest row-to-row step ${band.step.toFixed(2)} of 255)`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `chat-glass-${width}-${sky}.png`) });
      await context.close();
    });
  }
}

// The empty landing screen (before any message) has no glass at all: the contour background shows crisp and unobstructed. It appears
// as soon as a message is sent and the conversation view has it.
for (const width of [1280, 375]) {
  for (const sky of ["light", "dark"]) {
    test(`${width}px, ${sky}: the empty landing screen has no glass; it appears across the whole viewport once a message is sent`, { skip }, async () => {
      const context = await browser.newContext({ viewport: { width, height: width < 500 ? 812 : 900 }, colorScheme: sky, reducedMotion: "reduce", ...(width < 500 ? { isMobile: true, hasTouch: true } : {}) });
      await context.addInitScript((s) => { localStorage.setItem("vibhavgpt-theme", s); localStorage.setItem("vibhavgpt-theme-chosen", "1"); localStorage.setItem("vibhavgpt-motion", "reduce"); }, sky);
      const page = await context.newPage();
      await page.route("**/api/chat/stream", (route) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: `event: complete\ndata: ${JSON.stringify({ reply: "Hello.", modelKey: "lumen", messageId: "m1", userMessageId: "u1", conversationId: "00000000-0000-4000-8000-000000000001", sources: [], activitySummary: [] })}\n\n` }));
      await page.goto(`${base}/app/chat`, { waitUntil: "networkidle" });
      await waitForChatLayout(page, true);
      const landing = await glassState(page);
      assert.equal(await page.locator(".chat__scroll[data-empty]").count(), 1, "the landing screen");
      assert.equal(landing.content, "none", "no glass on the landing screen");
      const topbar = await page.evaluate(() => { const el = document.querySelector(".topbar-mobile"); return el && el.getBoundingClientRect().height ? getComputedStyle(el).backdropFilter : null; });
      if (topbar !== null) assert.notEqual(topbar, "none", "the phone's top bar keeps its own look on the landing screen");
      await page.locator(".composer__input").first().fill("Hello");
      await page.locator('button[aria-label="Send message"]').first().click();
      await waitForChatLayout(page, false);
      const active = await glassState(page);
      assert.deepEqual([active.content, active.position, active.top, active.bottom, active.mask], ["\"\"", "absolute", "0px", "0px", "none"], "the full glass once the conversation has a message");
      assert.match(active.backdrop, /blur\(1\.5px\)/);
      await context.close();
    });
  }
}

// The lines themselves stay visible in a conversation (owner report, 2026-12-15): the layer was on, but the glass over it blurred lines about
// a pixel wide until the background looked missing as soon as a message was sent. Checked in the pixels, while a reply is being planned and
// while it streams, from a stream held open so the reply really is in progress. Nothing here reaches a model.
async function heldReply() {
  let write = null; let end = null;
  const held = http.createServer((req, res) => {
    if (!req.url.startsWith("/api/chat/stream")) return server.emit("request", req, res);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    write = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    end = () => res.end();
    write("reply", { replyId: "held-reply", detachable: true });
    return write("status", { phase: "doc_planning" });
  });
  await new Promise((resolve) => held.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${held.address().port}`, send: (...args) => write(...args), close: () => { end?.(); held.closeAllConnections(); held.close(); } };
}
// Background only, beside the conversation: it stops short of x = 407, where the messages' own soft edge begins.
const STRIP = { x: 262, y: 250, width: 130, height: 500 };
// How much line detail the background adds in that strip: the average pixel-to-pixel change of the
// picture with the background minus the picture without it. A smooth smear scores near 0.
async function lineDetail(page) {
  const shot = async () => sharp(await page.screenshot({ clip: STRIP })).greyscale().raw().toBuffer({ resolveWithObject: true });
  const on = await shot();
  const hide = await page.addStyleTag({ content: ".chat-topography { visibility: hidden !important; }" });
  const off = await shot();
  await hide.evaluate((node) => node.remove());
  await page.screenshot({ clip: STRIP }); // the first frame after the background is shown again can still be the one without it
  const { width } = on.info;
  let sum = 0; let count = 0;
  for (let i = width; i < on.data.length; i += 1) { sum += Math.abs((on.data[i] - off.data[i]) - (on.data[i - width] - off.data[i - width])); count += 1; }
  return sum / count;
}
// Software rendering is slow and the drawing code loads on demand, so a measurement waits for a frame that clears `least`, up to 15 s.
async function settledDetail(page, least) {
  const deadline = Date.now() + 15_000;
  let detail = await lineDetail(page);
  while (detail <= least && Date.now() < deadline) { await page.waitForTimeout(500); detail = Math.max(detail, await lineDetail(page)); }
  return detail;
}
// The background's WebGL draw calls over `ms`, and the largest change in any colour value (0-255) of the strip between its two ends.
async function motionOver(page, ms) {
  const strip = async () => sharp(await page.screenshot({ clip: STRIP })).removeAlpha().raw().toBuffer();
  const first = await strip();
  const start = await page.evaluate(() => window.__draws);
  await page.waitForTimeout(ms);
  const draws = await page.evaluate((from) => window.__draws - from, start);
  const last = await strip();
  return { draws, change: first.reduce((most, value, i) => Math.max(most, Math.abs(value - last[i])), 0) };
}
// Two screenshots of the same still frame can differ by one level of software-renderer rounding; lines that move change far more (the control).
const ROUNDING = 2;
async function duringReply(t, { sky, storage = {}, reducedMotion = "reduce" }) {
  const held = await heldReply();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: sky, reducedMotion });
  t.after(async () => { held.close(); await context.close(); });
  await context.addInitScript((entries) => { for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value); }, { "vibhavgpt-theme": sky, "vibhavgpt-theme-chosen": "1", ...storage });
  await context.addInitScript(() => {
    // The app leaves the background off on a machine with 2 cores or 2 GB (readEnvironment's lowPower), which is what the CI runner is: the
    // canvas would never appear there however long a test waits. These tests are about the lines, so they present an ordinary computer.
    for (const [name, value] of [["hardwareConcurrency", 8], ["deviceMemory", 8]]) Object.defineProperty(Navigator.prototype, name, { get: () => value, configurable: true });
    window.__draws = 0;
    for (const name of ["drawArrays", "drawArraysInstanced"]) {
      const original = WebGL2RenderingContext.prototype[name];
      WebGL2RenderingContext.prototype[name] = function (...args) { window.__draws += 1; return original.apply(this, args); };
    }
  });
  const page = await context.newPage();
  await page.goto(`${held.url}/app/chat`, { waitUntil: "networkidle" });
  await page.locator(".chat__scroll[data-empty]").waitFor({ timeout: 15_000 });
  const settle = () => page.waitForTimeout(1200);
  return { page, settle,
    plan: async () => {
      await page.locator(".composer__input").first().fill("Create a worksheet.");
      await page.keyboard.press("Enter");
      await page.getByText(/Planning the document/).first().waitFor({ timeout: 15_000 });
      await settle();
    },
    stream: async () => {
      held.send("delta", { text: "A simulated reply that is still being written." });
      await page.getByText(/still being written/).first().waitFor({ timeout: 15_000 });
      await settle();
    } };
}
for (const sky of ["light", "dark"]) {
  test(`${sky}, reduced motion: the contour lines stay visible and still while the document is planned and while the reply streams`, { skip }, async (t) => {
    const { page, settle, plan, stream } = await duringReply(t, { sky });
    await page.locator(".chat-topography canvas").waitFor({ state: "attached", timeout: 20_000 });
    await settle();
    const idle = await settledDetail(page, 0.5);
    assert.ok(idle > 0.5, `the lines are drawn on the landing screen (${idle.toFixed(3)})`);
    for (const [state, reach] of [["planning", plan], ["streaming", stream]]) {
      await reach();
      const detail = await settledDetail(page, idle * 0.15);
      t.diagnostic(`${state}: ${(detail / idle).toFixed(3)} of idle`);
      assert.ok(detail / idle > 0.15, `${state}: the lines keep their shape under the glass (${(detail / idle).toFixed(3)} of the landing screen's detail)`);
      const motion = await motionOver(page, 2500);
      t.diagnostic(`${state}: ${motion.draws} draws in 2.5 s, largest change ${motion.change}/255`);
      assert.equal(motion.draws, 0, `${state}: nothing is redrawn`);
      assert.ok(motion.change <= ROUNDING, `${state}: the lines do not move (largest change ${motion.change}/255)`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `contours-${state}-${sky}.png`) });
    }
  });
}
// The control for the stillness checks above: with motion allowed, the same counter and the same strip do see the lines move in both states.
test("motion allowed: the contour lines do move while the document is planned and while the reply streams", { skip }, async (t) => {
  const { page, plan, stream } = await duringReply(t, { sky: "light", reducedMotion: "no-preference" });
  await page.waitForFunction(() => window.__draws > 0, null, { timeout: 20_000 });
  for (const [state, reach] of [["planning", plan], ["streaming", stream]]) {
    await reach();
    const motion = await motionOver(page, 2500);
    t.diagnostic(`${state}: ${motion.draws} draws in 2.5 s, largest change ${motion.change}/255`);
    assert.ok(motion.draws > 0, `${state}: it draws`);
    assert.ok(motion.change > ROUNDING * 4, `${state}: the picture changes (largest change ${motion.change}/255)`);
  }
});
// A browser can take the graphics context away (a driver reset, too many contexts, a GPU process restart) and give it back empty. The lines
// must come back with it, still or moving, and as often as it happens. They used to stay gone until the page was reloaded.
for (const reducedMotion of ["reduce", "no-preference"]) {
  test(`${reducedMotion === "reduce" ? "reduced motion" : "motion allowed"}: the contour lines come back after the graphics context is lost and restored, twice`, { skip }, async (t) => {
    const { page, settle } = await duringReply(t, { sky: "light", reducedMotion });
    await page.waitForFunction(() => window.__draws > 0, null, { timeout: 20_000 });
    await settle();
    assert.ok(await settledDetail(page, 0.5) > 0.5, "the lines are drawn to begin with");
    for (const round of [1, 2]) {
      const before = await page.evaluate(async () => {
        const canvas = document.querySelector(".chat-topography canvas");
        const extension = canvas.getContext("webgl2").getExtension("WEBGL_lose_context");
        const next = (name) => new Promise((resolve) => canvas.addEventListener(name, resolve, { once: true }));
        const lost = next("webglcontextlost");
        extension.loseContext();
        await lost;
        // The browser only allows a restore once the lost event has finished.
        await new Promise((resolve) => setTimeout(resolve, 100));
        const restored = next("webglcontextrestored");
        const draws = window.__draws;
        extension.restoreContext();
        await restored;
        return draws;
      });
      await page.waitForFunction((from) => window.__draws > from, before, { timeout: 20_000 });
      await settle();
      assert.equal(await page.evaluate(() => document.querySelector(".chat-topography canvas").getContext("webgl2").isContextLost()), false, `round ${round}: the restored context is kept`);
      const detail = await settledDetail(page, 0.5);
      assert.ok(detail > 0.5, `round ${round}: the lines are drawn again (${detail.toFixed(3)})`);
      if (reducedMotion === "no-preference") assert.ok((await motionOver(page, 2500)).draws > 0, `round ${round}: they keep moving`);
    }
    // Leaving Chat for Image removes the background, and then its context is given back.
    await page.evaluate(() => { window.__gl = document.querySelector(".chat-topography canvas").getContext("webgl2"); });
    await page.getByRole("tab", { name: "Image", exact: true }).first().click();
    await page.waitForFunction(() => !document.querySelector(".chat-topography") && window.__gl.isContextLost(), null, { timeout: 20_000 });
  });
}
test("Chat background off: no lines and no glass on the landing screen, while planning or while streaming", { skip }, async (t) => {
  const { page, settle, plan, stream } = await duringReply(t, { sky: "light", storage: { "vibhavgpt-chat-topography": "off" } });
  for (const reach of [settle, plan, stream]) {
    await reach();
    assert.equal(await page.locator(".chat-topography").count(), 0);
    assert.equal((await glassState(page)).content, "none");
  }
});
