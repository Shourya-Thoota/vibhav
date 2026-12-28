// Batch 5, in a real browser against the built app: the Jean Jeans store after its follow-up (prices, real photos, a cart), and how the
// conversation scrolls while a follow-up streams. A small server in front of the shared fixture serves the Build conversation, its saved
// project (the real edit and photo code, with the photo search stubbed), the API's preview bundling, and a slowly streamed reply.
// Checks, on a desktop and a phone width:
//   - following: after sending, the end of the conversation stays in view while the reply streams and when it completes;
//   - reading: a reader who scrolls up during the reply is left exactly where they are, through the reply and its completion;
//   - the preview: every photo loads (inlined under the preview's own policy), prices show, and the cart adds, changes, totals and removes.
// No model is called and nothing is bought. Needs `npm run build` in frontend/ first.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "@playwright/test";
import * as esbuild from "esbuild";
import { serve, systemBrowser } from "../scripts/design-capture.mjs";
import { PREVIEW_RUNTIME_MARKER, PreviewError, buildPreviewDocument } from "../frontend/src/build-preview.js";
import { applyBuildEdits } from "../src/build/edits.js";
import { inlinePreviewImages, resolveStockImages, setStockFetch } from "../src/build/stock-images.js";
import { STORE_CSS, STORE_HTML, STORE_JS, followUpReply, openverseSwatchStub } from "./fixtures/jean-jeans.js";

const executablePath = systemBrowser();
const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;
const CONVERSATION = "5a1e2b3c-4d5e-4f60-8a71-b2c3d4e5f607";
const PROJECT = "proj-jean-jeans";
const OUT = path.resolve("test-results");

// The saved store, version 2: the first build's photos resolved, then the follow-up's edits applied and its new photo resolved.
setStockFetch(async (href) => openverseSwatchStub(href));
const v1 = await resolveStockImages([{ path: "index.html", content: STORE_HTML }, { path: "styles.css", content: STORE_CSS }, { path: "app.js", content: STORE_JS }]);
const edited = applyBuildEdits(followUpReply, { kind: "web", entry: "index.html", files: v1.files.filter((f) => f.path !== "CREDITS.md") });
const v2 = await resolveStockImages([...[...edited.text.matchAll(/<<<FILE path="([^"]+)">>>\n([\s\S]*?)\n<<<END FILE>>>/g)].map((m) => ({ path: m[1], content: m[2] })), v1.files.find((f) => f.path === "CREDITS.md")]);
const FILES = Object.fromEntries(v2.files.map((f) => [f.path, f.content]));

const paragraph = (n) => `Step ${n}: ${"The store keeps its products, photos and filters as they were, and only the parts you asked about change. ".repeat(6)}`;
const HISTORY = [
  ...Array.from({ length: 6 }, (_, i) => [
    { id: `u${i}`, role: "user", content: i === 0 ? "Build a functional jeans e-commerce website called Jean Jeans." : `Change ${i}: make the store better.`, createdAt: `2026-12-09T10:0${i}:00.000Z` },
    { id: `a${i}`, role: "assistant", content: paragraph(i), model: "tecton", createdAt: `2026-12-09T10:0${i}:30.000Z` },
  ]).flat(),
];
const CHUNK = `${"Updating the cart so quantities and the total stay correct as you add and remove jeans. ".repeat(3)}\n\n`;
const state = { open: null, busy: false, streams: 0 };

let browser;
let server;
let base;
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  const fixture = serve({ signedIn: true });
  const delegate = fixture.listeners("request")[0];
  const json = (res, status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === `/api/chat/conversations/${CONVERSATION}`) {
      return json(res, 200, { conversation: { id: CONVERSATION, title: "Jean Jeans", model: "tecton", mode: "build" }, history: HISTORY, hasMore: false, nextCursor: null });
    }
    if (url.pathname === `/api/build/conversations/${CONVERSATION}/project`) {
      const files = Object.entries(FILES).map(([p, content]) => ({ path: p, bytes: Buffer.byteLength(content), type: "text/plain" }));
      return json(res, 200, { project: { id: PROJECT, title: "Jean Jeans", kind: "web", current: { revision: 2, kind: "web", entry: "index.html", files, totalBytes: files.reduce((s, f) => s + f.bytes, 0) }, revisions: [{ revision: 1, files: 4 }, { revision: 2, files: files.length }] } });
    }
    if (url.pathname === `/api/build/projects/${PROJECT}/revisions/2/file`) {
      const content = FILES[url.searchParams.get("path")];
      if (content === undefined) return json(res, 404, { error: "Not found." });
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end(content);
    }
    // The API's preview route: the same bundling, then the photos inlined (src/build/router.js).
    if (url.pathname === `/api/build/projects/${PROJECT}/revisions/2/preview`) {
      const files = Object.entries(FILES).map(([p, content]) => ({ path: p, content }));
      return buildPreviewDocument({ kind: "web", entry: "index.html", files }, { esbuild, loadRuntime: async () => PREVIEW_RUNTIME_MARKER })
        .then((html) => inlinePreviewImages(html, files))
        .then((html) => json(res, 200, { revision: 2, html, runtime: false }))
        .catch((error) => json(res, error instanceof PreviewError ? 422 : 500, { error: error.message }));
    }
    if (url.pathname === "/api/chat/replies") return json(res, 200, { replies: [] });
    if (url.pathname === "/api/chat/replies/reply-running/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const send = (id, event, data) => res.write(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      send(1, "status", { phase: "writing" });
      send(2, "delta", { text: "Finishing the cart from your earlier change." });
      setTimeout(() => { send(3, "complete", { conversationId: CONVERSATION, messageId: "m-running", reply: "Finishing the cart from your earlier change. Saved as version 3.", modelKey: "tecton", model: "VibhavGPT Tecton" }); res.end(); state.busy = false; }, 400);
      return;
    }
    if (url.pathname === `/api/chat/conversations/${CONVERSATION}/materials`) return json(res, 200, { materials: [] });
    if (url.pathname === "/api/chat/stream" && req.method === "POST") {
      state.streams += 1;
      // The API refuses a second Build turn while one is still running for the project, naming the running reply (src/chat/router.js).
      if (state.busy) return json(res, 409, { error: "VibhavGPT is still working on your last change to this project. Its result will appear here when it is ready.", code: "build_in_progress", replyId: "reply-running" });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      let id = 0;
      const send = (event, data) => res.write(`id: ${(id += 1)}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      send("reply", { replyId: "reply-store", detachable: true });
      send("conversation", { conversationId: CONVERSATION });
      send("status", { phase: "writing" });
      let text = "";
      state.open = {
        more: () => { text += CHUNK; send("delta", { text: CHUNK }); },
        finish: () => { send("complete", { conversationId: CONVERSATION, messageId: "m-done", reply: `${text}Saved as version 2.`, modelKey: "tecton", model: "VibhavGPT Tecton" }); res.end(); state.open = null; },
      };
      return;
    }
    return delegate(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  fs.mkdirSync(OUT, { recursive: true });
});
after(async () => { setStockFetch(null); await browser?.close(); server?.close(); });

async function openStore(width) {
  const context = await browser.newContext({ viewport: { width, height: width < 600 ? 780 : 900 }, reducedMotion: "reduce", ...(width < 600 ? { isMobile: true, hasTouch: true } : {}) });
  const page = await context.newPage();
  await page.route("**/api/billing/subscription", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ subscription: { tier: "pro", status: "active", billingSource: "stripe", currentPeriodEndsAt: "2026-12-15T00:00:00.000Z", cancelAtPeriodEnd: false }, maxAvailable: true }) }));
  await page.route("**/api/usage", async (route) => { const response = await route.fetch(); route.fulfill({ response, json: { ...(await response.json()), tier: "pro" } }); });
  await page.goto(`${base}/app/build?conversation=${CONVERSATION}`, { waitUntil: "networkidle" });
  await page.locator(".build-project").waitFor({ timeout: 20000 });
  return { context, page };
}
const scroller = (page) => page.locator(".chat__scroll");
const metrics = (page) => scroller(page).evaluate((el) => ({ top: el.scrollTop, gap: el.scrollHeight - el.scrollTop - el.clientHeight, height: el.scrollHeight }));
const settle = (page) => page.waitForTimeout(120);
async function send(page, text) {
  const box = page.locator("textarea").first();
  await box.fill(text);
  await box.press("Enter");
  await page.waitForFunction(() => document.querySelector(".chat__scroll")?.textContent.includes("Updating") || true);
  for (let i = 0; i < 40 && !state.open; i += 1) await page.waitForTimeout(50);
  assert.ok(state.open, "the reply started streaming");
}

for (const width of [1280, 390]) {
  test(`${width}px: while following, the end stays in view as the reply streams and completes`, { skip }, async () => {
    const { context, page } = await openStore(width);
    await send(page, "Add a size selector to each product");
    for (let i = 0; i < 8; i += 1) {
      state.open.more();
      await settle(page);
      const { gap } = await metrics(page);
      assert.ok(gap <= 80, `chunk ${i}: ${gap}px from the end`);
    }
    state.open.finish();
    await page.getByText("Saved as version 2.").waitFor();
    await page.waitForTimeout(400);
    assert.ok((await metrics(page)).gap <= 80, "still at the end after it completes");
    await page.screenshot({ path: path.join(OUT, `tecton-follow-${width}.png`) });
    await context.close();
  });

  test(`${width}px: a reader who scrolls up during the reply is left exactly where they are`, { skip }, async () => {
    const { context, page } = await openStore(width);
    await send(page, "Make the prices bigger");
    state.open.more();
    state.open.more();
    await settle(page);
    // The reader scrolls up to re-read something, as a person would (wheel or touch), not by script.
    await scroller(page).hover();
    await page.mouse.wheel(0, -700);
    await page.waitForTimeout(250);
    const reading = await metrics(page);
    assert.ok(reading.gap > 300, `scrolled away from the end (${reading.gap}px)`);
    for (let i = 0; i < 6; i += 1) { state.open.more(); await settle(page); }
    assert.ok(Math.abs((await metrics(page)).top - reading.top) <= 2, "the streamed text did not move the reader");
    state.open.finish();
    await page.getByText("Saved as version 2.").waitFor();
    await page.waitForTimeout(500);
    const after = await metrics(page);
    assert.ok(Math.abs(after.top - reading.top) <= 2, `the finished reply did not pull the reader down (${reading.top} → ${after.top})`);
    await page.screenshot({ path: path.join(OUT, `tecton-reading-${width}.png`) });
    await context.close();
  });
}

test("the store's preview: photos load, prices show, and the cart adds, changes quantities, totals and removes", { skip }, async () => {
  const { context, page } = await openStore(1280);
  await page.getByRole("tab", { name: "Preview" }).click();
  await page.locator("iframe.build-preview__frame").waitFor({ timeout: 60000 });
  const store = page.frameLocator("iframe.build-preview__frame");
  await store.getByText("Denim that fits the way you live").waitFor({ timeout: 15000 });
  const images = await store.locator("img").evaluateAll((imgs) => imgs.map((img) => ({ ok: img.complete && img.naturalWidth > 0, src: img.src.slice(0, 22) })));
  assert.equal(images.length, 5, "a hero photo and four products");
  assert.ok(images.every((img) => img.ok && img.src === "data:image/png;base64,"), JSON.stringify(images));
  for (const price of ["$79.00", "$69.00", "$85.00", "$120.00"]) await store.getByText(price).first().waitFor();

  await store.getByRole("button", { name: "Add to cart" }).nth(0).click();
  await store.getByRole("button", { name: "Add to cart" }).nth(1).click();
  assert.equal(await store.locator("#cart-count").innerText(), "2");
  await store.locator("#cart-toggle").click();
  assert.equal(await store.locator("#cart-total").innerText(), "$148.00");
  await store.getByRole("button", { name: "One more Indigo Slim" }).click();
  assert.equal(await store.locator("#cart-total").innerText(), "$227.00");
  assert.equal(await store.locator("#cart-count").innerText(), "3");
  await store.getByRole("button", { name: "Remove Stonewash Straight" }).click();
  assert.equal(await store.locator("#cart-total").innerText(), "$158.00");
  await store.getByRole("button", { name: "Checkout" }).click();
  await store.getByText("This is a demo store: no payment was taken.").waitFor();
  // Filters still work after the edit.
  await store.getByRole("button", { name: "Wide" }).click();
  assert.equal(await store.locator(".card").count(), 1);
  const log = page.getByRole("log", { name: "Errors from the preview" });
  assert.equal(await log.count() ? await log.locator("li").count() : 0, 0, "no errors from the store");
  await page.screenshot({ path: path.join(OUT, "tecton-store-preview-1280.png") });
  // The same preview document on its own, for a full-page picture of the store with two pairs in the cart.
  // Reuse the exact document tested above instead of rebuilding it via a second loopback request.
  const html = await page.locator("iframe.build-preview__frame").getAttribute("srcdoc");
  assert.ok(html, "the preview frame contains the bundled store");
  const alone = await context.newPage();
  await alone.setViewportSize({ width: 1280, height: 900 });
  await alone.setContent(html, { waitUntil: "load" });
  await alone.getByRole("button", { name: "Add to cart" }).nth(0).click();
  await alone.getByRole("button", { name: "Add to cart" }).nth(2).click();
  await alone.locator("#cart-toggle").click();
  await alone.screenshot({ path: path.join(OUT, "tecton-store-full-1280.png"), fullPage: true });
  await context.close();
});

test("a Retry while the last change is still running follows that change instead of starting (and paying for) another, and keeps the draft", { skip }, async () => {
  const { context, page } = await openStore(1280);
  Object.assign(state, { busy: true, streams: 0 });
  const box = page.locator("textarea").first();
  await box.fill("Add a size selector to each product");
  await box.press("Enter");
  await page.getByText("Saved as version 3.").waitFor({ timeout: 15000 });
  assert.equal(state.streams, 1, "one request, refused before any work was done");
  assert.equal(await box.inputValue(), "Add a size selector to each product", "the draft is back in the composer");
  assert.equal(await page.locator(".chat__thread").getByText("Add a size selector to each product", { exact: true }).count(), 0, "no unsent message is left in the thread");
  assert.equal(await page.getByText(/Couldn.t reply|still working on your last change/).count(), 0, "no error: the running change is shown instead");
  assert.ok((await metrics(page)).gap <= 80, "following the running change");
  await context.close();
});
