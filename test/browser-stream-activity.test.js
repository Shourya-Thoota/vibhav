// Live activity after preamble text (2026-11-21), in a real browser against the built app. A small server in front of the shared design
// fixture plays /api/chat/stream as the real route does (reply, status, delta, conversation, complete events, with real pauses between
// them). A reply that writes a sentence, then reads Google Drive, then writes the answer: the live pill shows under the sentence while the
// read runs, with its label and an elapsed timer, moves on to "Got a response from Google Drive. Writing the reply...", lists the finished step, and is gone when the
// reply completes. Needs `npm run build` in frontend/ first.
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

for (const width of [1280, 390]) {
  test(`${width}px: after the first sentence streams, the live pill stays under it while Drive is read and the next pass writes, then clears`, { skip }, async () => {
    state.script = "activity";
    const { context, page, problems } = await openChat("/app/chat", width);
    try {
      await send(page, "Plan my trip from what's in my Drive");
      await page.getByText("I'll check your Google Drive first.").waitFor({ timeout: 10000 });
      const pill = page.locator(".thinking-tool--after-text");
      await pill.waitFor({ timeout: 4000 });
      const during = await page.evaluate(() => {
        const text = [...document.querySelectorAll(".bubble--assistant")].at(-1);
        const pillNode = text.querySelector(".thinking-tool--after-text");
        const body = text.querySelector(".assistant-body, .markdown, p");
        return { label: pillNode.textContent, below: body ? pillNode.getBoundingClientRect().top >= body.getBoundingClientRect().bottom - 1 : true };
      });
      assert.match(during.label, /Reading from Google Drive\.\.\./, `the pill names the step (${during.label})`);
      assert.match(during.label, /\(\d+ s\)/, "with an elapsed timer");
      assert.ok(during.below, "under the text already written");
      await page.waitForTimeout(1_200);
      const later = await pill.textContent();
      const seconds = (value) => Number(value.match(/\((\d+) s\)/)?.[1] ?? -1);
      assert.ok(seconds(later) > seconds(during.label), `the timer moves (${during.label} -> ${later})`);
      await page.waitForFunction(() => /Got a response from Google Drive\. Writing the reply\.\.\./.test(document.querySelector(".thinking-tool--after-text")?.textContent ?? ""), null, { timeout: 5000 });
      await pill.locator(".thinking-tool__toggle").click();
      assert.deepEqual(await page.locator(".thinking-tool--after-text .thinking-tool__steps li").allTextContents(), ["Read from Google Drive"], "the finished step can be seen");
      await page.getByText("Your Drive has three trip plans.").first().waitFor({ timeout: 8000 });
      await page.waitForFunction(() => !document.querySelector(".thinking-tool--after-text") && !document.querySelector(".turn .thinking-tool [data-active]"), null, { timeout: 5000 });
      const seen = await page.evaluate(() => window.__seen.pill);
      assert.ok(seen.some((label) => /Reading from Google Drive/.test(label)) && seen.some((label) => /Got a response from Google Drive. Writing the reply/.test(label)), "both phases were shown in turn");
      assert.doesNotMatch(seen.join(" "), /google_drive|plugin_endpoint|composio/i, "no raw tool or vendor name");
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });
}
