// Editing a picture already in the chat, in a real browser against the built app. A small server in front of the shared design fixture
// serves a conversation whose last reply is a generated picture, and plays /api/chat/stream as generateImageFollowUp does (the real
// image_* stages, then the new version). "Make her wear blue" is sent to that conversation; the live label names each stage, and the
// reply shows the new picture with its version. Set SCREENSHOT_DIR to keep the screenshots. Needs `npm run build` in frontend/ first.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import sharp from "sharp";
import { chromium } from "@playwright/test";
import { serve, systemBrowser } from "../scripts/design-capture.mjs";

const executablePath = systemBrowser();
const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;
const CONVERSATION = "7e1d2c3b-4a59-4687-9a1b-2c3d4e5f6a7b";
const ORIGINAL = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
const EDITED = "2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e";
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Stand-ins for the provider's pictures: the same scene, the dress red in the original and blue in the edit.
const scene = (dress) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="768">
<rect width="1024" height="768" fill="#efe4d2"/><rect y="520" width="1024" height="248" fill="#a27b55"/>
<circle cx="430" cy="250" r="70" fill="#e2b28f"/><path d="M380 210 q50 -80 110 0 v-20 q-55 -70 -110 0z" fill="#3b2a20"/>
<path d="M350 330 h160 l60 300 h-280z" fill="${dress}"/><path d="M505 380 l120 110" stroke="${dress}" stroke-width="34" stroke-linecap="round"/>
<ellipse cx="690" cy="520" rx="120" ry="40" fill="#d9d1c3"/><path d="M570 520 q120 130 240 0z" fill="#c9b8a0"/>
<path d="M640 470 l20 -60" stroke="#5a3d2b" stroke-width="8"/></svg>`)).png().toBuffer();
const pictures = new Map();

const attachment = (id, extra = {}) => ({ id, name: "vibhavgpt-image.png", mimeType: "image/png", kind: "generated-image", sizeBytes: 40_000, downloadUrl: `/api/uploads/${id}/download`, previewUrl: `/api/uploads/${id}/preview`, ...extra });
const HISTORY = [
  { id: "u1", role: "user", content: "Generate a woman painting a ceramic bowl", createdAt: "2026-12-11T15:00:00.000Z" },
  { id: "a1", role: "assistant", model: "image", content: "I created this image for you.", attachment: attachment(ORIGINAL), imagePrompt: "A woman painting a ceramic bowl at a wooden table", createdAt: "2026-12-11T15:00:20.000Z" },
];

const state = { requests: [] };
let browser; let server; let base;
before(async () => {
  if (skip) return;
  pictures.set(ORIGINAL, await scene("#c0392b"));
  pictures.set(EDITED, await scene("#2a5db0"));
  browser = await chromium.launch({ headless: true, executablePath });
  const fixture = serve({ signedIn: true, emptyLibrary: false });
  const delegate = fixture.listeners("request")[0];
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const picture = url.pathname.match(/^\/api\/uploads\/([0-9a-f-]{36})\/(?:preview|download)$/);
    if (picture && pictures.has(picture[1])) {
      res.writeHead(200, { "Content-Type": "image/png" });
      return res.end(pictures.get(picture[1]));
    }
    if (url.pathname.startsWith(`/api/chat/conversations/${CONVERSATION}`)) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ conversation: { id: CONVERSATION, title: "Ceramic bowl", model: "lumen", mode: "chat", updatedAt: "2026-12-11T15:00:20.000Z" }, history: HISTORY, hasMore: false, nextCursor: null }));
    }
    if (url.pathname === "/api/chat/replies" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ replies: [] }));
    }
    if (url.pathname === "/api/chat/stream" && req.method === "POST") {
      let raw = ""; for await (const chunk of req) raw += chunk;
      state.requests.push(JSON.parse(raw || "{}"));
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      let seq = 0;
      const send = (event, data) => { if (!res.writableEnded) res.write(`id: ${++seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
      send("reply", { replyId: `reply-${Date.now()}`, detachable: true });
      send("status", { phase: "thinking" });
      for (const [phase, ms] of [["image_locating", 500], ["image_preparing", 500], ["image_applying", state.applyMs ?? 2_500], ["image_saving", 400]]) {
        send("status", { phase });
        await pause(ms);
      }
      send("complete", {
        conversationId: CONVERSATION, messageId: "a2", model: "VibhavGPT Image", modelKey: "image", sources: [], activitySummary: [],
        reply: "Here's your picture with that change. I used the original as the source image, so the rest should match, though small details can shift.",
        attachment: attachment(EDITED, { parentAttachmentId: ORIGINAL, generationMeta: { version: 2, operation: "edit" } }),
        imageOperation: "edit", sourceAttachmentIds: [ORIGINAL],
      });
      return res.end();
    }
    return delegate(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.close(); });

const shots = process.env.SCREENSHOT_DIR;
async function shot(page, name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
}

for (const [label, width, height] of [["desktop", 1280, 860], ["mobile", 390, 844]]) {
  for (const sky of ["light", "dark"]) {
    test(`${label}, ${sky}: "Make her wear blue" shows each real stage, then the edited picture as version 2`, { skip }, async () => {
      state.requests.length = 0;
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, reducedMotion: "reduce", colorScheme: sky });
      await context.addInitScript((theme) => { try { localStorage.setItem("vibhavgpt-theme", theme); localStorage.setItem("vibhavgpt-theme-chosen", "1"); } catch {} }, sky);
      const page = await context.newPage();
      const problems = [];
      page.on("pageerror", (error) => problems.push(error.message));
      try {
        await page.goto(`${base}/app/chat?conversation=${CONVERSATION}`, { waitUntil: "networkidle" });
        const original = page.locator(".generated-attachment img").first();
        await original.waitFor({ timeout: 20000 });
        await shot(page, `image-edit-1-original-${label}-${sky}`);
        await page.locator(".composer textarea").first().fill("Make her wear blue");
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => /Applying your changes\.\.\./.test(document.body.innerText), null, { timeout: 8000 });
        await shot(page, `image-edit-2-applying-${label}-${sky}`);
        const edited = page.locator(`.generated-attachment img`).nth(1);
        await edited.waitFor({ timeout: 10000 });
        await page.getByText("Version 2 · Edited · Download file").waitFor({ timeout: 5000 });
        await edited.scrollIntoViewIfNeeded();
        await edited.evaluate((image) => image.decode());
        await shot(page, `image-edit-3-result-${label}-${sky}`);
        // The request went to this conversation, as the person wrote it; the server does the rest.
        assert.equal(state.requests.length, 1);
        assert.equal(state.requests[0].conversationId, CONVERSATION);
        assert.equal(state.requests[0].message, "Make her wear blue");
        // The new picture is shown in full, not as a broken image.
        const size = await edited.evaluate((node) => ({ w: node.naturalWidth, h: node.naturalHeight }));
        assert.ok(size.w > 0 && size.h > 0, "the edited picture loads");
        assert.deepEqual(problems, []);
      } finally { await context.close(); }
    });
  }
}

test("390px: a picture's name and version sit under it, readable, not squeezed beside it", { skip }, async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  try {
    await page.goto(`${base}/app/chat?conversation=${CONVERSATION}`, { waitUntil: "networkidle" });
    const card = page.locator(".generated-attachment").first();
    await card.locator("img").waitFor({ timeout: 20000 });
    const layout = await card.evaluate((node) => {
      const img = node.querySelector("img").getBoundingClientRect();
      const text = node.querySelector(":scope > span").getBoundingClientRect();
      return { textWidth: text.width, textTop: text.top, imgBottom: img.bottom };
    });
    assert.ok(layout.textWidth > 150, `the name has room (${layout.textWidth}px)`);
    assert.ok(layout.textTop >= layout.imgBottom - 1, "and sits under the picture");
  } finally { await context.close(); }
});
