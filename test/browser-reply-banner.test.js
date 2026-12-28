// The "reply in another chat" banner (2026-11-21), in a real browser against the built app. A small server in front of the shared design
// fixture plays /api/chat/stream as the real route does, and lists the running reply on GET /api/chat/replies as the real registry does
// (a new chat's reply with no conversation until its message is saved). A brand-new chat's own reply, polled throughout, never shows the
// "in another chat" banner; leaving chat A while its reply runs does show it, with Open chat, and it goes when the reply ends.
// Needs `npm run build` in frontend/ first.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { chromium } from "@playwright/test";
import { serve, systemBrowser, CONVERSATION_ID } from "../scripts/design-capture.mjs";

const executablePath = systemBrowser();
const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;
const NEW_CONVERSATION = "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d";

// What the stream plays, and the registry GET /api/chat/replies reads.
const state = { script: "activity", running: new Map(), replyPolls: 0 };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let browser; let server; let base;
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  const fixture = serve({ signedIn: true, emptyLibrary: false });
  const delegate = fixture.listeners("request")[0];
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/api/chat/replies" && req.method === "GET") {
      state.replyPolls += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ replies: [...state.running.values()] }));
    }
    if (url.pathname === "/api/chat/stream" && req.method === "POST") {
      let raw = ""; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw || "{}");
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      let seq = 0;
      const send = (event, data) => { if (!res.writableEnded) res.write(`id: ${++seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
      const replyId = `reply-${Date.now()}`;
      const conversationId = body.conversationId ?? NEW_CONVERSATION;
      // Listed as running from its start; a new chat's reply has no conversation until the message is saved.
      state.running.set(replyId, { replyId, conversationId: body.conversationId ?? null, mode: "chat", startedAt: new Date().toISOString(), phase: "preparing" });
      send("reply", { replyId, detachable: true });
      const finish = (reply) => {
        state.running.delete(replyId);
        send("complete", { reply, conversationId, messageId: `m-${replyId}`, modelKey: "lumen", sources: [], activitySummary: [] });
        res.end();
      };
      if (state.script === "activity") {
        send("status", { phase: "thinking" });
        await pause(150);
        send("conversation", { conversationId });
        state.running.get(replyId).conversationId = conversationId;
        send("delta", { text: "I'll check your Google Drive first. " });
        await pause(300);
        send("status", { phase: "plugin_endpoint" });
        send("status", { phase: "connector_reading", service: "Google Drive" });
        await pause(2_600);
        send("status", { phase: "connector_done", service: "Google Drive" });
        send("status", { phase: "responding" });
        await pause(1_400);
        send("delta", { reset: true });
        send("delta", { text: "Your Drive has three trip plans. " });
        await pause(100);
        return finish("Your Drive has three trip plans.");
      }
      // "long": a reply that keeps running for a while, its conversation saved half a second in.
      send("status", { phase: "thinking" });
      await pause(500);
      send("conversation", { conversationId });
      state.running.get(replyId).conversationId = conversationId;
      await pause(state.longMs ?? 6_000);
      return finish("Done.");
    }
    return delegate(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.close(); });

async function openChat(route, width = 1280) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${base}${route}`, { waitUntil: "networkidle" });
  await page.locator(".composer textarea").first().waitFor({ timeout: 20000 });
  // Every banner and pill the page ever shows, as it shows them.
  await page.evaluate(() => {
    window.__seen = { banner: [], pill: [] };
    const look = () => {
      const banner = document.querySelector(".background-task");
      if (banner) window.__seen.banner.push(banner.textContent);
      const pill = document.querySelector(".thinking-tool--after-text");
      if (pill) window.__seen.pill.push(pill.textContent);
    };
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true });
    setInterval(look, 100);
  });
  return { context, page, problems };
}
async function send(page, text) {
  await page.locator(".composer textarea").first().fill(text);
  await page.keyboard.press("Enter");
}

test("a brand-new chat's own reply never shows the 'in another chat' banner, however often the running list is polled", { skip }, async () => {
  state.script = "long"; state.longMs = 5_000; state.replyPolls = 0;
  const { context, page, problems } = await openChat("/app/chat");
  try {
    await send(page, "Write a long answer");
    // Poll the running list throughout, as the page does on focus: the reply is listed with no conversation for the first half second.
    for (let i = 0; i < 25; i++) { await page.evaluate(() => window.dispatchEvent(new Event("focus"))); await page.waitForTimeout(200); }
    await page.getByText("Done.").first().waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
    assert.ok(state.replyPolls >= 10, `the running list was polled (${state.replyPolls})`);
    assert.deepEqual(await page.evaluate(() => window.__seen.banner), [], "no banner at any moment");
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

test("leaving chat A while its reply runs shows the banner with Open chat, which goes back to A; the banner goes when the reply ends", { skip }, async () => {
  state.script = "long"; state.longMs = 7_000;
  const { context, page, problems } = await openChat(`/app/chat?conversation=${CONVERSATION_ID}`);
  try {
    await send(page, "Keep going on this");
    await page.waitForTimeout(900);
    assert.equal(await page.locator(".background-task").count(), 0, "no banner while chat A is on screen");
    await page.getByRole("button", { name: /^New chat/ }).first().click();
    const banner = page.locator(".background-task");
    await banner.waitFor({ timeout: 5000 });
    assert.match(await banner.textContent(), /in progress in another chat/);
    await banner.getByRole("button", { name: "Open chat" }).click();
    await page.waitForURL(new RegExp(`conversation=${CONVERSATION_ID}`), { timeout: 5000 }).catch(() => {});
    await page.waitForFunction(() => !document.querySelector(".background-task"), null, { timeout: 5000 });
    assert.ok(true, "back in chat A, the banner is gone");
    await page.getByText("Done.").first().waitFor({ timeout: 12000 }).catch(() => {});
    await page.getByRole("button", { name: /^New chat/ }).first().click();
    await page.waitForTimeout(1_000);
    assert.equal(await page.locator(".background-task").count(), 0, "once the reply has ended, no banner points at it");
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});
