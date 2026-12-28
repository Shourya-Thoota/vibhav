// The indicator for replies in other chats (roadmap 35, 2026-12-23): it names the chat, the whole row opens it, a running reply can be
// stopped from it, and it says "ready" or "failed" when the reply really ends, instead of just vanishing. Needs `npm run build` in frontend/.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { chromium } from "@playwright/test";
import { serve, systemBrowser, CONVERSATION_ID } from "../scripts/design-capture.mjs";

const executablePath = systemBrowser();
const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const A = { replyId: "11111111-1111-4111-8111-111111111111", conversationId: CONVERSATION_ID, mode: "chat", title: "Kyoto in four days", phase: "thinking" };
const B = { replyId: "22222222-2222-4222-8222-222222222222", conversationId: OTHER, mode: "chat", title: "A very long chat name that cannot possibly fit on a phone without being cut short", phase: "thinking" };

const state = {};
let browser;
let server;
let base;
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  const delegate = serve({ signedIn: true }).listeners("request")[0];
  server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const json = (status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    if (url.pathname === "/api/chat/replies") {
      const known = (url.searchParams.get("known") ?? "").split(",");
      return json(200, { replies: state.running.map((entry) => ({ startedAt: "2026-12-23T10:00:00.000Z", ...entry })), finished: state.finished.filter((entry) => known.includes(entry.replyId)), interrupted: [] });
    }
    const stop = url.pathname.match(/^\/api\/chat\/replies\/([^/]+)\/stop$/);
    if (stop) {
      state.stops.push(stop[1]);
      if (state.stopFails) return json(500, { error: "no" });
      state.finished.push({ ...state.running.find((entry) => entry.replyId === stop[1]), outcome: "stopped" });
      state.running = state.running.filter((entry) => entry.replyId !== stop[1]);
      return json(200, { stopped: true });
    }
    if (/^\/api\/chat\/replies\/[^/]+\/events$/.test(url.pathname)) return json(404, { error: "gone" });
    if (url.pathname === "/api/chat/stream") { state.sends += 1; return json(500, {}); }
    return delegate(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.closeAllConnections?.(); server?.close(); });

async function open(width, theme, fields) {
  Object.assign(state, { running: [], finished: [], stops: [], stopFails: false, sends: 0 }, fields);
  const context = await browser.newContext({ viewport: { width, height: 860 }, reducedMotion: "reduce", hasTouch: width < 700 });
  await context.addInitScript((value) => { localStorage.setItem("vibhavgpt-theme", value); localStorage.setItem("vibhavgpt-theme-chosen", "1"); }, theme);
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${base}/app/image`, { waitUntil: "domcontentloaded" });
  await page.locator(".background-task").first().waitFor({ timeout: 15000 });
  return { context, page, problems };
}
const poll = (page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));

for (const [width, theme] of [[1280, "light"], [375, "dark"]]) {
  test(`${width}px ${theme}: each running reply is named and fits, and says ready or failed when it ends`, { skip }, async () => {
    const { context, page, problems } = await open(width, theme, { running: [A, B] });
    try {
      assert.equal(await page.locator(".background-task").count(), 2, "both replies are listed, not only the first");
      assert.match(await page.locator(".background-tasks").innerText(), /Kyoto in four days/);
      const layout = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - innerWidth,
        rows: [...document.querySelectorAll(".background-task")].map((row) => {
          const box = (selector) => { const { width: w, height: h, right } = row.querySelector(selector).getBoundingClientRect(); return { w, h, right }; };
          return { open: box(".background-task__open"), stop: box(".background-task__action") };
        }),
        colours: [...document.querySelectorAll(".background-task strong")].map((node) => getComputedStyle(node).color),
      }));
      assert.ok(layout.overflow <= 0, `nothing runs off the side (${layout.overflow}px)`);
      for (const row of layout.rows) {
        assert.ok(row.stop.right <= width, "Stop stays on screen beside a long name");
        if (width < 700) assert.ok(row.open.h >= 44 && row.stop.w >= 44 && row.stop.h >= 44, `touch targets (${JSON.stringify(row)})`);
      }

      state.running = [];
      state.finished = [{ ...A, outcome: "ready" }, { ...B, outcome: "failed" }];
      await poll(page);
      await page.locator('.background-task[data-state="ready"]').waitFor({ timeout: 5000 });
      assert.match(await page.locator('.background-task[data-state="ready"]').innerText(), /Reply ready\s+Kyoto in four days/);
      assert.match(await page.locator('.background-task[data-state="failed"]').innerText(), /Reply failed/);
      await page.getByRole("button", { name: /^Dismiss: Reply failed/ }).click();
      assert.equal(await page.locator('.background-task[data-state="failed"]').count(), 0);

      // Anywhere on the row opens the right chat, and the notice is then answered.
      await page.locator('.background-task[data-state="ready"] .background-task__open').click({ position: { x: 12, y: 12 } });
      await page.waitForURL(new RegExp(`conversation=${CONVERSATION_ID}`), { timeout: 10000 });
      await page.waitForFunction(() => !document.querySelector(".background-task"), null, { timeout: 5000 });
      assert.equal(state.sends, 0, "opening a chat never sends anything");
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });

  test(`${width}px ${theme}: Stop ends that reply only; a stop the server refuses says it is still running`, { skip }, async () => {
    const { context, page, problems } = await open(width, theme, { running: [A, B], stopFails: true });
    try {
      const row = page.locator(`.background-task[data-reply="${A.replyId}"]`);
      await page.getByRole("button", { name: "Stop this reply: Kyoto in four days" }).click();
      await row.getByText("Still running").waitFor({ timeout: 5000 });
      state.stopFails = false;
      await page.getByRole("button", { name: "Stop this reply: Kyoto in four days" }).click();
      await row.waitFor({ state: "detached", timeout: 5000 });
      assert.deepEqual(state.stops, [A.replyId, A.replyId]);
      assert.equal(await page.locator(".background-task").count(), 1, "the other reply carries on, and a stopped one is not called ready or failed");
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });
}
