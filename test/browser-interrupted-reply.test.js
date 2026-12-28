// A reply that breaks off part-way, in a real browser against the built app and the design fixture. With text already on screen the person
// sees it kept, "Response interrupted" (never that there was no reply) and one Retry; with nothing received, the usual "Couldn't reply".
// A dropped connection to a reply that may still be running is followed again, never sent again. The streams are scripted, and no request
// leaves the machine. Needs `npm run build` in frontend/.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { chromium } from "@playwright/test";
import { CONVERSATION_ID, serve, systemBrowser } from "../scripts/design-capture.mjs";

const executablePath = systemBrowser();
const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;
const CHAT = `/app/chat?conversation=${CONVERSATION_ID}`;
const REPLY_ID = "11111111-1111-4111-8111-111111111111";
const PARTIAL = "The first paragraph arrived before anything went wrong.";
const WHOLE = "The whole answer, from start to finish.";
const FAILURE = "We couldn't complete this response. Please try again.";

const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const named = event("reply", { replyId: REPLY_ID });
const text = event("delta", { text: PARTIAL });
const failed = event("error", { error: FAILURE, code: "chat-request-failed", requestId: "req-fixture" });
const done = event("complete", { reply: WHOLE, conversationId: CONVERSATION_ID, modelKey: "lumen" });

let browser; let server; let base;
// Each test scripts its own answers, in order: `streams` for POST /api/chat/stream, `follows` for GET /api/chat/replies/:id/events.
const state = { streams: [], follows: [], sends: [], followed: 0 };
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  const delegate = serve({ signedIn: true }).listeners("request")[0];
  server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const answer = (next) => {
      if (!next || next.status) { res.writeHead(next?.status ?? 500, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ error: "no" })); }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(next.body);
    };
    if (url.pathname === "/api/chat/stream") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      return req.on("end", () => { state.sends.push(JSON.parse(body)); answer(state.streams.shift()); });
    }
    if (/^\/api\/chat\/replies\/[^/]+\/events$/.test(url.pathname)) { state.followed += 1; return answer(state.follows.shift()); }
    return delegate(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.closeAllConnections?.(); server?.close(); });

async function open({ streams = [], follows = [], width = 1280, height = 860 }) {
  Object.assign(state, { streams: [...streams], follows: [...follows], sends: [], followed: 0 });
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce", ...(width < 500 ? { isMobile: true, hasTouch: true } : {}) });
  await context.addInitScript(() => { localStorage.setItem("vibhavgpt-theme", "light"); localStorage.setItem("vibhavgpt-theme-chosen", "1"); });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${base}${CHAT}`, { waitUntil: "networkidle" });
  return { context, page, problems };
}
async function ask(page, question = "Tell me about it") {
  await page.locator(".composer__input").first().fill(question);
  await page.locator(".composer__send").first().click();
}
const banner = (page) => page.locator(".chat-banner");
const title = async (page) => (await banner(page).locator(".ui-banner__title").innerText()).trim();
const retry = (page) => banner(page).getByRole("button", { name: "Retry" });
const partial = (page) => page.getByText(PARTIAL);

for (const [width, height] of [[1280, 860], [390, 844]]) {
  test(`${width}px: an error after some text keeps it, says the response was interrupted, and Retry sends once more`, { skip }, async () => {
    const { context, page, problems } = await open({ width, height, streams: [{ body: named + text + failed }, { body: named + done }] });
    try {
      await ask(page);
      await banner(page).waitFor();
      assert.equal(await title(page), "Response interrupted");
      assert.match(await page.locator(".response-interrupted").innerText(), /^Response interrupted\./);
      assert.equal(await partial(page).count(), 1);
      await retry(page).click();
      await page.getByText(WHOLE).waitFor();
      assert.equal(await banner(page).count(), 0);
      assert.equal(await partial(page).count(), 1, "the part that arrived stays above the new answer");
      assert.equal(state.sends.length, 2);
      assert.equal(state.sends[1].message, state.sends[0].message);
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });
}

test("an error before any text is still 'Couldn't reply', with Retry and no interrupted note", { skip }, async () => {
  const { context, page, problems } = await open({ streams: [{ body: named + failed }] });
  try {
    await ask(page);
    await banner(page).waitFor();
    assert.equal(await title(page), "Couldn't reply");
    assert.equal(await page.locator(".response-interrupted").count(), 0);
    assert.equal(await retry(page).count(), 1);
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

test("a dropped connection that can't be followed keeps the text, and Retry follows the same reply without sending again", { skip }, async () => {
  const { context, page, problems } = await open({ streams: [{ body: named + text }], follows: [{ status: 500 }, { body: text + done }] });
  try {
    await ask(page);
    await banner(page).waitFor();
    assert.equal(await title(page), "Response interrupted");
    assert.match(await banner(page).innerText(), /nothing is sent twice/);
    assert.equal(await partial(page).count(), 1);
    await retry(page).click();
    await page.getByText(WHOLE).waitFor();
    assert.equal(await partial(page).count(), 0, "the whole reply replaces the partial copy");
    assert.equal(state.sends.length, 1);
    assert.equal(state.followed, 2);
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

test("a followed reply that ends in an error keeps the text, and Retry sends the turn again", { skip }, async () => {
  const { context, page, problems } = await open({ streams: [{ body: named + text }, { body: named + done }], follows: [{ body: text + failed }] });
  try {
    await ask(page);
    await banner(page).waitFor();
    assert.equal(await title(page), "Response interrupted");
    assert.equal(await partial(page).count(), 1);
    await retry(page).click();
    await page.getByText(WHOLE).waitFor();
    assert.equal(state.sends.length, 2);
    assert.equal(state.sends[1].message, "Tell me about it");
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

test("the buddy chat keeps a reply that broke off and retries it without repeating the message", { skip }, async () => {
  const { context, page, problems } = await open({ streams: [{ body: text + failed }, { body: done }] });
  try {
    await page.locator(".buddy-dock .buddy").click();
    await page.locator(".buddy-chat__input").fill("Tell me something");
    await page.keyboard.press("Enter");
    const note = page.locator(".buddy-chat__error");
    await note.waitFor();
    assert.match(await note.innerText(), /^Response interrupted\./);
    assert.equal(await partial(page).count(), 1);
    await note.getByRole("button", { name: "Retry" }).click();
    await page.getByText(WHOLE).waitFor();
    assert.equal(await page.locator('.buddy-chat__message[data-role="user"]').count(), 1);
    assert.equal(await partial(page).count(), 1);
    assert.equal(state.sends.length, 2);
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});
