// "Ask VibhavGPT" from selected text, in regular Chat and the Buddy companion chat (components/AskFromSelection.jsx), on the built app
// with the design fixture and a stand-in chat stream (no paid calls). Selecting message text shows a small button beside the selection;
// pressing it puts the text above the message box as a removable quote and focuses the box, keeping any draft. Nothing is sent until the
// person sends it, and then the quote goes as its own field. Covered: a real mouse selection, a selection across paragraphs, keyboard
// selection (Tab to the button, Enter), touch selection on a phone (the button below the selection, a 44px target), copying while the
// button shows, Escape, no button outside messages or in Study, the companion chat, and light and dark at 1280px and 375px.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "@playwright/test";
import { CONVERSATION_ID, serve, systemBrowser } from "../scripts/design-capture.mjs";
import { DEFAULT_BUDDY, normalizeBuddy } from "../frontend/src/buddy/buddy-model.js";

const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const executablePath = systemBrowser();
const skip = !built || !executablePath ? "needs frontend/dist and a local Chromium" : false;
let browser; let server; let base;

before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  server = serve({ signedIn: true, emptyLibrary: false, images: false, onboarding: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.close(); });

const CONVERSATION = `/app/chat?conversation=${CONVERSATION_ID}`;
const REPLY = "Good question! The resonance holds because each moon's pull nudges the next.";
const TEMP_ID = "22222222-2222-4222-8222-222222222222";
const LAST_REPLY_FIRST = "Tides between Jupiter and Io move energy outward";
const LAST_REPLY_SECOND = "Over millions of years the ratio holds";

async function open(route, { width = 1280, height = 800, theme = "light" } = {}) {
  const touch = width < 760;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, isMobile: touch, hasTouch: touch });
  const store = { sent: [] };
  await context.route("**/api/me/preferences", (r) => r.fulfill({ json: { preferences: { accent: null, sidebarHidden: [], imageWatermark: { enabled: true, locked: true }, matureContent: { enabled: false }, imageContext: { enabled: true }, buddy: normalizeBuddy(DEFAULT_BUDDY) } } }));
  await context.route("**/api/chat/stream", async (r) => {
    const body = JSON.parse(r.request().postData() || "{}");
    store.sent.push(body);
    const ev = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    const id = body.conversationId ?? (body.temporary ? TEMP_ID : CONVERSATION_ID);
    await r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: ev("conversation", { conversationId: id }) + ev("delta", { text: REPLY }) + ev("complete", { reply: REPLY, conversationId: id, temporary: Boolean(body.temporary), model: "lumen", modelKey: "lumen" }) }).catch(() => {});
  });
  await context.addInitScript(({ sky }) => { localStorage.setItem("vibhavgpt-theme", sky); localStorage.setItem("vibhavgpt-theme-chosen", "1"); }, { sky: theme });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${base}${route}`, { waitUntil: "networkidle" });
  if (route.includes("conversation=")) await settled(page);
  return { context, page, store, problems };
}

// On a slower machine the conversation is drawn after the page goes quiet, then scrolled to its end. Wait for its last reply and for the
// thread to stop moving, so the tests' selections land on the text they aim at.
async function settled(page) {
  await page.locator(".chat__thread").getByText(LAST_REPLY_FIRST).first().waitFor({ timeout: 20000 });
  await page.waitForFunction(() => new Promise((resolve) => {
    const where = () => [document.querySelector(".chat__scroll")?.scrollTop, document.querySelector(".chat__thread")?.getBoundingClientRect().top].join();
    const first = where();
    setTimeout(() => resolve(where() === first), 300);
  }), null, { timeout: 15000 });
}

// Selects from the start of `from` to the end of `to` (both inside message text under `scope`), as a range on the page.
async function selectText(page, from, to = from, scope = ".chat__thread") {
  await page.evaluate(({ from, to, scope }) => {
    const root = document.querySelector(scope);
    const find = (needle) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.data.indexOf(needle);
        if (at >= 0) return { node, at };
      }
      throw new Error(`not found: ${needle}`);
    };
    const start = find(from); const end = find(to);
    const range = document.createRange();
    range.setStart(start.node, start.at);
    range.setEnd(end.node, end.at + to.length);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }, { from, to, scope });
}
const rectOf = (page, from, to = from) => page.evaluate(({ from, to }) => {
  const walker = document.createTreeWalker(document.querySelector(".chat__thread"), NodeFilter.SHOW_TEXT);
  let start; let end;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!start && node.data.includes(from)) start = { node, at: node.data.indexOf(from) };
    if (node.data.includes(to)) end = { node, at: node.data.indexOf(to) + to.length };
  }
  const range = document.createRange(); range.setStart(start.node, start.at); range.setEnd(end.node, end.at);
  const first = range.getClientRects()[0]; const r = range.getBoundingClientRect();
  return { startX: first.left + 1, startY: first.top + first.height / 2, endX: [...range.getClientRects()].at(-1).right - 1, endY: [...range.getClientRects()].at(-1).top + first.height / 2, top: r.top, bottom: r.bottom };
}, { from, to });
const focused = (page, className) => page.waitForFunction((name) => document.activeElement?.classList.contains(name), className, { timeout: 2000 }).then(() => true, () => false);
const askButton = (page) => page.getByRole("button", { name: "Ask VibhavOS about the selected text" });
const contrast = (fg, bg) => {
  const lum = (c) => { const [r, g, b] = c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
};

for (const theme of ["light", "dark"]) {
  test(`1280px ${theme}: a mouse selection shows Ask VibhavGPT above it; pressing it quotes the text above the box, keeps the draft and sends nothing`, { skip }, async () => {
    const { context, page, store, problems } = await open(CONVERSATION, { theme });
    try {
      const input = page.locator(".composer__input");
      await input.waitFor({ timeout: 20000 });
      await input.fill("My draft so far.");
      const r = await rectOf(page, LAST_REPLY_FIRST);
      await page.mouse.move(r.startX, r.startY);
      await page.mouse.down();
      await page.mouse.move(r.endX, r.endY, { steps: 8 });
      assert.equal(await askButton(page).count(), 0, "nothing while the selection is still being dragged");
      await page.mouse.up();
      const button = askButton(page);
      await button.waitFor({ timeout: 2000 });
      const b = await button.boundingBox();
      assert.ok(b.y + b.height <= r.top, "above the selection");
      assert.ok(b.x >= 0 && b.x + b.width <= 1280);
      const colours = await button.evaluate((el) => ({ fg: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor }));
      assert.ok(contrast(colours.fg, colours.bg) >= 4.5, `readable: ${JSON.stringify(colours)}`);
      assert.equal(await page.evaluate(() => getSelection().toString().trim()), LAST_REPLY_FIRST, "the selection is untouched");

      await button.click();
      const quote = page.locator(".composer .composer-quote");
      await quote.waitFor();
      assert.equal((await quote.locator(".composer-quote__text").innerText()).trim(), LAST_REPLY_FIRST);
      assert.equal(await askButton(page).count(), 0);
      assert.equal(await focused(page, "composer__input"), true, "the box is focused");
      assert.equal(await input.inputValue(), "My draft so far.", "the draft is kept");
      assert.equal(await page.evaluate(() => document.activeElement.selectionStart === document.activeElement.value.length), true, "caret at the end");
      assert.equal(await input.getAttribute("placeholder"), "Ask VibhavOS");
      const layout = await page.evaluate(() => {
        const q = document.querySelector(".composer .composer-quote").getBoundingClientRect();
        const box = document.querySelector(".composer__input").getBoundingClientRect();
        const c = document.querySelector(".composer").getBoundingClientRect();
        return { above: q.bottom <= box.top + 0.5, wide: q.width >= c.width * 0.85 };
      });
      assert.deepEqual(layout, { above: true, wide: true }, "the quote has its own full row above the text");
      await page.waitForTimeout(400);
      assert.equal(store.sent.length, 0, "nothing is sent automatically");

      await page.keyboard.type(" Why does energy move outward?");
      await page.keyboard.press("Enter");
      await page.locator(".turn--user .message-quote").last().waitFor();
      assert.equal(store.sent.length, 1);
      assert.equal(store.sent[0].quote, LAST_REPLY_FIRST, "the quote goes as its own field");
      assert.equal(store.sent[0].message, "My draft so far. Why does energy move outward?");
      assert.equal(await page.locator(".composer .composer-quote").count(), 0, "the quote is used up");
      const bubble = page.locator(".turn--user .bubble--user").last();
      assert.equal((await bubble.locator(".message-quote").innerText()).trim(), LAST_REPLY_FIRST);
      assert.match(await bubble.innerText(), /Why does energy move outward\?$/);
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });
}

test("a selection across paragraphs is quoted with its line break; the quote can be removed, and a quote waits for a question", { skip }, async () => {
  const { context, page, store } = await open(CONVERSATION);
  try {
    await page.locator(".composer__input").waitFor({ timeout: 20000 });
    await selectText(page, LAST_REPLY_FIRST, LAST_REPLY_SECOND);
    await askButton(page).click();
    const text = await page.locator(".composer-quote__text").innerText();
    assert.match(text, new RegExp(`^${LAST_REPLY_FIRST}[^\\n]*\\n+${LAST_REPLY_SECOND}$`), JSON.stringify(text));
    const send = page.locator(".composer__send:not(.composer__send--stop)");
    if (await send.count()) assert.equal(await send.isDisabled(), true, "a quote alone cannot be sent");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    assert.equal(store.sent.length, 0);

    await page.getByRole("button", { name: "Remove quote" }).click();
    assert.equal(await page.locator(".composer-quote").count(), 0);
    assert.equal(await focused(page, "composer__input"), true, "focus back in the box");
    assert.equal(await page.locator(".composer__input").getAttribute("placeholder"), "Ask VibhavOS");
  } finally { await context.close(); }
});

test("keyboard: a selection extended with Shift+Arrow shows the button; Tab reaches it, Enter quotes, Escape dismisses", { skip }, async () => {
  const { context, page } = await open(CONVERSATION);
  try {
    await page.locator(".composer__input").waitFor({ timeout: 20000 });
    await selectText(page, "Tides between");
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    const button = askButton(page);
    await button.waitFor({ timeout: 2000 });
    await page.waitForFunction(() => document.querySelector(".ask-selection")?.dataset.via === "keyboard", null, { timeout: 2000 });
    await page.keyboard.press("Escape");
    await button.waitFor({ state: "detached" });
    assert.ok((await page.evaluate(() => getSelection().toString())).startsWith("Tides between"), "Escape leaves the selection alone");

    await page.keyboard.press("Shift+ArrowRight");
    await button.waitFor({ timeout: 2000 });
    await page.keyboard.press("Tab");
    assert.equal(await focused(page, "ask-selection"), true, "Tab moves to the button");
    await page.keyboard.press("Enter");
    await page.locator(".composer-quote").waitFor();
    assert.match(await page.locator(".composer-quote__text").innerText(), /^Tides between/);
    assert.equal(await focused(page, "composer__input"), true);
  } finally { await context.close(); }
});

test("copying still works while the button shows, and only message text gets the button (not the page around it, not Study)", { skip }, async () => {
  const { context, page } = await open(CONVERSATION);
  try {
    await page.locator(".composer__input").waitFor({ timeout: 20000 });
    await selectText(page, LAST_REPLY_FIRST);
    await askButton(page).waitFor({ timeout: 2000 });
    const copied = await page.evaluate(() => new Promise((resolve) => {
      document.addEventListener("copy", () => resolve(getSelection().toString()), { once: true });
      document.execCommand("copy");
    }));
    assert.equal(copied.trim(), LAST_REPLY_FIRST, "the copy gets the selection");
    // Pressing the button with the mouse does not take the selection away before the click lands.
    const b = await askButton(page).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    assert.equal((await page.evaluate(() => getSelection().toString())).trim(), LAST_REPLY_FIRST);
    await page.mouse.up();

    // Text outside the messages: no button.
    await page.evaluate(() => {
      const heading = document.querySelector(".turn__byline") ?? document.querySelector("h1, h2");
      const range = document.createRange(); range.selectNodeContents(heading);
      getSelection().removeAllRanges(); getSelection().addRange(range);
    });
    await page.waitForTimeout(250);
    assert.equal(await askButton(page).count(), 0, "a model name is not message text");

    await page.goto(`${base}/app/study?conversation=${CONVERSATION_ID}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(500);
    const studyText = await page.evaluate(() => {
      const target = document.querySelector("[data-quotable]");
      if (!target) return null;
      const range = document.createRange(); range.selectNodeContents(target);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      return getSelection().toString().slice(0, 20);
    });
    await page.waitForTimeout(250);
    assert.equal(await askButton(page).count(), 0, `not in Study (${studyText})`);
  } finally { await context.close(); }
});

for (const theme of ["light", "dark"]) {
  test(`375px ${theme}: a touch selection gets a 44px button below it (clear of the phone's Copy menu), and the quote fits the phone composer`, { skip }, async () => {
    const { context, page, store, problems } = await open(CONVERSATION, { width: 375, height: 740, theme });
    try {
      const input = page.locator(".composer__input");
      await input.waitFor({ timeout: 20000 });
      const r = await rectOf(page, LAST_REPLY_FIRST);
      await page.touchscreen.tap(r.startX, r.startY); // the last input was touch
      await selectText(page, LAST_REPLY_FIRST);
      const button = askButton(page);
      await button.waitFor({ timeout: 3000 });
      assert.equal(await button.getAttribute("data-via"), "touch");
      // Measured once its 160ms entry (a scale from 0.96) has finished: the bounding box includes the transform, so a slow runner
      // could otherwise catch it a fraction of a pixel short of its resting 44px.
      await button.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      const b = await button.boundingBox();
      const now = await rectOf(page, LAST_REPLY_FIRST);
      assert.ok(b.height >= 44, `44px target (${b.height})`);
      assert.ok(b.y >= now.bottom, "below the selection");
      assert.ok(b.x >= 0 && b.x + b.width <= 375);
      await button.tap();
      const quote = page.locator(".composer .composer-quote");
      await quote.waitFor();
      const m = await page.evaluate(() => {
        const q = document.querySelector(".composer-quote").getBoundingClientRect();
        const c = document.querySelector(".composer").getBoundingClientRect();
        const remove = document.querySelector(".composer-quote__remove");
        const before = getComputedStyle(remove, "::before");
        return { inside: q.left >= c.left && q.right <= c.right + 0.5, overflowX: document.documentElement.scrollWidth - innerWidth, removeTarget: remove.getBoundingClientRect().width - parseFloat(before.left) - parseFloat(before.right) };
      });
      assert.equal(m.inside, true, "inside the composer");
      assert.equal(m.overflowX, 0);
      assert.ok(m.removeTarget >= 44, `Remove is a 44px target (${m.removeTarget})`);
      // The corner buddy rises above the taller box at once (well inside its once-a-second check), so it never covers Remove.
      await page.waitForTimeout(250);
      const overlap = await page.evaluate(() => {
        const dock = document.querySelector(".buddy-dock .buddy")?.getBoundingClientRect();
        const c = document.querySelector(".composer").getBoundingClientRect();
        return dock ? Math.max(0, Math.min(dock.bottom, c.bottom) - Math.max(dock.top, c.top)) * Math.max(0, Math.min(dock.right, c.right) - Math.max(dock.left, c.left)) : 0;
      });
      assert.equal(overlap, 0, "the corner buddy does not cover the composer or its quote");
      await page.keyboard.type("What does that mean?"); // straight into the box: it was focused by the tap itself
      assert.equal(await input.inputValue(), "What does that mean?");
      await page.getByRole("button", { name: "Send message" }).tap();
      await page.locator(".turn--user .message-quote").last().waitFor();
      assert.equal(store.sent[0].quote, LAST_REPLY_FIRST);
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });
}

for (const [width, theme] of [[1280, "light"], [375, "dark"]]) {
  test(`companion chat at ${width}px ${theme}: quoting a reply puts it above the companion's box, and it is sent as data on the temporary chat`, { skip }, async () => {
    const { context, page, store, problems } = await open(CONVERSATION, { width, height: width < 760 ? 740 : 800, theme });
    try {
      await page.locator(".buddy-dock .buddy").click({ timeout: 20000 });
      const dialog = page.getByRole("dialog", { name: DEFAULT_BUDDY.name });
      await page.locator(".buddy-chat__input").fill("Tell me about Io");
      await page.keyboard.press("Enter");
      await dialog.locator(".buddy-chat__message[data-role='assistant']").filter({ hasText: REPLY }).waitFor();
      if (width < 760) await page.touchscreen.tap(20, 200).catch(() => {});
      await selectText(page, "each moon's pull", "each moon's pull", ".buddy-chat__log");
      const button = askButton(page);
      await button.waitFor({ timeout: 3000 });
      const inside = await page.evaluate(() => {
        const b = document.querySelector(".ask-selection").getBoundingClientRect(); const p = document.querySelector(".buddy-chat").getBoundingClientRect();
        return document.querySelector(".buddy-chat").contains(document.querySelector(".ask-selection")) && b.left >= p.left && b.right <= p.right && b.top >= p.top && b.bottom <= p.bottom;
      });
      assert.equal(inside, true, "inside the panel (on a phone it is a dialog that keeps focus inside)");
      await page.keyboard.press("Escape");
      await button.waitFor({ state: "detached" });
      assert.equal(await dialog.isVisible(), true, "Escape dismissed the button, not the chat");
      await selectText(page, "each moon's pull", "each moon's pull", ".buddy-chat__log");
      await button.click();
      await page.locator(".buddy-chat .composer-quote").waitFor();
      assert.equal(await focused(page, "buddy-chat__input"), true);
      assert.equal(await page.locator(".buddy-chat__input").getAttribute("placeholder"), "Ask about the quote");
      assert.equal(store.sent.length, 1, "nothing sent by quoting");
      await page.keyboard.type("Which pull?");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelectorAll(".buddy-chat__message[data-role='assistant']").length === 2);
      const body = store.sent[1];
      assert.equal(body.quote, "each moon's pull");
      assert.equal(body.message, "Which pull?");
      assert.equal(body.temporary, true); assert.equal(body.companion, true); assert.equal(body.conversationId, TEMP_ID);
      assert.equal((await dialog.locator(".buddy-chat__message[data-role='user'] .message-quote").last().innerText()).trim(), "each moon's pull");
      assert.equal(await page.locator(".buddy-chat .composer-quote").count(), 0);
      if (width >= 760) assert.equal(await page.locator(".composer .composer-quote").count(), 0, "the main composer was not touched");
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });
}

test("a blockquote the person typed stays their own text; only a turn sent with a quote shows the quote card, after a reload too", { skip }, async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    await context.route("**/api/me/preferences", (r) => r.fulfill({ json: { preferences: { accent: null, sidebarHidden: [], imageWatermark: { enabled: true, locked: true }, matureContent: { enabled: false }, imageContext: { enabled: true }, buddy: normalizeBuddy(DEFAULT_BUDDY) } } }));
    const history = [
      { id: "t1", role: "user", content: "> To be or not to be\n\nWho wrote this?", createdAt: "2026-10-30T14:58:00.000Z" },
      { id: "t2", role: "assistant", model: "lumen", content: "Shakespeare, in Hamlet.", createdAt: "2026-10-30T14:58:10.000Z" },
      { id: "t3", role: "user", content: "> Shakespeare, in Hamlet.\n\nWhich act?", quoted: true, createdAt: "2026-10-30T14:59:00.000Z" },
      { id: "t4", role: "assistant", model: "lumen", content: "Act 3, Scene 1.", createdAt: "2026-10-30T14:59:10.000Z" },
    ];
    await context.route(`**/api/chat/conversations/${CONVERSATION_ID}**`, (r) => r.fulfill({ json: { conversation: { id: CONVERSATION_ID, title: "Hamlet", model: "lumen", mode: "chat", updatedAt: "2026-10-30T15:00:00.000Z" }, history, hasMore: false, nextCursor: null } }));
    const page = await context.newPage();
    const problems = [];
    page.on("pageerror", (error) => problems.push(error.message));
    await page.goto(`${base}${CONVERSATION}`, { waitUntil: "networkidle" });
    const bubbles = page.locator(".turn--user .bubble--user");
    await bubbles.nth(1).waitFor({ timeout: 20000 });
    assert.equal(await bubbles.nth(0).locator(".message-quote").count(), 0, "typed Markdown is not shown as a quote card");
    assert.match(await bubbles.nth(0).innerText(), /To be or not to be/);
    assert.match(await bubbles.nth(0).innerText(), /Who wrote this\?/);
    assert.equal((await bubbles.nth(1).locator(".message-quote").innerText()).trim(), "Shakespeare, in Hamlet.", "the quoted turn keeps its card");
    assert.match(await bubbles.nth(1).innerText(), /Which act\?$/);
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});
