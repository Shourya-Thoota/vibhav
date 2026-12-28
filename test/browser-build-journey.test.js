// Build's create -> preview -> edit -> reopen -> download journey (2026-11-23) in a real browser against the BUILT app. The browser's
// /api/chat and /api/build requests go to the REAL chat and build routers over a real Postgres (PGlite); only the model upstream is
// scripted, and everything else (the signed-in session, the shell's other data) is the shared fixture (scripts/design-capture.mjs).
// The fixture account is on Plus, where Build is gated, so /api/usage alone is answered as Pro. Needs `npm run build` in frontend/ first.
import test, { mock, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { chromium } from "@playwright/test";
import { serve, systemBrowser } from "../scripts/design-capture.mjs";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

const executablePath = systemBrowser();
const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;
const USER = "usr_design_sample"; // the fixture's signed-in user

const client = new PGlite();
await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db: drizzle(client), pool: { query: (sql, params) => client.query(sql, params) } } });
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: { requireSession: (req, res, next) => (req.authSession ? next() : res.status(401).json({ error: "Sign in is required." })), loadOptionalSession: (_req, _res, next) => next() },
});
const { config, TECTON_MODEL } = await import("../src/config.js");
config.moderationApiKey = "";
config.providerKeys.primaryFree = "";
config.providerKeys.paid = "fixture-key";
config.providerBaseUrls.paid = "https://openrouter.ai/api/v1";
const { resetRoutePolicyStateForTests } = await import("../src/chat/route-policy-guard.js");
const { chatRouter } = await import("../src/chat/router.js");
const { createBuildRouter } = await import("../src/build/router.js");
const { default: express } = await import("express");

const encoder = new TextEncoder();
const file = (path, content) => `<<<FILE path="${path}">>>\n${content}\n<<<END FILE>>>`;
const queue = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const href = String(url);
  if (href.startsWith(config.providerBaseUrls.paid)) {
    if (href.includes("/generation")) return new Response("{}", { status: 404 });
    // The content-safety check also goes to this host before the build reply; it must not take the reply queued for the build.
    const isSafetyCheck = JSON.parse(init?.body || "{}").model === config.moderationModel;
    const text = isSafetyCheck ? "" : queue.length ? queue.shift() : "";
    return new Response(new ReadableStream({ start(c) {
      for (let i = 0; i < text.length; i += 400) c.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(i, i + 400) } }] })}\n\n`));
      c.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 200 } })}\n\n`));
      c.close();
    } }), { headers: { "Content-Type": "text/event-stream" } });
  }
  return realFetch(url, init);
};
resetRoutePolicyStateForTests("tecton", {
  status: "verified", reason: "verified", model: TECTON_MODEL, hosts: "cloudflare", checkedAt: Date.now(),
  evidence: { endpoint: { provider_name: "Cloudflare" }, dataPolicy: { training: false, retainsPrompts: false, safetyRetention: false } }, allowedHosts: ["cloudflare"], verifiedHosts: ["cloudflare"], positiveEvidence: false,
});
await client.query(`INSERT INTO "user" (id, email) VALUES ($1, 'avery@example.com') ON CONFLICT DO NOTHING`, [USER]);
await client.query("INSERT INTO user_profiles (user_id, memory_enabled) VALUES ($1, false) ON CONFLICT DO NOTHING", [USER]);
await client.query("INSERT INTO subscriptions (user_id, subscription_id, tier, status, current_period_ends_at) VALUES ($1, 'sub_avery', 'pro', 'active', now() + interval '20 days')", [USER]);

const api = express();
api.use(express.json());
api.use((req, _res, next) => { req.authSession = { user: { id: USER } }; next(); });
api.use("/api/chat", chatRouter);
api.use("/api/build", createBuildRouter());
const apiServer = http.createServer(api);
let apiBase; let browser; let fixture; let base;
before(async () => {
  await new Promise((resolve) => apiServer.listen(0, "127.0.0.1", resolve));
  apiBase = `http://127.0.0.1:${apiServer.address().port}`;
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  fixture = serve({ signedIn: true, emptyLibrary: true, images: false, onboarding: false });
  await new Promise((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${fixture.address().port}`;
});
after(async () => { await browser?.close(); fixture?.close(); await new Promise((resolve) => apiServer.close(resolve)); apiServer.closeAllConnections?.(); globalThis.fetch = realFetch; await client.close(); });

async function openBuild(width = 1280, height = 900) {
  const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  // The real Build backend for chat and build; the fixture for the rest; Pro for the plan.
  // A request still in flight when a test closes its page fails here; abort it rather than leave an unhandled rejection that fails the
  // whole file. During a test, an aborted request is a network error the page shows, so the test's own checks still catch it.
  const settle = (route, work) => work().catch(() => route.abort().catch(() => {}));
  await context.route(/\/api\/(chat|build)\//, (route) => settle(route, async () => {
    const request = route.request();
    const url = new URL(request.url());
    const response = await realFetch(`${apiBase}${url.pathname}${url.search}`, { method: request.method(), headers: { "Content-Type": request.headers()["content-type"] ?? "application/json" }, body: ["GET", "HEAD"].includes(request.method()) ? undefined : request.postData() });
    const headers = Object.fromEntries([...response.headers].filter(([name]) => !["content-encoding", "transfer-encoding", "content-length"].includes(name)));
    await route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
  }));
  await context.route(/\/api\/usage(\?|$)/, (route) => settle(route, async () => {
    const upstream = await route.fetch();
    const body = await upstream.json();
    await route.fulfill({ response: upstream, json: { ...body, tier: "pro" } });
  }));
  await page.goto(`${base}/app/build`, { waitUntil: "networkidle" });
  return { context, page, problems };
}
const send = async (page, text) => { await page.locator("textarea").first().fill(text); await page.keyboard.press("Enter"); };
// Chromium starts an <a download> outside Playwright's request routing, so the click cannot reach the in-process backend. The exact link
// the person clicks is followed instead: its href, resolved against the page, requested from the real Build router.
async function followDownload(page, link) {
  await link.waitFor();
  const target = new URL(await link.getAttribute("href"), page.url());
  assert.match(target.pathname, /^\/api\/build\/projects\/[0-9a-f-]{36}\/revisions\/\d+\/file$/, "the link is the real file endpoint");
  const response = await realFetch(`${apiBase}${target.pathname}${target.search}`);
  assert.equal(response.status, 200);
  return { filename: /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1], text: await response.text() };
}

for (const [width, height] of [[1280, 900], [390, 844]]) {
  test(`${width}px: create the Haripriya .md, preview and download it; then a 3D coaster: reopen, edit its size, download the STL`, { skip }, async () => {
    const { context, page, problems } = await openBuild(width, height);
    try {
      await page.locator(".opening__title", { hasText: "What are we building?" }).waitFor();
      assert.equal(await page.locator(".build-gate").count(), 0, "Build is open on Pro");

      // 1. The screenshot request, as a document.
      queue.push(["I wrote the design as a Markdown file.", '<<<PROJECT kind="document" entry="haripriya-coaster.md">>>', file("haripriya-coaster.md", "# Haripriya\n\nA Hinduism-inspired design for a circular coaster.\n")].join("\n"));
      await send(page, "Hinduism inspired design for a circular coaster, with the name Haripriya on it, make a md file");
      await page.getByText(/Document saved as version 1 \(haripriya-coaster\.md\)/).waitFor({ timeout: 20000 });
      const panel = page.locator(".build-project");
      await panel.waitFor();
      assert.match(await panel.innerText(), /Document saved\. Open Preview to read it here, or download haripriya-coaster\.md\./);
      await panel.getByRole("tab", { name: "Preview" }).click();
      const preview = panel.locator(".build-project__document");
      await preview.waitFor();
      assert.match(await preview.innerText(), /# Haripriya[\s\S]*circular coaster/, "the Markdown is shown as text");
      await panel.getByRole("tab", { name: "Files" }).click();
      const md = await followDownload(page, panel.getByRole("link", { name: "Download haripriya-coaster.md" }));
      assert.equal(md.filename, "haripriya-coaster.md", "a real .md download");
      assert.match(md.text, /^# Haripriya/);

      // 2. A 3D coaster in a new build, then a reload (reopen), then an edit.
      await page.goto(`${base}/app/build`, { waitUntil: "networkidle" });
      const spec = (radius) => JSON.stringify({ format: "vibhavgpt-model/1", name: "Haripriya coaster", units: "mm", parts: [{ type: "cylinder", radius, height: 4 }] });
      queue.push(["A 100 mm coaster.", '<<<PROJECT kind="model" entry="model.json">>>', file("model.json", "```json\n" + spec(50) + "\n```"), file("README.md", "# Coaster\n\n100 mm across.")].join("\n"));
      await send(page, "Make a 3D printable circular coaster, 100 mm across");
      await page.getByText(/3D model saved as version 1/).waitFor({ timeout: 20000 });
      const url = page.url();
      await page.reload({ waitUntil: "networkidle" });
      assert.equal(page.url(), url, "the same build reopens");
      await page.getByText(/3D model saved as version 1/).waitFor();
      // The model's own summary claims a rim it did not write; the page shows VibhavGPT's measured summary instead, live and after a reload.
      queue.push(["Made it 110 mm across with a raised rim 6 mm high.", '<<<PROJECT kind="model" entry="model.json">>>', file("model.json", spec(55)), file("README.md", "# Coaster\n\n110 mm across.")].join("\n"));
      await send(page, "Make it 110 mm across");
      await page.getByText(/3D model saved as version 2/).waitFor({ timeout: 20000 });
      await page.getByText("Saved model bounds: 110 × 110 × 4 mm.").waitFor();
      assert.equal(await page.getByText(/raised rim 6 mm high/).count(), 0, "the model's unverified claim is not on the page");
      await page.reload({ waitUntil: "networkidle" });
      await page.getByText("Saved model bounds: 110 × 110 × 4 mm.").waitFor();
      await page.getByText("Saved model bounds: 100 × 100 × 4 mm.").waitFor();
      assert.equal(await page.getByText(/raised rim 6 mm high|A 100 mm coaster\./).count(), 0, "nor in the reloaded conversation");
      await page.locator(".build-project__head small", { hasText: /^Version 2 / }).waitFor();
      const stl = await followDownload(page, page.locator(".build-project").getByRole("link", { name: "Download model.stl" }));
      assert.equal(stl.filename, "model.stl");
      const xs = [...stl.text.matchAll(/vertex (-?[\d.]+)/g)].map((m) => Number(m[1]));
      assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - 110) < 0.5, "the downloaded STL is the edited 110 mm coaster");

      // 3. A failed edit: the page says plainly that nothing was saved, and version 2 stays.
      queue.push(["Engraved the name.", '<<<PROJECT kind="model" entry="model.json">>>', file("model.json", '{"format":"vibhavgpt-model/1","parts":[{"type":"text","text":"Haripriya"}]}')].join("\n"));
      queue.push(["Engraved it.", '<<<PROJECT kind="model" entry="model.json">>>', file("model.json", '{"format":"vibhavgpt-model/1","parts":[{"type":"text","text":"Haripriya"}]}')].join("\n"));
      await send(page, "Engrave Haripriya on it");
      await page.getByText(/I couldn't save this build/).waitFor({ timeout: 20000 });
      const body = await page.locator("body").innerText();
      assert.match(body, /Version 2 of your project is unchanged\./);
      assert.doesNotMatch(body, /Engraved (the name|it)\./, "no claim about the unsaved files");
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(sideways <= 0, `no sideways scroll (${sideways}px)`);
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });
}

// A saved document is untrusted text. Its preview must show the characters, never run or render them: no script, no image, no link comes to life.
test("a document with hostile content previews as literal text: nothing runs, nothing is rendered, and its text view is a plain-text, sandboxed download", { skip }, async () => {
  const { context, page, problems } = await openBuild(1280, 900);
  const hostile = [
    "# Notes", "", "<script>window.__pwned = 1</script>", '<img src=x onerror="window.__pwned = 2">',
    "[click](javascript:window.__pwned=3)", '<iframe src="javascript:window.__pwned=4"></iframe>', '<a href="javascript:window.__pwned=5">link</a>', "",
  ].join("\n");
  try {
    await page.locator(".opening__title", { hasText: "What are we building?" }).waitFor();
    queue.push(["I wrote the notes.", '<<<PROJECT kind="document" entry="notes.md">>>', file("notes.md", hostile)].join("\n"));
    await send(page, "Write my notes as a markdown file");
    await page.getByText(/Document saved as version 1 \(notes\.md\)/).waitFor({ timeout: 20000 });
    const panel = page.locator(".build-project");
    await panel.getByRole("tab", { name: "Preview" }).click();
    const preview = panel.locator(".build-project__document");
    await preview.waitFor();
    assert.match(await preview.innerText(), /<script>window\.__pwned = 1<\/script>/, "the characters are shown as text");
    assert.match(await preview.innerText(), /onerror="window\.__pwned = 2"/);
    const live = await page.evaluate(() => ({
      pwned: window.__pwned ?? null,
      elements: document.querySelectorAll(".build-project__document script, .build-project__document img, .build-project__document iframe, .build-project__document a").length,
      anywhere: document.querySelectorAll('img[src="x"], iframe[src^="javascript"], a[href^="javascript"], .build-project script').length,
    }));
    assert.equal(live.pwned, null, "no script ran");
    assert.equal(live.elements, 0, "nothing in the preview became an element");
    assert.equal(live.anywhere, 0, "and nothing hostile appears anywhere else on the page");
    // The chat reply names the file, never its contents, and nothing about it is rendered as HTML either.
    assert.equal(await page.evaluate(() => window.__pwned ?? null), null);
    // The text view the Files tab offers is plain text under a sandbox, so even opened directly it cannot run.
    await panel.getByRole("tab", { name: "Files" }).click();
    const href = await panel.getByRole("button", { name: "View" }).first().evaluate(() => document.querySelector(".build-project__files a").getAttribute("href"));
    const viewed = await realFetch(`${apiBase}${new URL(href, base).pathname}?path=notes.md&view=1`);
    assert.match(viewed.headers.get("content-type"), /^text\/plain/);
    assert.equal(viewed.headers.get("x-content-type-options"), "nosniff");
    assert.match(viewed.headers.get("content-security-policy"), /sandbox/);
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});
