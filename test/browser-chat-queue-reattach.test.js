// P0 hotfix, 2026-12-15, in a real browser against the built app. A small server in front of the shared fixture plays the chat stream.
//  - Queuing (removed by mistake on 2026-11-15): a message sent while a reply runs is queued, shown, editable and removable, Stop stays,
//    and queued messages are sent in order, each once, when the reply before them ends. Enter and the send button both queue.
//  - A reply whose stream is lost (a background tab, a sleeping phone) keeps running on the server: the page follows the same reply again
//    and shows its answer, with no error and nothing sent twice.
//  - A failure is one banner: the chat's own, with Retry, not that and the page-wide notice saying the same thing.
// Desktop and phone widths. Needs `npm run build` in frontend/ first.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { chromium } from "@playwright/test";
import { serve, systemBrowser, CONVERSATION_ID } from "../scripts/design-capture.mjs";

const executablePath = systemBrowser();
const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;
const UNAVAILABLE = "Image generation is temporarily unavailable. Please try again shortly.";
const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const complete = (reply, id) => event("complete", { reply, messageId: id, conversationId: CONVERSATION_ID, sources: [], modelKey: "lumen" });

let state;
let browser;
let server;
let base;
const reset = (mode) => { state = { mode, sends: [], bodies: [], attaches: 0, release: null, held: null, searched: false, cut: null }; };
const SEARCH_SOURCE = { n: 1, title: "Photosynthesis", domain: "example.org", url: "https://example.org/photosynthesis" };
const SEARCH_ANSWER_ID = "0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a41";
const SEARCH_ANSWER = "Chloroplasts capture light energy and use it to turn water and carbon dioxide into sugar.";
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  const delegate = serve({ signedIn: true }).listeners("request")[0];
  server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/api/profile/preferences" && req.method === "PATCH") {
      res.writeHead(200, { "Content-Type": "application/json" });
      req.pipe(res);
      return;
    }
    if (url.pathname === "/api/auth/sign-out" && req.method === "POST") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end("{}");
    }
    if (url.pathname === "/api/chat/replies" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ replies: [] }));
    }
    if (url.pathname === "/api/chat/replies/reply-lost/events") {
      state.attaches += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`id: 1\n${event("reply", { replyId: "reply-lost" })}`);
      res.write(`id: 2\n${event("delta", { text: "Partial " })}`);
      return res.end(`id: 3\n${complete("The whole answer, finished while the tab was away.", "m-lost")}`);
    }
    // After an unstored web-searched answer, the saved conversation holds the question as written and an empty, marked answer.
    if (state?.searched && url.pathname.startsWith(`/api/chat/conversations/${CONVERSATION_ID}`) && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ conversation: { id: CONVERSATION_ID, title: "Orbital resonance, explained", model: "lumen", mode: "chat" }, hasMore: false, nextCursor: null, history: [
        { id: "0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a42", role: "user", content: "How do chloroplasts use light energy?", sources: [], activitySummary: [], createdAt: "2026-12-15T10:00:00.000Z" },
        { id: SEARCH_ANSWER_ID, role: "assistant", content: "", transientSearch: true, model: "lumen", sources: [], activitySummary: [], createdAt: "2026-12-15T10:00:01.000Z" },
      ] }));
    }
    if (url.pathname === "/api/chat/stream" && req.method === "POST") {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        const body = JSON.parse(raw || "{}");
        state.sends.push(body.message);
        state.bodies.push(body);
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        if (state.mode === "service") return res.end(event("error", { error: UNAVAILABLE, code: "service-unavailable", status: 503, access: { reason: "service", feature: "Image generation", message: UNAVAILABLE } }));
        if (state.mode === "search") {
          state.searched = true;
          res.write(event("reply", { replyId: `reply-search-${state.sends.length}` }));
          res.write(event("status", { phase: "searching" }));
          return res.end(event("complete", { reply: SEARCH_ANSWER, messageId: SEARCH_ANSWER_ID, conversationId: CONVERSATION_ID, sources: [{ ...SEARCH_SOURCE, cited: true }], modelKey: "lumen", transientSearch: true }));
        }
        if (state.mode === "lost") {
          res.write(event("reply", { replyId: "reply-lost" }));
          res.write(event("delta", { text: "Partial " }));
          // Cut once the page has shown the partial text, so it already knows which reply to follow (a fixed timer could cut before the
          // first event arrived on a busy runner, which is a different case: CI, PR #251).
          state.cut = () => res.socket.destroy();
          return;
        }
        const n = state.sends.length;
        res.write(event("reply", { replyId: `reply-${n}` }));
        res.write(event("delta", { text: `Answer ${n} ` }));
        if (n === 1) {
          state.held = true;
          state.release = () => state.mode === "pause"
            ? res.end(event("error", { error: UNAVAILABLE, code: "service-unavailable", status: 503 }))
            : res.end(complete(`Answer ${n} done.`, `m-${n}`));
          return;
        }
        return res.end(complete(`Answer ${n} done.`, `m-${n}`));
      });
      return;
    }
    return delegate(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.closeAllConnections?.(); server?.close(); });

async function open(width) {
  const context = await browser.newContext({ viewport: { width, height: 860 }, reducedMotion: "reduce", ...(width < 500 ? { isMobile: true, hasTouch: true } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error.message || error)));
  await page.goto(`${base}/app/chat?conversation=${CONVERSATION_ID}`, { waitUntil: "networkidle" });
  return { context, page, errors, box: page.locator(".composer__input").first() };
}
const waitFor = async (check, label) => {
  for (let i = 0; i < 150; i += 1) { if (await check()) return; await new Promise((r) => setTimeout(r, 100)); }
  assert.fail(`timed out: ${label}`);
};

for (const width of [1280, 390]) {
  test(`${width}px: messages sent while a reply runs are queued, editable and removable, and sent in order once each`, { skip }, async () => {
    reset("queue");
    const { context, page, errors, box } = await open(width);
    try {
      await box.fill("First question");
      await box.press("Enter");
      await waitFor(() => state.held, "the first reply is running");
      await page.locator(".composer__send--stop").waitFor();
      // Enter queues while the reply runs; Stop stays.
      await box.fill("Second question");
      await box.press("Enter");
      await page.locator(".chat-queue__item", { hasText: "Second question" }).waitFor();
      assert.equal(await page.locator(".composer__send--stop").count(), 1, "Stop is still there");
      assert.equal(await box.inputValue(), "", "the composer is cleared for the next message");
      // The send button queues too.
      await box.fill("Third question");
      // A phone is tapped, a desktop clicked.
      if (width < 500) await page.locator(".composer__send--queue").tap(); else await page.locator(".composer__send--queue").click();
      await page.locator(".chat-queue__item", { hasText: "Third question" }).waitFor();
      await box.fill("Fourth question");
      await box.press("Enter");
      await page.locator(".chat-queue__item", { hasText: "Fourth question" }).waitFor();
      assert.equal(await page.locator(".chat-queue__item").count(), 3);
      // Remove one, edit another (it comes back to the composer and leaves the queue), then queue the edited text again.
      await page.locator(".chat-queue__item", { hasText: "Third question" }).locator(".chat-queue__remove").click();
      await page.locator(".chat-queue__item", { hasText: "Fourth question" }).locator(".chat-queue__edit").click();
      assert.equal(await box.inputValue(), "Fourth question");
      assert.equal(await page.locator(".chat-queue__item").count(), 1);
      await box.fill("Fourth question, edited");
      await box.press("Enter");
      await page.locator(".chat-queue__item", { hasText: "Fourth question, edited" }).waitFor();
      assert.deepEqual(state.sends, ["First question"], "nothing queued was sent while the reply ran");
      state.release();
      await waitFor(() => state.sends.length === 3, "the queue drains");
      await page.locator(".chat-queue__item").first().waitFor({ state: "detached" });
      await page.getByText("Answer 3 done.").waitFor();
      assert.deepEqual(state.sends, ["First question", "Second question", "Fourth question, edited"], "in order, once each, the removed one never");
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test(`${width}px: sending while paused preserves order and each queued turn's choices`, { skip }, async () => {
    reset("pause");
    const { context, page, errors, box } = await open(width);
    try {
      await box.fill("First");
      await box.press("Enter");
      await waitFor(() => state.held, "first reply started");
      await box.pressSequentially("Second");
      await box.press("Enter");
      await page.locator(".chat-queue__item").waitFor();
      state.release();
      const retry = page.locator(".chat-banner").getByRole("button", { name: /Retry/ });
      await retry.waitFor();
      if (width === 1280) {
        await page.getByRole("button", { name: "Add to message" }).first().click();
        await page.getByRole("menuitem", { name: "Response style: Balanced" }).click();
        await page.getByRole("menuitemradio", { name: "Concise" }).click();
      }
      await box.fill("Third");
      await page.getByRole("button", { name: "Add to queue" }).click();
      await page.locator(".chat-queue__item", { hasText: "Third" }).waitFor();
      assert.deepEqual(state.sends, ["First"]);
      await retry.click();
      await waitFor(() => state.sends.length === 4, "retry followed by both queued messages");
      assert.deepEqual(state.sends, ["First", "First", "Second", "Third"]);
      assert.equal(state.bodies[1].responseStyle, "balanced", "retry keeps the original style");
      assert.equal(state.bodies[2].inputMethod, "typed");
      assert.equal(state.bodies[2].responseStyle, "balanced");
      assert.equal(state.bodies[3].responseStyle, width === 1280 ? "concise" : "balanced");
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test(`${width}px: a reply whose stream is lost is followed again and finishes, with no error and nothing sent twice`, { skip }, async () => {
    reset("lost");
    const { context, page, errors, box } = await open(width);
    try {
      await box.fill("Write the long brief");
      await box.press("Enter");
      await page.getByText("Partial").waitFor();
      state.cut();
      await page.getByText("The whole answer, finished while the tab was away.").waitFor({ timeout: 15000 });
      assert.equal(state.sends.length, 1, "sent once");
      assert.equal(state.attaches, 1, "followed the same reply");
      assert.equal(await page.locator(".chat-banner").count(), 0, "no error banner");
      assert.equal(await page.locator(".composer__send--stop").count(), 0, "not left busy");
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test(`${width}px: a failed reply shows one banner, with Retry`, { skip }, async () => {
    reset("service");
    const { context, page, errors, box } = await open(width);
    try {
      await box.fill("Explain the plan");
      await box.press("Enter");
      await page.locator(".chat-banner").waitFor();
      await page.waitForTimeout(300);
      assert.equal(await page.getByText(UNAVAILABLE).count(), 1, "the sentence is shown once");
      assert.equal(await page.locator(".workspace-notice").count(), 0, "no second, page-wide notice");
      assert.equal(await page.locator(".chat-banner").getByRole("button", { name: /Retry/ }).count(), 1);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test("an unstored web-searched answer: shown whole, kept on switching back and after a reload, and sent back for a follow-up", { skip }, async () => {
  reset("search");
  const { context, page, errors, box } = await open(1280);
  try {
    await box.fill("How do chloroplasts use light energy?");
    await box.press("Enter");
    await page.getByText(SEARCH_ANSWER).waitFor();
    // Away and back in this tab: the saved conversation has no answer text, and this tab's copy fills it in.
    await page.locator(".sidebar").getByText("Trip budget table").click();
    await page.waitForURL(/conversation=7d3e4f50/);
    await page.goBack();
    await page.waitForURL(new RegExp(`conversation=${CONVERSATION_ID}`));
    await page.getByText("How do chloroplasts use light energy?").first().waitFor();
    await page.getByText(SEARCH_ANSWER).waitFor();
    assert.equal(await page.locator(".search-answer-note").count(), 0);
    // A reload keeps it: this tab's copy (sessionStorage) fills in the saved conversation's empty answer. No note.
    await page.reload({ waitUntil: "networkidle" });
    await page.getByText("How do chloroplasts use light energy?").first().waitFor();
    await page.getByText(SEARCH_ANSWER).waitFor();
    assert.equal(await page.locator(".search-answer-note").count(), 0);
    // Kept in this tab's session storage only: never in local storage.
    const stored = await page.evaluate(() => ({ session: sessionStorage.getItem("vibhavgpt-search-answers"), local: Object.keys(localStorage).filter((key) => /search-answers/.test(key)) }));
    assert.match(stored.session, /Chloroplasts capture light energy/);
    assert.deepEqual(stored.local, []);
    // A follow-up after the reload still sends the answer and its source back, without the display-only cited flag.
    await box.fill("Explain that more simply");
    await box.press("Enter");
    await waitFor(() => state.bodies.length === 2, "the follow-up was sent");
    assert.deepEqual(state.bodies[1].sessionAnswers, [{ messageId: SEARCH_ANSWER_ID, content: SEARCH_ANSWER, sources: [SEARCH_SOURCE] }]);
    assert.equal(await page.getByText(/Temporary web-search request|was temporary and was not saved/).count(), 0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test("an unstored web-searched answer is not in another tab: a new tab shows the question and a quiet note", { skip }, async () => {
  reset("search");
  const first = await open(1280);
  try {
    await first.box.fill("How do chloroplasts use light energy?");
    await first.box.press("Enter");
    await first.page.getByText(SEARCH_ANSWER).waitFor();
  } finally { await first.context.close(); }
  // A new browsing context is a new tab with its own session storage: nothing to fill the answer in from.
  const { context, page, errors } = await open(1280);
  try {
    await page.getByText("How do chloroplasts use light energy?").first().waitFor();
    await page.locator(".search-answer-note").first().waitFor();
    assert.match(await page.locator(".search-answer-note").first().textContent(), /kept only until this tab is closed/);
    assert.equal(await page.getByText(SEARCH_ANSWER).count(), 0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test("signing out clears this tab's kept web-search answers, and another account never sees them", { skip }, async () => {
  reset("search");
  const { context, page, errors, box } = await open(1280);
  try {
    await box.fill("How do chloroplasts use light energy?");
    await box.press("Enter");
    await page.getByText(SEARCH_ANSWER).waitFor();
    assert.match(await page.evaluate(() => sessionStorage.getItem("vibhavgpt-search-answers")), /Chloroplasts capture light energy/);
    await page.locator("button.account").click();
    await page.locator("[role='menuitem']", { hasText: "Sign out" }).click();
    await page.locator(".composer__input").first().waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => sessionStorage.getItem("vibhavgpt-search-answers")), null);
    assert.doesNotMatch(await page.locator("body").textContent(), /Chloroplasts capture light energy/);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
  // A copy left by another account in this tab is cleared before anything is shown, never filled into this account's chat.
  const other = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: "reduce" });
  try {
    await other.addInitScript(([id, conversationId, text]) => {
      if (!sessionStorage.getItem("seeded")) {
        sessionStorage.setItem("seeded", "1");
        sessionStorage.setItem("vibhavgpt-search-answers", JSON.stringify({ v: 1, owner: "usr_someone_else", entries: [[id, { conversationId, text }]] }));
      }
    }, [SEARCH_ANSWER_ID, CONVERSATION_ID, SEARCH_ANSWER]);
    const page2 = await other.newPage();
    await page2.goto(`${base}/app/chat?conversation=${CONVERSATION_ID}`, { waitUntil: "networkidle" });
    await page2.getByText("How do chloroplasts use light energy?").first().waitFor();
    await page2.locator(".search-answer-note").first().waitFor();
    assert.equal(await page2.getByText(SEARCH_ANSWER).count(), 0);
    assert.doesNotMatch(await page2.evaluate(() => sessionStorage.getItem("vibhavgpt-search-answers") ?? ""), /Chloroplasts/);
  } finally { await other.close(); }
});
