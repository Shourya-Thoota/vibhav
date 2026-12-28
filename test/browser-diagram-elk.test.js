// A Mermaid diagram laid out by ELK, in a real browser against the built app, under the Content-Security-Policy production sends
// (frontend/Caddyfile) and with a real 404 for any asset that does not exist. The layout engine is one bundled chunk: it needs no other
// file and no worker. Its "./elk-api.js" and "./elk-worker.min.js" strings are module names inside that chunk, not addresses (scanners
// that guess URLs from the text do request them and get a 404). Needs `npm run build` in frontend/.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { chromium } from "@playwright/test";
import { CONVERSATION_ID, serve, systemBrowser } from "../scripts/design-capture.mjs";

const executablePath = systemBrowser();
const dist = new URL("../frontend/dist/", import.meta.url);
const built = fs.existsSync(new URL("index.html", dist));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;
// Without upgrade-insecure-requests, which would send this plain-http test server's own files to https.
const policy = fs.readFileSync(new URL("../frontend/Caddyfile", import.meta.url), "utf8")
  .match(/Content-Security-Policy "([^"]+)"/)[1].replace(/\s*upgrade-insecure-requests;/, "");
const DIAGRAM = ["---", "config:", "  layout: elk", "---", "flowchart LR", "  A[Question] --> B{Saved?}", "  B -- yes --> C[Answer]", "  B -- no --> D[Search] --> C"].join("\n");
const history = [
  { id: "u1", role: "user", content: "Draw it", createdAt: "2026-12-27T12:00:00.000Z" },
  { id: "a1", role: "assistant", model: "lumen", content: `\`\`\`mermaid\n${DIAGRAM}\n\`\`\``, createdAt: "2026-12-27T12:00:05.000Z" },
];

let browser; let server; let base;
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  const delegate = serve({ signedIn: true }).listeners("request")[0];
  server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    res.setHeader("Content-Security-Policy", policy);
    if (url.pathname === `/api/chat/conversations/${CONVERSATION_ID}`) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ conversation: { id: CONVERSATION_ID, title: "Diagram", model: "lumen", mode: "chat" }, history, hasMore: false, nextCursor: null }));
    }
    if (url.pathname.startsWith("/assets/") && !fs.existsSync(new URL(`.${url.pathname}`, dist))) { res.writeHead(404); return res.end(); }
    return delegate(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.closeAllConnections?.(); server?.close(); });

test("an ELK diagram draws from its one chunk: no other layout file is asked for, nothing is missing, nothing is blocked", { skip }, async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    const requested = []; const failed = []; const problems = [];
    page.on("request", (request) => requested.push(new URL(request.url()).pathname));
    page.on("response", (response) => { if (response.status() >= 400 && new URL(response.url()).pathname.startsWith("/assets/")) failed.push(response.url()); });
    page.on("pageerror", (error) => problems.push(error.message));
    page.on("console", (message) => { if (/content security policy/i.test(message.text())) problems.push(message.text()); });
    await page.goto(`${base}/app/chat?conversation=${CONVERSATION_ID}`, { waitUntil: "networkidle" });
    const diagram = page.locator('.diagram-viewer[data-status="ready"]');
    await diagram.waitFor({ timeout: 20000 });
    await page.waitForLoadState("networkidle");
    for (const label of ["Question", "Saved?", "Answer", "Search"]) assert.ok((await diagram.innerText()).includes(label), label);
    assert.ok(requested.some((path) => /^\/assets\/elk-[\w-]+\.js$/.test(path)), "ELK did the layout");
    assert.deepEqual(requested.filter((path) => /elk-api|elk-worker/.test(path)), []);
    assert.deepEqual(failed, []);
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});
