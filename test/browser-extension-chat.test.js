// The extension's chat end to end: the unpacked build in Chrome for Testing (or Playwright's Chromium) against the real API app, so
// its requests meet the same chat, history, upload, plan and privacy rules as the website's. Only the database (in memory), sign-in (a
// test cookie) and the model providers (scripted) are stand-ins. See browser-auto-browse.test.js for the runs themselves.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import express from "express";
import { prepare } from "../browser-extension/prepare.mjs";

const root = await mkdtemp(join(tmpdir(), "extension-chat-"));
process.env.UPLOAD_STORAGE_PATH = join(root, "uploads");
// The app is served by this test's own listener. Left to start itself, it would hold the process open after the last test.
process.env.START_SERVER = "false";
process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

const client = new PGlite();
await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, name text, email text NOT NULL, image text);`);
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
const db = drizzle(client);
mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db, pool: { query: (sql, params) => client.query(sql, params), connect: async () => { throw new Error("no connections in this test"); } } } });

const signedInAs = (req) => (/(?:^|;\s*)test_session=ada(?:;|$)/.test(req.headers.cookie ?? "") ? { user: { id: "ada", name: "Ada" } } : null);
const optional = (req, _res, next) => {
  const session = signedInAs(req);
  if (session) Object.assign(req, { authSession: session, user: session.user });
  next();
};
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: {
    loadOptionalSession: optional,
    requireSession: (req, res, next) => optional(req, res, () => (req.authSession ? next() : res.status(401).json({ error: "Sign in is required." }))),
    requestPresentsSessionCredential: () => true,
  },
});

const { config } = await import("../src/config.js");
Object.assign(config, {
  moderationApiKey: "", moderationDataPolicyApproved: false, clientOrigins: ["https://vibhavgpt.com"],
  lumenChatRoute: "staged", lumenPrimaryApproved: true, vesperDataPolicyVerified: true, vesperTransport: "direct",
});
Object.assign(config.providerKeys, { primaryFree: "fixture-primary-key", direct: "fixture-direct-key" });
Object.assign(config.providerBaseUrls, { primaryFree: "https://mock-primary.vibhavgpt.test/v1", direct: "https://mock-direct.vibhavgpt.test/v1" });
config.chatModels.lumen = config.lumenApprovals.primaryModel = "fixture-lumen";
config.chatModels.vesperDirect = "gpt-6.1-terra";

// The model providers. Anything else off this machine is refused.
const asked = [];
let answer = () => "A reply.";
let planner = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
  if (!url.startsWith("https://mock-")) return new Response("{}", { status: 404 });
  const body = JSON.parse(init.body);
  const sent = JSON.stringify(body.messages ?? body.input);
  const tier = url.includes("mock-direct") ? "vulcan" : "lumen";
  if (sent.includes("CURRENT PAGE:")) {
    const content = (body.messages ?? body.input).at(-1).content;
    const text = typeof content === "string" ? content : content.map((part) => part.text ?? "").join("");
    const page = JSON.parse(/CURRENT PAGE:\n<PAGE-DATA ([0-9a-f]+)>\n(.*)\n<\/PAGE-DATA \1>/.exec(text)[2]);
    const find = (name) => page.elements.find((element) => element.name === name)?.index;
    asked.push({ tier, planner: true });
    const reply = sent.includes("preparing a plan")
      ? { steps: ["Find the gift note button", "Add the note to the order"], sensitive: ["Placing the order"], search: null }
      : planner.shift()(find, page);
    return Response.json({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } });
  }
  if (!body.stream) return Response.json({ choices: [{ message: { content: "{}" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  asked.push({ tier, body: sent });
  const reply = await answer();
  const frames = [{ choices: [{ delta: { content: reply } }] }, { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: 9 } }];
  return new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
};

const { app } = await import("../src/server.js");
const { PRIVACY_VERSION, TERMS_VERSION } = await import("../frontend/src/legal-versions.js");
await client.query(`INSERT INTO "user" (id, name, email) VALUES ('ada', 'Ada', 'ada@example.test')`);
await client.query(`INSERT INTO account_agreements (user_id, terms_version, privacy_version, accepted_at, age_check, age_checked_at) VALUES ('ada', $1, $2, now(), '16_plus', now())`, [TERMS_VERSION, PRIVACY_VERSION]);

const SHOP = `<!doctype html><title>Tea shop</title><h1>Order tea</h1><p id="offer">Two boxes of green tea, £6.</p>
<input id="card" autocomplete="cc-number" value="4111111111111111"><button type="button" onclick="document.querySelector('#note').textContent = 'Gift note added'">Add gift note</button><p id="note"></p>`;

test("chat, history, page quotes, screenshots, settings and a run in one thread", { timeout: 150_000 }, async (t) => {
  t.after(() => rm(root, { recursive: true, force: true }));

  // The app itself, behind a recorder. /api/me needs the real sign-in library, so it is answered here.
  const requests = [];
  const outer = express();
  outer.get("/test-login", (_req, res) => res.set("Set-Cookie", "test_session=ada; Path=/; HttpOnly; SameSite=Lax").type("text").send("signed in"));
  outer.get("/api/me", (req, res) => (signedInAs(req) ? res.json({ user: { name: "Ada", email: "ada@example.test" } }) : res.status(401).json({ error: "Sign in is required." })));
  // The website's sign-in page.
  outer.get("/login", (_req, res) => res.type("html").send("<!doctype html><title>Sign in</title><h1>Sign in to VibhavGPT</h1>"));
  outer.use("/api/chat/stream", express.json({ limit: "1mb" }), (req, _res, next) => {
    if (req.method === "POST") requests.push(req.body);
    next();
  });
  outer.use(app);
  const server = await new Promise((resolve) => { const s = outer.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const apiOrigin = `http://127.0.0.1:${server.address().port}`;

  const extension = join(root, "chrome");
  await prepare("chrome", extension, { apiOrigin, siteOrigin: apiOrigin });
  const manifestFile = join(extension, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
  // Stands in for the permission prompt and the toolbar click, which automation cannot do. Capturing a tab needs <all_urls> or the click.
  manifest.host_permissions = ["<all_urls>"];
  await writeFile(manifestFile, JSON.stringify(manifest));

  const executablePath = process.env.EXTENSION_BROWSER_PATH || undefined;
  const context = await chromium.launchPersistentContext(join(root, "profile"), {
    ...(executablePath ? { executablePath } : { channel: "chromium" }), headless: true, viewport: { width: 380, height: 760 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  t.after(() => context.close());
  context.setDefaultTimeout(15_000);
  await context.route("https://shop.invalid/**", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: SHOP }));
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
  process.env.BROWSER_EXTENSION_IDS = new URL(worker.url()).host;

  const signIn = async () => {
    const login = await context.newPage();
    await login.goto(`${apiOrigin}/test-login`);
    await login.close();
  };
  await signIn();
  const panel = await context.newPage();
  const errors = [];
  panel.on("pageerror", (error) => errors.push(error.message));
  await panel.goto(new URL("app.html", worker.url()).href);
  const shop = await context.newPage();
  await shop.goto("https://shop.invalid/");
  await shop.bringToFront();

  const press = (selector) => panel.locator(selector).first().evaluate((node) => node.click());
  const textOf = (selector) => panel.locator(selector).last().evaluate((node) => node.textContent);
  const until = (check, arg) => panel.waitForFunction(check, arg, { polling: 100 });
  const idle = (expected) => until((value) => !document.querySelector("#auto").disabled
    && [...document.querySelectorAll(".message.assistant")].at(-1)?.textContent.includes(value), expected)
    .catch(async () => assert.fail(`expected a reply with “${expected}”; thread: ${await textOf("#thread")}; notice: ${await textOf("#notice")}`));
  const say = async (text) => {
    await panel.locator("#prompt").evaluate((field, value) => { field.value = value; }, text);
    await press("#send");
  };
  const shot = async (name) => {
    if (!process.env.EXTENSION_SCREENSHOTS) return;
    await panel.bringToFront();
    // A transition cut short (its element removed) rejects `finished`; that is as good as over.
    await panel.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation.effect.getTiming().iterations !== Infinity).map((animation) => animation.finished.catch(() => {}))));
    await panel.screenshot({ path: join(process.env.EXTENSION_SCREENSHOTS, `${name}.png`) });
    await shop.bringToFront();
  };

  await t.test("a new panel opens in Daybreak with an empty conversation, and a message is answered as a stream", async () => {
    assert.equal(await panel.evaluate(() => document.documentElement.dataset.theme), "light");
    assert.equal(await panel.locator("#empty").evaluate((node) => node.hidden), false);
    assert.equal(await panel.evaluate(() => getComputedStyle(document.body).fontSize), "14px");
    await shot("1-empty");
    // The browser already heads the panel with the name and icon; the panel adds a toolbar, not a second header.
    assert.equal(await panel.locator("header.top img, header.top .brand").count(), 0);
    assert.doesNotMatch(await textOf("header.top"), /VibhavGPT/);
    assert.deepEqual(await panel.locator("header.top button").evaluateAll((buttons) => buttons.map((button) => button.id)), ["open-history", "new-chat", "open-settings"]);
    assert.equal(await textOf("#thread-title"), "New chat");
    assert.equal(await panel.evaluate(async () => (await document.fonts.load('14px "Inter Variable"')).map((face) => face.status).join()), "loaded", "the typeface ships with the build");
    answer = () => "Tea is **a drink** <img src=x onerror=alert(1)> [bad](javascript:alert(1)) see https://example.org/tea.";
    await say("What is tea?");
    await idle("Tea is a drink");
    assert.equal(await panel.locator(".message.assistant strong").innerText(), "a drink");
    // Reply text is only ever text: no markup from it, and only web links.
    assert.equal(await panel.locator("#thread img").count(), 0);
    assert.deepEqual(await panel.locator("#thread a").evaluateAll((links) => links.map((link) => link.getAttribute("href"))), ["https://example.org/tea"]);
    assert.deepEqual(requests.at(-1), { message: "What is tea?" });
    assert.equal(asked.at(-1).tier, "lumen");
    assert.equal(await panel.locator("#prompt").inputValue(), "");

    answer = () => "Green tea is one kind.";
    await say("Which kinds?");
    await idle("Green tea is one kind.");
    assert.equal(requests.at(-1).model, "lumen");
    assert.match(requests.at(-1).conversationId, /^[0-9a-f-]{36}$/);
    assert.equal(await textOf("#thread-title"), "What is tea?");
    assert.equal(await textOf("#model-label"), "Lumen");
    await shot("2-chat");
  });

  await t.test("History lists saved conversations, and one can be reopened and continued", async () => {
    const id = requests.at(-1).conversationId;
    await press("#new-chat");
    assert.equal(await panel.locator(".message").count(), 0);
    await press("#open-history");
    await panel.locator("#history-list button").first().waitFor();
    assert.equal(await textOf("#history-list .title"), "What is tea?");
    assert.ok(await panel.locator("#prompt").evaluate((node) => Boolean(node.closest("[inert]"))), "the thread behind the drawer can't be used");
    await shot("3-history");
    await press("#history-list button");
    await idle("Green tea is one kind.");
    assert.equal(await panel.locator("#history").evaluate((node) => node.hidden), true);
    assert.equal(await panel.locator(".message.user").count(), 2);
    answer = () => "Black tea too.";
    await say("Any others?");
    await idle("Black tea too.");
    assert.equal(requests.at(-1).conversationId, id);
  });

  await t.test("selected text is shown first, then sent as a quote, never as the person's words", async () => {
    await press("#new-chat");
    await shop.locator("#offer").evaluate((node) => window.getSelection().selectAllChildren(node));
    const before = requests.length;
    await press("#add-quote");
    await panel.locator("#chips li").waitFor();
    assert.match(await textOf("#chips"), /Quote from shop\.invalid.*£6/);
    assert.equal(requests.length, before, "nothing is sent until Send");
    await press("#send");
    assert.match(await textOf("#notice"), /Add a question/);
    // Auto-Browse follows typed instructions only, so it will not take the attachment.
    await press("#auto");
    await say("Is that a good price?");
    assert.match(await textOf("#notice"), /follows only what you type/);
    assert.equal(requests.length, before);
    await press("#auto");
    answer = () => "It is fair.";
    await say("Is that a good price?");
    await idle("It is fair.");
    assert.deepEqual(requests.at(-1), { message: "Is that a good price?", quote: "Two boxes of green tea, £6." });
    assert.equal(await textOf(".message.user blockquote"), "Two boxes of green tea, £6.");
    assert.equal(await panel.locator("#chips li").count(), 0);
  });

  await t.test("on a free plan, pictures are marked as part of Pro and Max", async () => {
    await press("#add");
    for (const item of ["#add-shot", "#add-file"]) assert.equal(await panel.locator(item).isDisabled(), true);
    assert.match(await panel.locator("#add-shot").getAttribute("title"), /Pro and Max/);
    assert.equal(await panel.locator("#add-quote").isDisabled(), false);
    await press("#add");
  });

  await t.test("settings show the account and plan, and remember the theme and Auto-Browse defaults", async () => {
    await client.query(`INSERT INTO subscriptions (user_id, tier, status) VALUES ('ada', 'pro', 'active')`);
    await panel.reload();
    await shop.bringToFront();
    await press("#open-settings");
    await until(() => document.querySelector("#plan-badge").textContent === "Pro");
    assert.equal(await textOf("#account-name"), "Ada");
    await shot("4-settings");
    await press("#theme-dark");
    await press("#auto-default");
    await shot("5-settings-dark");
    await panel.keyboard.press("Escape");
    assert.equal(await panel.locator("#settings").evaluate((node) => node.hidden), true);
    await panel.reload();
    await shop.bringToFront();
    assert.equal(await panel.evaluate(() => document.documentElement.dataset.theme), "dark");
    assert.equal(await panel.locator("#auto").getAttribute("aria-pressed"), "true");
    await press("#open-settings");
    await press("#theme-light");
    await press("#auto-default");
    await press("#settings .close");
    await press("#auto");
  });

  await t.test("a screenshot is previewed, uploaded only on Send, and answered by VibhavGPT Vulcan", async () => {
    await press("#new-chat");
    await press("#add-shot");
    await panel.locator("#chips img").waitFor();
    assert.match(await textOf("#chips"), /Screenshot of shop\.invalid/);
    const before = await client.query("SELECT count(*)::int AS n FROM attachments");
    assert.equal(before.rows[0].n, 0);
    await shot("6-screenshot");
    answer = () => "I see a tea shop.";
    await say("What is on this page?");
    await idle("I see a tea shop.");
    assert.equal(requests.at(-1).model, "vesper");
    assert.equal(requests.at(-1).attachmentIds.length, 1);
    assert.equal(asked.at(-1).tier, "vulcan");
    assert.match(asked.at(-1).body, /data:image\/png;base64/);
    // Vulcan from then on, including after it is reopened from History.
    const id = (await client.query("SELECT conversation_id FROM attachments")).rows[0].conversation_id;
    answer = () => "Still here.";
    await say("And now?");
    await idle("Still here.");
    assert.deepEqual([requests.at(-1).model, requests.at(-1).conversationId], ["vesper", id]);
    await press("#new-chat");
    await press("#open-history");
    await panel.locator("#history-list button").first().waitFor();
    await press("#history-list button");
    await idle("Still here.");
    await say("One more.");
    await idle("Still here.");
    assert.equal(requests.at(-1).model, "vesper");
    assert.equal(asked.at(-1).tier, "vulcan");
  });

  await t.test("a run lands in the thread as one line and a summary, and the next message can build on it", async () => {
    await press("#new-chat");
    await press("#auto");
    planner = [
      (find) => ({ action: "click", targetIndex: find("Add gift note"), reason: "You asked for a gift note." }),
      () => ({ action: "done", done: true, summary: "I added the gift note.", reason: "" }),
    ];
    await press("#mode-ask");
    await say("Add a gift note.");
    await panel.locator("#plan-approve").waitFor();
    // The plan pops up over the conversation; the composer and the mode switch stay in reach.
    assert.equal(await textOf("#mode"), "Ask all");
    // Layout positions, which the card's slide-in does not move.
    assert.ok(await panel.evaluate(() => {
      const [layer, sheet, composer] = ["#plan-layer", "#agent-plan", "#composer"].map((selector) => document.querySelector(selector));
      return sheet.offsetTop >= 0 && sheet.offsetTop + sheet.offsetHeight <= layer.clientHeight && layer.getBoundingClientRect().bottom <= composer.getBoundingClientRect().top;
    }), "the whole plan card is above the composer");
    assert.equal(await panel.locator("#plan-approve").isVisible(), true);
    await shot("7-plan");
    await press("#mode");
    await shot("7b-mode-menu");
    await press("#mode");
    await press("#plan-approve");
    await panel.locator("#agent-approve").waitFor();
    // The card sits in the thread under the live line, and the composer stays usable for an instruction.
    assert.equal(await textOf("#agent-confirm-what"), "Click “Add gift note” on shop.invalid");
    assert.ok(await panel.locator("#thread .run-live").count());
    assert.ok(await panel.locator("#thread #agent-confirm").count());
    assert.equal(await panel.locator("#prompt").isEditable(), true);
    assert.equal(await shop.locator("#note").innerText(), "", "nothing is done before the answer");
    await shot("8-approval");
    await press("#agent-approve");
    await idle("I added the gift note.");
    assert.equal(await shop.locator("#note").innerText(), "Gift note added");
    assert.equal(await textOf(".run .step-log summary"), "Browsed shop.invalid · 1 step");
    assert.equal(asked.filter((call) => call.planner).length, 3);
    assert.equal(asked.filter((call) => call.planner).every((call) => call.tier === "vulcan"), true);
    await press(".run .plan-record summary");
    await press(".run .step-log summary");
    await shot("9-run");
    await press("#mode-full");
    await shot("10-full-warning");
    await press("#full-confirm");
    await shot("11-full-access");
    await press("#open-settings");
    await shot("12-settings-modes");
    await press("#mode-smart");
    await press("#settings .close");
    await press("#auto");
    assert.match(await textOf("#chips"), /Includes the Auto-Browse result from shop\.invalid/);
    answer = () => "It was added once.";
    await say("How many did you add?");
    await idle("It was added once.");
    assert.deepEqual(requests.at(-1), { message: "How many did you add?", quote: "Auto-Browse on shop.invalid reported: I added the gift note.", model: "vesper" });
  });

  await t.test("the model picker offers the plan's models, and a picked one is sent", async () => {
    await press("#new-chat");
    await press("#model");
    const rows = () => panel.locator("#model-menu button").evaluateAll((items) => items.map((item) => [item.dataset.model, item.disabled, item.getAttribute("aria-checked")]));
    assert.deepEqual(await rows(), [["lumen", false, "true"], ["vesper", false, "false"], ["zenith", true, "false"]]);
    assert.match(await textOf('#model-menu [data-model="zenith"]'), /Zenith\s*Max/);
    await shot("13-models");
    await press('#model-menu [data-model="vesper"]');
    assert.equal(await textOf("#model-label"), "Vulcan");
    assert.equal(await panel.locator("#model-menu").evaluate((node) => node.hidden), true);
    answer = () => "Vulcan here.";
    await say("Which are you?");
    await idle("Vulcan here.");
    assert.equal(requests.at(-1).model, "vesper");
    await panel.evaluate(() => localStorage.removeItem("vibhavgpt.model"));
  });

  await t.test("Connect opens the sign-in page, and turns Connected once the person has signed in", async () => {
    await press("#new-chat");
    await context.clearCookies();
    await panel.reload();
    await shop.bringToFront();
    await press("#open-settings");
    await until(() => document.querySelector("#account-card").dataset.state === "off");
    assert.equal(await textOf("#account-state"), "Not connected");
    assert.equal(await panel.locator("#connect").evaluate((node) => node.hidden), false);
    const opened = context.waitForEvent("page");
    await press("#connect");
    const login = await opened;
    await login.waitForURL(`${apiOrigin}/login`);
    await until(() => document.querySelector("#account-state").textContent === "Waiting for you to sign in…");
    await shot("14-waiting");
    await login.bringToFront();
    // Signing in sends the tab on, which is when the panel looks again.
    await login.goto(`${apiOrigin}/test-login`);
    await until(() => document.querySelector("#account-state").textContent === "Connected");
    assert.equal(await textOf("#account-name"), "Ada");
    assert.equal(await textOf("#account-email"), "ada@example.test");
    assert.equal(await textOf("#plan-badge"), "Pro");
    assert.equal(await panel.locator("#connect").evaluate((node) => node.hidden), true);
    assert.equal(await textOf("#notice"), "Connected to VibhavGPT.");
    await shot("15-connected");
    await login.close();
    await press("#settings .close");
    await shop.bringToFront();
  });

  await t.test("a reply can be stopped", async () => {
    await press("#new-chat");
    let release;
    answer = () => new Promise((resolve) => { release = () => resolve("Too late."); });
    await say("Take your time.");
    await until(() => document.querySelector("#send").dataset.mode === "stop");
    while (!release) await new Promise((resolve) => setTimeout(resolve, 50));
    await press("#send");
    await until(() => document.querySelector("#send").dataset.mode === "send");
    assert.match(await textOf(".message.assistant"), /Stopped\./);
    release();
  });

  await t.test("signed out, the panel says so and gives the message back", async () => {
    await press("#new-chat");
    await context.clearCookies();
    await say("Hello?");
    await idle("Please sign in at vibhavgpt.com");
    assert.equal(await panel.locator("#prompt").inputValue(), "Hello?");
    await press("#open-history");
    await until(() => document.querySelector("#history-status").textContent.includes("Please sign in"));
    await press("#history .close");
    await signIn();
    await shop.bringToFront();
  });

  // Branded tier names only, anywhere a person can read.
  assert.doesNotMatch(await panel.evaluate(() => document.body.textContent), /\b(openai|anthropic|claude|gemini|gpt)\b/i);
  assert.deepEqual(errors, []);
});
