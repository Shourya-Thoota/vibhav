// Buddy Phase 2 in a real browser, against the built app and the design fixture: the corner buddy on workspace pages (a named button that
// never covers the composer, stepping aside on the new-chat home where the home buddy opens the chat instead), the companion chat (a
// labelled dialog; a temporary Lumen chat on the shared chat stream with the companion flag; replies announced; Escape returns focus),
// quick-hide (this device only: nothing is saved to the account, it survives a reload, the tab brings it back), a buddy that is off
// (nothing at all), a phone (the chat fills the screen, every control is at least 44px, focus stays inside), a refused message (said in
// words, with Try again), the moods following the chat, and reduced motion (nothing animates). The fixture has no preferences API or chat
// stream, so each test answers them itself; no request leaves the machine and nothing is generated. Needs `npm run build`.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "@playwright/test";
import { CONVERSATION_ID, serve, systemBrowser } from "../scripts/design-capture.mjs";
import { DEFAULT_BUDDY, normalizeBuddy } from "../frontend/src/buddy/buddy-model.js";
import { normalizeBuddyProfile } from "../frontend/src/buddy/buddy-profile.js";

const executablePath = systemBrowser();
const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;

let browser; let server; let base;
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  server = serve({ signedIn: true, emptyLibrary: false, images: false, onboarding: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.close(); });

const REPLY = "You've got this! One small step, then the next.";
const TEMP_ID = "11111111-1111-4111-8111-111111111111";
const CONVERSATION = `/app/chat?conversation=${CONVERSATION_ID}`;

// `chat` shapes the stand-in chat stream: status answers with an error instead; delay holds the reply back (ms) so moods can be seen;
// held holds the first reply back until the test calls store.release(), however slow the machine.
async function open(route, { width = 1280, height = 800, theme = "light", reducedMotion = "no-preference", saved = { ...DEFAULT_BUDDY }, profile = null, chat = {}, tucked = false } = {}) {
  const touch = width < 760;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion, isMobile: touch, hasTouch: touch });
  const store = { patches: [], sent: [], saved: { ...saved }, profile, refuseSave: false };
  await context.route("**/api/me/preferences", async (r) => {
    if (r.request().method() === "PATCH") {
      const body = JSON.parse(r.request().postData() || "{}");
      store.patches.push(body);
      if (store.refuseSave) return r.fulfill({ status: 500, json: { error: "no" } });
      store.saved = { ...store.saved, ...body.buddy };
      if (body.buddyProfile) store.profile = { ...store.profile, ...body.buddyProfile };
    }
    await r.fulfill({ json: { preferences: { accent: null, sidebarHidden: [], imageWatermark: { enabled: true, locked: true }, matureContent: { enabled: false }, imageContext: { enabled: true }, buddy: normalizeBuddy(store.saved), buddyProfile: normalizeBuddyProfile(store.profile) } } });
  });
  await context.route("**/api/chat/stream", async (r) => {
    store.sent.push(JSON.parse(r.request().postData() || "{}"));
    if (chat.status) return r.fulfill({ status: chat.status, json: { error: "You've reached your plan's limit for now.", code: "usage_limit" } });
    if (chat.delay) await new Promise((resolve) => setTimeout(resolve, chat.delay));
    if (chat.held) { const first = store.sent.length === 1; if (first) await new Promise((resolve) => { store.release = resolve; }); }
    const ev = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    // A cancelled request can no longer be answered; the late reply is simply lost, as it would be on the network.
    await r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: ev("conversation", { conversationId: TEMP_ID }) + REPLY.split(/(?<= )/).map((text) => ev("delta", { text })).join("") + ev("complete", { reply: REPLY, conversationId: TEMP_ID, temporary: true, modelKey: "lumen" })  }).catch(() => {});
  });
  // Records, in the page, every chat request whose signal was aborted. (Playwright's requestfailed event is not reliable for a request
  // the route is still holding back.)
  await context.addInitScript(() => {
    window.__cancelledChats = 0;
    const original = window.fetch;
    window.fetch = (input, init) => {
      if (String(input?.url ?? input).includes("/api/chat/stream")) init?.signal?.addEventListener("abort", () => { window.__cancelledChats += 1; });
      return original(input, init);
    };
  });
  await context.addInitScript(({ sky, tucked }) => {
    localStorage.setItem("vibhavgpt-theme", sky); localStorage.setItem("vibhavgpt-theme-chosen", "1");
    if (tucked && !sessionStorage.getItem("tuck-set")) { localStorage.setItem("vibhavgpt-buddy-tucked:usr_design_sample", "1"); sessionStorage.setItem("tuck-set", "1"); }
  }, { sky: theme, tucked });
  const page = await context.newPage();
  const problems = []; const external = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("request", (request) => { if (!request.url().startsWith(base) && !request.url().startsWith("data:")) external.push(request.url()); });
  await page.goto(`${base}${route}`, { waitUntil: "networkidle" });
  return { context, page, problems, external, store };
}
const dock = (page) => page.locator(".buddy-dock .buddy");
const panel = (page) => page.getByRole("dialog", { name: DEFAULT_BUDDY.name });

for (const [width, height] of [[1280, 800], [375, 667]]) {
  test(`${width}px: the corner buddy is a named button on a conversation page, never over the composer, and steps aside on the new-chat home`, { skip }, async () => {
    const { context, page, problems, external } = await open(CONVERSATION, { width, height });
    try {
      await dock(page).waitFor({ timeout: 20000 });
      await page.locator(".composer").waitFor();
      await page.waitForTimeout(1300);
      const m = await page.evaluate(() => {
        const buddy = document.querySelector(".buddy-dock .buddy"); const b = buddy.getBoundingClientRect();
        const c = document.querySelector(".composer").getBoundingClientRect();
        const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        const hide = document.querySelector(".buddy-dock__hide").getBoundingClientRect();
        return {
          tag: buddy.tagName, label: buddy.getAttribute("aria-label"), expanded: buddy.getAttribute("aria-expanded"),
          overlap: !(b.right <= c.left || b.left >= c.right || b.bottom <= c.top || b.top >= c.bottom),
          centreIsBuddy: buddy.contains(hit), inView: b.bottom <= innerHeight && b.right <= innerWidth && b.top >= 0,
          size: Math.round(b.width), hideSize: Math.round(Math.max(hide.width, hide.height)), overflowX: document.documentElement.scrollWidth - innerWidth,
        };
      });
      assert.equal(m.tag, "BUTTON");
      assert.equal(m.label, `Chat with ${DEFAULT_BUDDY.name}`);
      assert.equal(m.expanded, "false");
      assert.equal(m.overlap, false, "never over the composer");
      assert.equal(m.centreIsBuddy, true, "nothing covers the buddy's middle");
      assert.ok(m.inView);
      assert.equal(m.size, 56);
      assert.equal(m.overflowX, 0);
      assert.equal(await page.getByRole("button", { name: `Hide ${DEFAULT_BUDDY.name}` }).count(), 1);

      // The new-chat home: the home buddy is the way in, so the corner one is not shown.
      await page.goto(`${base}/app/chat`, { waitUntil: "networkidle" });
      await page.locator(".buddy-home .buddy").waitFor();
      assert.equal(await dock(page).isVisible(), false, "one buddy on screen");
      assert.deepEqual(external, []);
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });
}

test("the companion chat: opened from the home buddy, a labelled dialog; a temporary Lumen chat on the shared stream; Escape gives focus back", { skip }, async () => {
  const { context, page, problems, store } = await open("/app/chat");
  try {
    const home = page.locator(".buddy-home .buddy");
    await home.waitFor({ timeout: 20000 });
    assert.equal(await home.getAttribute("aria-label"), DEFAULT_BUDDY.name, "Phase 1's name is kept");
    assert.equal(await home.getAttribute("aria-haspopup"), "dialog");
    await home.click();
    const dialog = panel(page);
    await dialog.waitFor();
    await page.waitForFunction(() => document.activeElement?.classList.contains("buddy-chat__input"), null, { timeout: 2000 }); // focus goes to the message box
    assert.match(await dialog.innerText(), /temporary: they don't use or add to your memory, aren't kept in your chat list and are deleted after 24 hours/);

    await page.keyboard.type("Cheer me on");
    await page.keyboard.press("Enter");
    await dialog.locator(".buddy-chat__message[data-role='assistant']").filter({ hasText: REPLY }).waitFor();
    await page.getByRole("button", { name: "Tell me a fun fact" }).count().then((n) => assert.equal(n, 0, "suggestions give way to the chat"));
    await page.locator(".buddy-chat__input").fill("Thanks!");
    await page.getByRole("button", { name: `Send to ${DEFAULT_BUDDY.name}` }).click();
    await page.waitForFunction(() => document.querySelectorAll(".buddy-chat__message[data-role='assistant']").length === 2);

    assert.equal(store.sent.length, 2);
    for (const body of store.sent) {
      assert.equal(body.model, "lumen"); assert.equal(body.mode, "chat");
      assert.equal(body.temporary, true); assert.equal(body.companion, true);
      assert.deepEqual(body.attachmentIds, []);
      for (const key of ["useMemory", "memoryRecap", "selectedConnectors", "selectedSkillIds", "groupId"]) assert.ok(!(key in body), `no ${key}`);
    }
    assert.equal(store.sent[0].conversationId, undefined, "the first message starts a temporary chat");
    assert.equal(store.sent[1].conversationId, TEMP_ID, "the next continues it");
    assert.equal(await dialog.locator("[role='log']").getAttribute("aria-live"), "polite", "replies are announced");
    assert.deepEqual(store.patches, [], "chatting never changes the saved buddy");

    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await page.locator(".buddy-chat, [aria-modal='true'], .buddy-chat__input").count(), 0, "a closed chat leaves nothing on the page");
    assert.equal(await page.evaluate(() => document.activeElement?.closest(".buddy-home") !== null), true, "focus back on the home buddy");
    // The conversation is still there when it is opened again; New chat starts over.
    await home.click();
    assert.equal(await dialog.locator(".buddy-chat__message").count(), 4);
    await dialog.getByRole("button", { name: "New chat" }).click();
    assert.equal(await dialog.locator(".buddy-chat__message").count(), 0);
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

// The request lifecycle (frontend/src/buddy/companion-turn.js). The stand-in stream holds its reply back, and the chat is reset or the
// buddy turned off while it waits: the request is cancelled, and nothing from it (the reply, its words or its conversation id) ever
// lands in what replaced it.
test("New chat while a reply is on its way: the request is cancelled and the late reply never reaches the new chat", { skip }, async () => {
  const { context, page, problems, store } = await open(CONVERSATION, { chat: { held: true } });
  try {
    await dock(page).click();
    const dialog = panel(page);
    await page.locator(".buddy-chat__input").fill("Tell me something");
    await page.keyboard.press("Enter");
    await dialog.locator(".buddy-chat__message[data-role='user']").waitFor();
    await page.waitForFunction(() => document.querySelector(".buddy-chat__avatar")?.dataset.mood === "thinking");
    while (!store.release) await page.waitForTimeout(20); // the request has reached the stand-in server and is being held
    await dialog.getByRole("button", { name: "New chat" }).click();
    assert.equal(await dialog.locator(".buddy-chat__message").count(), 0, "the new chat starts empty");
    store.release(); // the old reply is sent now, after the reset
    await page.waitForTimeout(800);
    assert.equal(await dialog.locator(".buddy-chat__message").count(), 0, "nothing from the old stream lands in it");
    assert.equal(await dialog.locator(".buddy-chat__error").count(), 0, "and no stopped or error note either");
    assert.equal(await page.evaluate(() => window.__cancelledChats), 1, "the old request was cancelled");
    assert.equal(await page.locator(".buddy-chat__avatar").getAttribute("data-mood"), "idle");

    // The next message starts a fresh temporary chat: the old one's id was never taken up.
    await page.locator(".buddy-chat__input").fill("Hello again");
    await page.keyboard.press("Enter");
    await dialog.locator(".buddy-chat__message[data-role='assistant']").filter({ hasText: REPLY }).waitFor({ timeout: 5000 });
    assert.equal(store.sent.length, 2);
    assert.equal(store.sent[1].conversationId, undefined, "a new chat, not the old one continued");
    assert.equal(await dialog.locator(".buddy-chat__message").count(), 2, "just this chat's message and reply");
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

test("turning the buddy off in Settings while a reply is on its way closes the chat and cancels the request", { skip }, async () => {
  const { context, page, problems, store } = await open("/app/settings/appearance", { chat: { held: true } });
  try {
    await dock(page).click();
    const dialog = panel(page);
    await page.locator(".buddy-chat__input").fill("Tell me something");
    await page.keyboard.press("Enter");
    await dialog.locator(".buddy-chat__message[data-role='user']").waitFor();
    while (!store.release) await page.waitForTimeout(20); // the request has reached the stand-in server and is being held
    // The chat on wider screens is a panel, so Settings stays usable beside it.
    await page.locator("#buddy-settings").getByRole("radio", { name: "Hide" }).click();
    await dialog.waitFor({ state: "detached", timeout: 3000 });
    assert.equal(store.saved.enabled, false);
    store.release();
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => window.__cancelledChats), 1, "the request was cancelled");
    assert.equal(await page.locator(".buddy-chat, .buddy-dock, .buddy-tab").count(), 0, "no chat, corner buddy or tab");

    // Turned back on, the chat is a fresh one: the cancelled reply never arrived in it.
    await page.locator("#buddy-settings").getByRole("radio", { name: "Show" }).click();
    await dock(page).waitFor();
    await dock(page).click();
    await panel(page).waitFor();
    assert.equal(await panel(page).locator(".buddy-chat__message").count(), 0);
    assert.equal(store.sent.length, 1);
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

test("moods follow the chat: thinking while it waits, talking or happy as the reply lands, then back to idle", { skip }, async () => {
  const { context, page } = await open(CONVERSATION, { chat: { delay: 900 } });
  try {
    await dock(page).click();
    const avatar = page.locator(".buddy-chat__avatar");
    await page.locator(".buddy-chat__input").fill("Hi");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(250);
    assert.equal(await avatar.getAttribute("data-mood"), "thinking");
    assert.match(await page.locator(".buddy-chat__status").innerText(), /is thinking/);
    await page.waitForFunction(() => document.querySelector(".buddy-chat__avatar")?.dataset.mood === "happy", null, { timeout: 5000 });
    await page.waitForFunction(() => document.querySelector(".buddy-chat__avatar")?.dataset.mood === "idle", null, { timeout: 5000 });
    // Three quick presses: a giggle. The presses must land within the figure's 1.2-second window, so they are sent as real mouse clicks
    // at the avatar's centre, one straight after another. locator.click() waits for the figure to hold still before each press, and the
    // figure is animated, so on a slow machine three of those waits can outlast the window (the mood is then the petting "happy").
    await avatar.evaluate((element) => {
      window.__avatarPresses = [];
      element.addEventListener("click", () => window.__avatarPresses.push(performance.now()));
    });
    const box = await avatar.boundingBox();
    assert.ok(box, "the avatar should be on screen");
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    for (let i = 0; i < 3; i += 1) await page.mouse.click(x, y);
    const presses = await page.evaluate(() => window.__avatarPresses);
    assert.equal(presses.length, 3, "all three presses should reach the avatar");
    assert.ok(presses[2] - presses[0] < 1200, `the three presses should land within 1.2 seconds (took ${Math.round(presses[2] - presses[0])}ms)`);
    await page.waitForFunction(() => document.querySelector(".buddy-chat__avatar")?.dataset.mood === "giggle", null, { timeout: 1000 });
  } finally { await context.close(); }
});

test("quick-hide: one press tucks the buddy into a tab on this device only; it survives a reload and the tab brings it back", { skip }, async () => {
  const { context, page, store } = await open(CONVERSATION);
  try {
    await dock(page).waitFor({ timeout: 20000 });
    await page.getByRole("button", { name: `Hide ${DEFAULT_BUDDY.name}` }).click();
    const tab = page.getByRole("button", { name: `Show ${DEFAULT_BUDDY.name}` });
    await tab.waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("buddy-tab")), true, "focus moves to the tab");
    assert.equal(await dock(page).count(), 0);
    assert.deepEqual(store.patches, [], "nothing is saved to the account");
    assert.equal(await page.evaluate(() => localStorage.getItem("vibhavgpt-buddy-tucked:usr_design_sample")), "1");
    const box = await tab.boundingBox();
    assert.ok(box.width >= 30 && box.height >= 44, `a real target (${box.width}x${box.height})`);

    await page.goto(`${base}/app/chat`, { waitUntil: "networkidle" });
    await page.locator(".opening__title").waitFor({ timeout: 20000 });
    assert.equal(await page.locator(".buddy-home .buddy").count(), 0, "tucked away from home too");
    await page.reload({ waitUntil: "networkidle" });
    await tab.waitFor();
    await tab.click();
    await page.locator(".buddy-home .buddy").waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("vibhavgpt-buddy-tucked:usr_design_sample")), null);
    assert.deepEqual(store.patches, []);
  } finally { await context.close(); }

  // Hiding from inside the chat closes it and tucks the buddy away.
  const second = await open(CONVERSATION);
  try {
    await dock(second.page).click();
    await panel(second.page).getByRole("button", { name: "Hide", exact: true }).click();
    await second.page.getByRole("button", { name: `Show ${DEFAULT_BUDDY.name}` }).waitFor();
    assert.equal(await panel(second.page).isVisible(), false);
  } finally { await second.context.close(); }
});

test("a buddy that is off in Settings leaves no corner buddy, tab or chat anywhere in the workspace", { skip }, async () => {
  const { context, page } = await open(CONVERSATION, { saved: { ...DEFAULT_BUDDY, enabled: false }, tucked: true });
  try {
    await page.locator(".composer").waitFor({ timeout: 20000 });
    await page.waitForTimeout(600);
    assert.equal(await page.locator(".buddy, .buddy-dock, .buddy-tab, .buddy-chat").count(), 0);
  } finally { await context.close(); }
});

test("375px: the chat fills the screen, every control is at least 44px, and focus stays inside", { skip }, async () => {
  const { context, page } = await open(CONVERSATION, { width: 375, height: 667 });
  try {
    await dock(page).click();
    const dialog = panel(page);
    await dialog.waitFor();
    assert.equal(await dialog.getAttribute("aria-modal"), "true");
    await page.waitForTimeout(400); // the 200ms opening animation
    const box = await dialog.boundingBox();
    assert.deepEqual([box.x, box.y, box.width, box.height].map(Math.round), [0, 0, 375, 667]);
    const small = await dialog.evaluate((element) => [...element.querySelectorAll("button, textarea")]
      .filter((control) => control.getClientRects().length)
      .map((control) => ({ name: control.getAttribute("aria-label") || control.textContent.trim(), ...control.getBoundingClientRect().toJSON() }))
      .filter((r) => r.height < 44 || (r.width < 44 && !r.name.startsWith("Play with"))));
    assert.deepEqual(small.map((r) => `${r.name} ${Math.round(r.width)}x${Math.round(r.height)}`), []);
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest(".buddy-chat"))), true, `focus inside after ${i + 1} tabs`);
    }
  } finally { await context.close(); }
});

test("a refused message is explained in words with Try again, and the buddy stays calm", { skip }, async () => {
  const { context, page, store } = await open(CONVERSATION, { chat: { status: 429 } });
  try {
    await dock(page).click();
    await page.locator(".buddy-chat__input").fill("Hello");
    await page.keyboard.press("Enter");
    const alert = page.locator(".buddy-chat__error[role='alert']");
    await alert.waitFor();
    assert.ok((await alert.innerText()).length > 20);
    assert.equal(await page.locator(".buddy-chat__avatar").getAttribute("data-mood"), "idle");
    await alert.getByRole("button", { name: "Try again" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".buddy-chat__message[data-role='user']").length === 1);
    assert.equal(store.sent.length, 2, "Try again sends the same message once more");
    assert.equal(store.sent[1].message, "Hello");
  } finally { await context.close(); }
});

for (const [name, setup] of [
  ["the device's reduced motion", { reducedMotion: "reduce" }],
  ["the app's own Reduce motion setting", { appMotion: true }],
]) {
  test(`${name}: the corner buddy and the chat do not animate, and moods are still looks only`, { skip }, async () => {
    const { context, page } = await open(CONVERSATION, { reducedMotion: setup.reducedMotion ?? "no-preference", chat: { delay: 600 } });
    try {
      if (setup.appMotion) await page.evaluate(() => document.documentElement.setAttribute("data-motion", "reduce"));
      await dock(page).waitFor({ timeout: 20000 });
      const still = (selector) => page.evaluate((s) => [...document.querySelectorAll(s)].flatMap((root) => [".buddy__float", ".buddy__breath", ".buddy__ground", ".buddy__mouth", ".buddy__figure"].map((part) => getComputedStyle(root.querySelector(part)).animationName)), selector);
      assert.ok((await still(".buddy-dock .buddy")).every((value) => value === "none"));
      await dock(page).hover();
      await page.waitForTimeout(1200);
      assert.equal(await dock(page).getAttribute("data-mood"), "idle", "no petting reaction");
      await dock(page).click();
      assert.equal(await page.locator(".buddy-chat").evaluate((element) => getComputedStyle(element).animationName), "none");
      await page.locator(".buddy-chat__input").fill("Hi");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(200);
      assert.equal(await page.locator(".buddy-chat__avatar").getAttribute("data-mood"), "thinking", "the mood still shows");
      assert.ok((await still(".buddy-chat__avatar")).every((value) => value === "none"), "but nothing moves");
      assert.equal(await page.locator(".buddy-chat__loader").evaluate((element) => getComputedStyle(element).animationName), "none");
    } finally { await context.close(); }
  });
}

const say = async (page, text, replies) => {
  await page.locator(".buddy-chat__input").fill(text);
  await page.keyboard.press("Enter");
  await page.waitForFunction((n) => document.querySelectorAll(".buddy-chat__message[data-role='assistant']:not([aria-busy])").length === n, replies);
};

for (const [width, height, theme] of [[1280, 800, "light"], [375, 667, "dark"]]) {
  test(`${width}px ${theme}: "Remember that?" is offered only when it is on, saves only on Remember, and No thanks sticks`, { skip }, async () => {
    const off = await open("/app/chat", { width, height, theme, reducedMotion: "reduce", profile: { enabled: true, interests: ["go"] } });
    try {
      await off.page.locator(".buddy-home .buddy").click();
      await panel(off.page).waitFor();
      await off.page.waitForTimeout(300);
      await say(off.page, "I love chess", 1);
      assert.equal(await off.page.locator(".buddy-chat__offer").count(), 0, "personalization alone never asks");
      assert.deepEqual(off.store.patches, []);
    } finally { await off.context.close(); }

    const { context, page, problems, store } = await open("/app/chat", { width, height, theme, reducedMotion: "reduce", profile: { enabled: true, suggest: true, interests: ["go"] } });
    try {
      await page.locator(".buddy-home .buddy").click();
      await panel(page).waitFor();
      await page.waitForTimeout(300);
      await say(page, "I love chess", 1);
      const offer = page.locator(".buddy-chat__offer");
      await offer.getByText("Remember that you like “chess”?").waitFor();
      assert.deepEqual(store.patches, [], "an offer saves nothing");
      const boxes = await offer.getByRole("button").evaluateAll((buttons) => buttons.map((button) => { const r = button.getBoundingClientRect(); return { h: r.height, right: r.right }; }));
      for (const box of boxes) assert.ok(box.right <= width && (width > 700 || box.h >= 44), JSON.stringify(box));
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/buddy-offer-${width}-${theme}.png` });
      await offer.getByRole("button", { name: "No thanks" }).click();
      await say(page, "I love chess", 2);
      await page.waitForTimeout(200);
      assert.equal(await offer.count(), 0, "not asked again");

      // A failed save says so and keeps the offer; the retry adds to what the account holds now, not to what this chat first read.
      await say(page, "I'm really into astronomy", 3);
      store.refuseSave = true;
      await offer.getByRole("button", { name: "Remember" }).click();
      await offer.getByText("That couldn't be saved.").waitFor();
      store.refuseSave = false;
      store.profile = { ...store.profile, interests: ["go", "baking"] };
      await offer.getByRole("button", { name: "Remember" }).click();
      await page.getByText("Saved. You can change it in Buddy settings.").waitFor();
      assert.deepEqual(store.patches.at(-1), { buddyProfile: { interests: ["go", "baking", "astronomy"] } });
      await page.waitForFunction(() => document.activeElement?.classList.contains("buddy-chat__input"), null, { timeout: 2000 });

      await say(page, "I love chess but I've been so depressed", 4);
      await page.waitForTimeout(200);
      assert.equal(await offer.count(), 0, "a private message is left alone");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });
}
