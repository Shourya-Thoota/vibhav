// What the app shows and sends, checked in a real browser against the built app and the design fixture (2026-11-26). These replace
// assertions that matched App.jsx's source text, which broke whenever the code was reformatted without any change in behaviour:
// the Usage cards, the one thinking control, the Study route, the model control while a reply runs, the Settings name fallback, the
// desktop updater, and the Skills buttons. Needs `npm run build` in frontend/ first.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { serve, systemBrowser, CONVERSATION_ID } from "../scripts/design-capture.mjs";
import { startFixture, sampleSkills } from "./support/extensions-fixture.js";

const executablePath = systemBrowser();
const built = fs.existsSync(path.resolve("frontend/dist/index.html"));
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

async function open(route, { width = 1280, height = 860, init = null, prepare = null } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" });
  await context.addInitScript(() => { try { localStorage.setItem("vibhavgpt-theme", "light"); localStorage.setItem("vibhavgpt-theme-chosen", "1"); } catch {} });
  if (init) await context.addInitScript(init.script, init.arg);
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(String(error.message || error)));
  if (prepare) await prepare(page);
  await page.goto(`${(route.base ?? base)}${route.path ?? route}`, { waitUntil: "networkidle" });
  return { context, page, problems };
}
const json = (route, body) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

test("Usage: the plan's AI usage is a percent of the allowance, with no raw token counts", { skip }, async () => {
  // The per-window token cards were removed from the product; what Usage shows now is one percent of the month's allowance.
  const { context, page, problems } = await open("/app/settings/usage");
  try {
    const panel = page.locator("#usage-dashboard");
    await panel.waitFor({ timeout: 20000 });
    const text = (await panel.innerText()).replace(/\s+/g, " ");
    assert.match(text, /AI usage \d+% of this month's allowance used/, "a percent of the allowance");
    // The fixture's counters are 120,000 / 340,000 / 80,000 tokens: none is shown as a raw number.
    assert.doesNotMatch(text, /120,000|340,000|80,000|\btokens?\b|Tokens by model|Includes pending usage|reserved/i, "no raw or pending counts");
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

test("the composer shows exactly one thinking control for a model with levels", { skip }, async () => {
  // A new chat (a saved conversation keeps its own model), on a plan whose preferred model has thinking levels.
  const { context, page, problems } = await open("/app/chat", {
    prepare: async (p) => {
      await p.route((url) => url.pathname === "/api/usage", async (route) => { const real = await (await route.fetch()).json(); return json(route, { ...real, tier: "max" }); });
      await p.route((url) => url.pathname.startsWith("/api/profile") && !url.pathname.startsWith("/api/profile/picture"), (route) => json(route, { preferredModel: "zenith", lastUsedModel: "zenith", thinkingEffort: "medium", responseStyle: "balanced", customInstructions: "", memoryEnabled: true }));
    },
  });
  try {
    await page.locator(".composer__input").first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(500);
    assert.equal(await page.locator(".composer__effort:visible").count(), 1, "one thinking control");
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

test("the workspace tabs read Chat, Image, Build with each label centred; Study's switcher reads Chat, Study", { skip }, async () => {
  const { context, page, problems } = await open("/app/chat");
  try {
    const notch = page.locator(".mode-tabs--notch").first();
    await notch.waitFor({ timeout: 20000 });
    const tabs = await notch.evaluate((el) => [...el.querySelectorAll(".mode-tabs__tab")].map((tab) => {
      const box = tab.getBoundingClientRect();
      const range = document.createRange(); range.selectNodeContents(tab); const text = range.getBoundingClientRect();
      return { label: tab.textContent.trim(), offset: Math.abs((text.left + text.width / 2) - (box.left + box.width / 2)) };
    }));
    assert.deepEqual(tabs.map((tab) => tab.label), ["Chat", "Image", "Build"]);
    for (const tab of tabs) assert.ok(tab.offset <= 1, `${tab.label} is centred in its tab (${tab.offset.toFixed(1)}px off)`);
    await page.goto(`${base}/app/study`, { waitUntil: "networkidle" });
    const study = page.locator(".mode-tabs--study").first();
    await study.waitFor({ timeout: 20000 });
    assert.deepEqual((await study.locator(".mode-tabs__tab").allInnerTexts()).map((text) => text.trim()), ["Chat", "Study"]);
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

test("Study sends its own model, and shows no model picker", { skip }, async () => {
  const sent = [];
  const { context, page, problems } = await open("/app/study", {
    prepare: (p) => p.route("**/api/chat/stream", (route) => { sent.push(route.request().postDataJSON()); return route.fulfill({ status: 200, headers: { "Content-Type": "text/event-stream" }, body: `event: complete\ndata: ${JSON.stringify({ reply: "Hello.", conversationId: "c-study", model: "VibhavGPT" })}\n\n` }); }),
  });
  try {
    const input = page.locator(".composer__input").first();
    await input.waitFor({ timeout: 20000 });
    assert.equal(await page.locator(".model-trigger").count(), 0, "Study hides the model picker");
    await input.fill("Explain resonance");
    await page.locator(".composer__send").first().click();
    await page.waitForFunction((count) => count > 0, sent.length, { timeout: 1 }).catch(() => {});
    await page.waitForTimeout(800);
    assert.equal(sent.length, 1, "one request");
    assert.equal(sent[0].model, "study", "the server-selected Study route");
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

test("while a reply is running the model cannot be changed, and no model change is sent", { skip }, async () => {
  const patches = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { context, page, problems } = await open(`/app/chat?conversation=${CONVERSATION_ID}`, {
    prepare: async (p) => {
      p.on("request", (request) => { if (request.method() === "PATCH" && /\/api\/chat\/conversations\//.test(request.url())) patches.push(request.postData()); });
      await p.route("**/api/chat/stream", async (route) => { await held; return route.fulfill({ status: 200, headers: { "Content-Type": "text/event-stream" }, body: `event: complete\ndata: ${JSON.stringify({ reply: "Done.", conversationId: CONVERSATION_ID })}\n\n` }); });
    },
  });
  try {
    await page.locator(".composer__input").first().waitFor({ timeout: 20000 });
    await page.locator(".composer__input").first().fill("A long question");
    await page.locator(".composer__send").first().click();
    await page.locator(".composer__send--stop").waitFor({ timeout: 10000 });
    const trigger = page.locator(".model-trigger").first();
    assert.equal(await trigger.isDisabled(), true, "the model control is disabled while the reply runs");
    await trigger.click({ force: true }).catch(() => {});
    await page.waitForTimeout(300);
    assert.equal(patches.filter((body) => /"model"/.test(body ?? "")).length, 0, "no model change was sent");
    release();
    await page.waitForFunction(() => !document.querySelector(".composer__send--stop"), null, { timeout: 10000 });
    assert.equal(await trigger.isDisabled(), false, "usable again once the reply ends");
    assert.deepEqual(problems, []);
  } finally { release?.(); await context.close(); }
});

test("Settings shows the email-based fallback for a name that is withheld", { skip }, async () => {
  const { context, page, problems } = await open("/app/settings/profile", {
    prepare: (p) => p.route((url) => url.pathname === "/api/me", (route) => json(route, { user: { id: "usr_design_sample", name: "", email: "member.one@example.invalid", nameWithheld: true, preferredNameWithheld: true, surveyCompleted: true } })),
  });
  try {
    const row = page.locator(".settings-row", { has: page.locator(".settings-row__label", { hasText: /^Name$/ }) });
    await row.waitFor({ timeout: 20000 });
    assert.match(await row.innerText(), /member\.one/);
    assert.doesNotMatch(await page.locator("main").innerText(), /Zorblax/);
    // The setup answers' Call me row, in Personalization, falls back the same way.
    await page.goto(`${base}/app/settings/personalization`, { waitUntil: "networkidle" });
    const callMe = page.locator(".settings-row", { has: page.locator(".settings-row__label", { hasText: /^Call me$/ }) });
    await callMe.waitFor({ timeout: 20000 });
    assert.match(await callMe.innerText(), /member\.one|Not answered/);
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

test("the desktop updater shows only in the desktop app, and offers Install & Restart once an update is downloaded", { skip }, async () => {
  const web = await open("/app/settings/profile");
  try {
    await web.page.locator(".settings-row__label", { hasText: /^Name$/ }).waitFor({ timeout: 20000 });
    assert.equal(await web.page.getByText("Desktop app", { exact: true }).count(), 0, "not on the web");
  } finally { await web.context.close(); }
  for (const [status, button] of [["idle", "Check for updates"], ["downloaded", "Install & Restart"]]) {
    // The desktop app's preload, stubbed: the four updater methods the page looks for (desktop-updates.js), nothing else.
    const desktop = await open("/app/settings/profile", {
      init: { script: (s) => {
        window.desktopAPI = {
          checkForUpdates: async () => {}, restartAndInstall: () => {}, getAppVersion: async () => "1.2.3",
          onUpdaterStatus: (listener) => { if (s !== "idle") setTimeout(() => listener({ status: s, version: "1.2.4" }), 50); },
        };
      }, arg: status },
    });
    try {
      await desktop.page.getByText("Desktop app", { exact: true }).waitFor({ timeout: 20000 });
      // In Settings' own group (a downloaded update also shows the same action in the app's update banner).
      await desktop.page.locator("#desktop-updates").getByRole("button", { name: button }).waitFor({ timeout: 5000 });
      assert.match(await desktop.page.locator("#desktop-updates").innerText(), /Version 1\.2\.3/);
      assert.deepEqual(desktop.problems, []);
    } finally { await desktop.context.close(); }
  }
});

test("Skills offers Import and Create skill buttons with clear names", { skip }, async () => {
  const fixture = await startFixture({ skills: sampleSkills() });
  try {
    const { context, page, problems } = await open({ base: fixture.url, path: "/app/extensions" });
    try {
      await page.getByRole("tab", { name: "Skills" }).click({ timeout: 20000 });
      // Since the 2026-12 redesign both live in the one Add custom menu, named in words.
      const add = page.getByRole("button", { name: "Add custom" });
      await add.waitFor({ timeout: 20000 });
      await add.click();
      const create = page.getByRole("menuitem", { name: /^Create skill/ });
      await create.waitFor({ timeout: 20000 });
      assert.equal(await page.getByRole("menuitem", { name: /^Import skill file/ }).count(), 1);
      assert.equal((await create.locator(".ui-menu__name").innerText()).trim(), "Create skill");
      // The create form's fields, as labelled on screen.
      await create.click();
      const form = page.getByRole("dialog", { name: "New skill" });
      await form.waitFor({ timeout: 10000 });
      const labels = (await form.locator(".ext-field__label, .ext-editor__pane-head label").allInnerTexts()).map((text) => text.trim());
      for (const label of ["Name", "Description", "Instructions"]) assert.ok(labels.includes(label), `the form has a "${label}" field (${labels.join(", ")})`);
      assert.doesNotMatch(await form.innerText(), /New Declarative Skill|consequential external mutations/, "no jargon");
      await page.keyboard.press("Escape");
      await form.waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
      // Import: plain copy about approval, and Markdown or zip files only.
      await add.click();
      await page.getByRole("menuitem", { name: /^Import skill file/ }).click();
      const importer = page.getByRole("dialog").filter({ has: page.locator('input[type="file"]') });
      await importer.waitFor({ timeout: 10000 });
      assert.match(await importer.innerText(), /Skills are reusable instructions\. Connected actions still require your approval\./);
      assert.equal(await importer.locator('input[type="file"]').getAttribute("accept"), ".md,.zip,.markdown");
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  } finally { fixture.close(); }
});
