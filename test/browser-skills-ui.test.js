import { CONVERSATION_ID } from "../scripts/design-capture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium, firefox, webkit } from "@playwright/test";

import { startFixture } from "./support/extensions-fixture.js";

// Stage 6, in a real browser: skill details say where a skill came from, when it is used and what it carries; a GitHub link is read by
// the server and one skill installed from it; a GitHub skill can be checked and updated; "@" lists skills under the connectors and
// picking one adds it to the message; and a reply says which skills it used only when the server reports that it used them.
// Set SKILLS_SHOTS=<dir> to also save screenshots (desktop and phone, light and dark).

function findChrome() {
  const explicit = process.env.BROWSER_PATH || process.env.CHROME_BIN || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (explicit && fs.existsSync(explicit)) return explicit;
  try { const pw = chromium.executablePath(); if (pw && fs.existsSync(pw)) return pw; } catch { /* none */ }
  return undefined;
}
const skipReason = fs.existsSync(path.resolve("frontend/dist/index.html")) ? false : "frontend/dist is not built";
const SHOTS = process.env.SKILLS_SHOTS || "";
let browser;
test.before(async () => {
  if (skipReason && process.env.CI) throw Error(skipReason);
  if (skipReason) return;
  const engine = {firefox,webkit}[process.env.SKILLS_ENGINE] || chromium;
  browser = await engine.launch(engine === chromium
    ? {headless:true,executablePath:findChrome(),args:["--no-sandbox"]}
    : {headless:true,timeout:process.env.CI ? 180000 : 20000,executablePath:process.env.SKILLS_BROWSER_PATH || undefined});
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
});
test.after(async () => { await browser?.close(); });

const SHA_OLD = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const SHA_NEW = "ffeeddccbbaa99887766554433221100aabbccdd";

function sampleSkills() {
  return [
    {
      id: "skill_brief", name: "Weekly brief", description: "Turns notes into a short Monday update.", instructions: "Write a weekly update.", enabled: true,
      triggers: ["weekly update", "status report"], version: null, imageStyle: null, requiredConnectors: [], source: "manual", resources: [], lastUsedAt: "2026-12-08T10:00:00.000Z",
    },
    {
      id: "skill_brand", name: "Brand deck", description: "Slides and pictures in the house style.", instructions: "Use the brand palette.", enabled: true,
      triggers: ["brand", "pitch deck"], version: "1.2.0", imageStyle: "Flat shapes, navy and coral.", requiredConnectors: ["googledrive"],
      source: "github", sourceUrl: "https://github.com/acme/skills/tree/main/brand-deck", sourcePath: "brand-deck/SKILL.md", sourceRef: "main", sourceSha: SHA_OLD,
      resources: [{ path: "brand-colors.md", name: "brand-colors.md", size: 2048 }, { path: "examples/cover.md", name: "cover.md", size: 900 }], lastUsedAt: null,
    },
    {
      id: "skill_notes", name: "Meeting notes", description: "Action items first.", instructions: "List action items.", enabled: false,
      triggers: [], version: null, imageStyle: null, requiredConnectors: [], source: "upload", resources: [], lastUsedAt: null,
    },
  ];
}

async function newPage({ sky = "light", width = 1280, height = 900 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce", colorScheme: sky, hasTouch: width < 500, isMobile: width < 500 && process.env.SKILLS_ENGINE !== "firefox" });
  await context.addInitScript(([value]) => { try { localStorage.setItem("vibhavgpt-theme", value); localStorage.setItem("vibhavgpt-theme-chosen", "1"); localStorage.setItem("vibhavgpt-chat-topography", "off"); } catch { /* none */ } }, [sky]);
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(String(e.message || e)));
  return { context, page, problems };
}

async function openSkills(fixture, options) {
  const opened = await newPage(options);
  await opened.page.goto(`${fixture.url}/app/extensions`, { waitUntil: "domcontentloaded" });
  await opened.page.locator(".extensions-page").waitFor({ timeout: 20000 });
  await opened.page.getByRole("tab", { name: "Skills" }).click();
  await opened.page.getByRole("button", { name: /^Installed/ }).click();
  await opened.page.locator("#ext-panel .ext-item--skill").first().waitFor({ timeout: 20000 });
  return opened;
}
// Since the 2026-12 redesign an installed skill is a dense row: its name opens the editor, the rest of its actions sit in its menu.
const skillRow = (page, name) => page.locator("#ext-panel .ext-item--skill", { has: page.getByRole("button", { name: `${name} details`, exact: true }) });
const skillMenu = async (page, name) => {
  await page.getByRole("button", { name: `More actions for ${name}` }).click();
  const menu = page.getByRole("menu", { name: `Actions for ${name}` });
  await menu.waitFor();
  return menu;
};

const shot = async (page, name, locator) => {
  if (!SHOTS) return;
  await page.evaluate(() => Promise.all([...document.querySelectorAll(".reveal-words")].flatMap(el =>
    el.getAnimations({subtree:true}).filter(animation => Number.isFinite(animation.effect?.getTiming().iterations))
      .map(animation => animation.finished.catch(()=>{})))));
  await (locator ?? page).screenshot({path:path.join(SHOTS, name+".png"),animations:"disabled"});
};

const withFixture = (options, body) => async () => {
  if (skipReason) return;
  const fixture = await startFixture(options);
  try { await body(fixture); } finally { fixture.close(); }
};

test("a skill card shows its source, version, triggers, reference files, picture style and connectors, without granting any connector", { skip: skipReason }, withFixture({ skills: sampleSkills() }, async (fixture) => {
  const { context, page, problems } = await openSkills(fixture);
  const brand = skillRow(page, "Brand deck");
  await brand.getByRole("button", { name: "Brand deck details" }).click();
  const brandMeta = await brand.locator(".ext-item__meta").innerText();
  assert.match(brandMeta, /acme\/skills/);
  assert.equal(await brand.locator(".ext-item__meta a").getAttribute("href"), "https://github.com/acme/skills/tree/main/brand-deck");
  assert.equal(await brand.locator(".ext-item__version").innerText(), "v1.2.0");
  assert.match(await brand.locator(".ext-item__triggers").innerText(), /brand, pitch deck/);
  assert.match(brandMeta, /2 reference files/);
  assert.match(brandMeta, /Picture style/);
  assert.match(brandMeta, /Source commit[\s\S]*a1b2c3d/);
  assert.match(await brand.locator(".ext-item__note").innerText(), /Works with Google Drive if you connect it/, "a skill's connector is named as a condition, never as granted");
  // Its files and where it came from are in the editor.
  await page.getByRole("button", { name: "Edit Brand deck", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit skill" });
  await editor.waitFor();
  assert.match(await editor.locator(".ext-editor__provenance").innerText(), /Commit a1b2c3d/);
  await editor.getByRole("tab", { name: /^Reference files/ }).click();
  assert.equal(await editor.getByRole("textbox", { name: "Reference path 1" }).inputValue(), "brand-colors.md");
  await editor.getByRole("button", { name: "Close editor" }).click();
  await editor.waitFor({ state: "detached" });

  const weekly = skillRow(page, "Weekly brief");
  await weekly.getByRole("button", { name: "Weekly brief details" }).click();
  assert.match(await weekly.locator(".ext-item__meta").innerText(), /Written by you/);
  assert.match(await weekly.locator(".ext-item__meta").innerText(), /Last used[\s\S]*Dec 8/);
  assert.equal(await weekly.locator(".ext-state").count(), 0, "an on skill without a version carries no mark");
  const weeklyMenu = await skillMenu(page, "Weekly brief");
  assert.equal(await weeklyMenu.getByRole("menuitem", { name: /Check for update/ }).count(), 0, "only GitHub skills can be updated");
  await page.keyboard.press("Escape");
  const notes = skillRow(page, "Meeting notes");
  await notes.getByRole("button", { name: "Meeting notes details" }).click();
  assert.match(await notes.locator(".ext-item__meta").innerText(), /Uploaded/);
  assert.ok(await notes.locator(".ext-state", { hasText: "Off" }).count());

  // Search also matches triggers.
  await page.getByRole("searchbox", { name: "Search skills" }).fill("pitch");
  assert.equal(await page.locator("#ext-panel .ext-item--skill").count(), 1);
  await page.getByRole("searchbox", { name: "Search skills" }).fill("");
  assert.deepEqual(problems, []);
  await context.close();
}));

test("a GitHub skill is checked for an update, then updated, by the server; nothing changes until Update is pressed", { skip: skipReason }, withFixture({ skills: sampleSkills() }, async (fixture) => {
  const { context, page, problems } = await openSkills(fixture);
  const calls = [];
  await page.route("**/api/skills/skill_brand/check-update", async (route) => { calls.push("check"); await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ updateAvailable: true, installedSha: SHA_OLD, latestSha: SHA_NEW, ref: "main" }) }); });
  await page.route("**/api/skills/skill_brand/update", async (route) => {
    calls.push("update");
    const skill = fixture.state.skills.find((entry) => entry.id === "skill_brand");
    Object.assign(skill, { sourceSha: SHA_NEW, version: "1.3.0" });
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ skill, changed: true, previousSha: SHA_OLD, previousVersion: "1.2.0" }) });
  });
  await (await skillMenu(page, "Brand deck")).getByRole("menuitem", { name: "Check for update" }).click();
  const brand = skillRow(page, "Brand deck");
  await brand.locator('.ext-item__note[data-tone="warn"]', { hasText: "A newer version is available." }).waitFor();
  assert.deepEqual(calls, ["check"], "checking changes nothing");
  await shot(page, "extensions-update-available", page.locator("#ext-panel"));
  await page.getByRole("button", { name: "Update Brand deck" }).click();
  await page.getByText("“Brand deck” updated.").waitFor();
  await brand.locator(".ext-item__version", { hasText: "v1.3.0" }).waitFor();
  assert.deepEqual(calls, ["check", "update"]);
  assert.deepEqual(problems, []);
  await context.close();
}));

test("Import from GitHub: the server lists a link's skills, one is chosen, and only its link, commit and path are sent to install", { skip: skipReason }, withFixture({ skills: sampleSkills() }, async (fixture) => {
  const { context, page, problems } = await openSkills(fixture);
  const bodies = [];
  await page.route("**/api/skills/github/preview", async (route) => {
    bodies.push(["preview", JSON.parse(route.request().postData() ?? "{}")]);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      owner: "acme", repo: "skills", ref: "main", sha: SHA_NEW, truncated: false,
      skills: [
        { path: "brand-deck/SKILL.md", name: "Brand deck", description: "Slides in the house style.", version: "1.3.0", resources: [{ path: "brand-deck/brand-colors.md", size: 2048 }], installed: { id: "skill_brand", sha: SHA_OLD, upToDate: false } },
        { path: "release-notes/SKILL.md", name: "Release notes", description: "Changelog entries from merged work.", version: "0.4.0", resources: [] },
        { path: "broken/SKILL.md", name: "broken", description: "", resources: [], error: "SKILL.md has no instructions." },
      ],
    }) });
  });
  await page.route("**/api/skills/github/install", async (route) => {
    bodies.push(["install", JSON.parse(route.request().postData() ?? "{}")]);
    const skill = { id: "skill_release", name: "Release notes", enabled: true, instructions: "x", triggers: ["release notes"], version: "0.4.0", source: "github", sourceUrl: "https://github.com/acme/skills/tree/main/release-notes", sourceSha: SHA_NEW, resources: [] };
    fixture.state.skills.push(skill);
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ skill, created: true }) });
  });
  await page.getByRole("button", { name: "Add custom" }).click();
  await page.getByRole("menuitem", { name: /Import from GitHub/ }).click();
  const dialog = page.getByRole("dialog", { name: "Import a skill" });
  await dialog.waitFor();
  assert.equal(await dialog.getByRole("button", { name: "GitHub", exact:true }).getAttribute("aria-pressed"), "true");
  await page.getByRole("textbox", { name: "GitHub link" }).fill("https://github.com/acme/skills");
  await page.getByRole("button", { name: "Find skills" }).click();
  const choices = dialog.locator(".ext-choice");
  await choices.first().waitFor();
  assert.equal(await choices.count(), 3);
  assert.match(await choices.nth(0).innerText(), /Installed · update available/);
  assert.equal(await choices.nth(2).locator("input").isDisabled(), true, "a skill that couldn't be read can't be chosen");
  assert.equal(await page.getByRole("button", { name: "Update skill" }).count(), 1, "the installed one is preselected, so the action says Update");
  await choices.nth(1).click();
  await shot(page, "import-github", dialog);
  await page.getByRole("button", { name: "Install skill" }).click();
  await page.getByText("“Release notes” installed from GitHub.").waitFor();
  assert.deepEqual(bodies, [
    ["preview", { url: "https://github.com/acme/skills" }],
    ["install", { url: "https://github.com/acme/skills", path: "release-notes/SKILL.md", sha: SHA_NEW }],
  ], "the page sends only the link, commit and the chosen path; the server fetches the skill");
  await skillRow(page, "Release notes").waitFor();
  assert.deepEqual(problems, []);
  await context.close();
}));

const completeEvent = (extra) => `event: complete\ndata: ${JSON.stringify({ conversationId: CONVERSATION_ID, reply: "Here is your update.", model: "VibhavGPT Lumen", modelKey: "lumen", sources: [], messageId: "m1", ...extra })}\n\n`;

async function openChat(fixture, options, complete) {
  const opened = await newPage(options);
  const sent = [];
  await opened.page.route("**/api/chat/stream", async (route) => {
    sent.push(JSON.parse(route.request().postData() ?? "{}"));
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: complete.replace('"messageId":"m1"', `"messageId":"m${sent.length}"`) });
  });
  await opened.page.goto(`${fixture.url}/app/chat`, { waitUntil: "domcontentloaded" });
  const input = opened.page.locator("textarea.composer__input").first();
  await input.waitFor({ timeout: 15000 });
  return { ...opened, input, sent };
}

test("\"@\" lists enabled skills under the connectors; picking one adds it to the message and sends its id, not a connector", { skip: skipReason }, withFixture({ skills: sampleSkills() }, async (fixture) => {
  const reply = completeEvent({ activitySummary: ["Loaded the Weekly brief skill"], skills: { used: [{ id: "skill_brief", name: "Weekly brief", invoked: "selected", references: [] }], skipped: [] } });
  const { context, page, input, sent, problems } = await openChat(fixture, {}, reply);
  await input.click();
  await input.pressSequentially("Write my ");
  await input.pressSequentially("@");
  const list = page.locator('[role="listbox"][aria-label="Connectors"]');
  await list.locator(".composer-mentions-popover__group", { hasText: "Skills" }).waitFor({ timeout: 8000 });
  const skillRows = list.locator(".composer-mentions-popover__row--skill");
  assert.deepEqual(await skillRows.locator(".composer-mentions-popover__name").allInnerTexts(), ["Brand deck", "Weekly brief"], "enabled skills only, by name");
  await shot(page, "composer-at-skills");
  await input.pressSequentially("wee");
  assert.equal(await list.locator('[role="option"]').count(), 1);
  await input.press("Enter");
  await list.waitFor({ state: "detached" });
  assert.equal(await input.inputValue(), "Write my ", "the @query is removed; no @mention is put in the sentence for a skill");
  await page.locator(".composer-mentions-chip--skill", { hasText: "Weekly brief" }).waitFor();
  await input.pressSequentially("@brand");
  await list.locator(".composer-mentions-popover__row--skill").click();
  assert.equal(await page.locator(".composer-mentions-chip--skill").count(), 2);
  await shot(page, "selected-skills");
  await page.getByRole("button", { name: "Remove skill Brand deck" }).click();
  await input.click();
  await input.pressSequentially("weekly update");
  await input.press("Enter");
  await page.locator(".skills-used").waitFor();
  assert.deepEqual(sent.at(-1).selectedSkillIds, ["skill_brief"]);
  assert.equal(sent.at(-1).selectedConnectorIds ?? undefined, undefined, "a skill adds no connector");
  assert.match(await page.locator(".skills-used").innerText(), /Skill loaded\s*\/\s*Weekly brief/);
  assert.deepEqual(problems, []);
  await context.close();
}));

test("a reply lists only the skills the server says it used, marks matched ones, and names picked skills that couldn't run", { skip: skipReason }, withFixture({ skills: sampleSkills() }, async (fixture) => {
  const reply = completeEvent({
    activitySummary: ["Loaded the Brand deck skill", "Searched the web"],
    skills: { used: [{ id: "skill_brand", name: "Brand deck", invoked: "automatic", references: ["brand-colors.md"] }], skipped: [{ id: "skill_notes", name: "Meeting notes", reason: "disabled" }] },
  });
  const { context, page, input, problems } = await openChat(fixture, {}, reply);
  await input.click();
  await input.pressSequentially("Make a pitch deck for the brand");
  await input.press("Enter");
  const line = page.locator(".skills-used");
  await line.waitFor();
  assert.match(await line.locator(".skills-used__chip").innerText(), /Brand deck\s*matched/);
  assert.match(await line.locator(".skills-used__line--skipped").innerText(), /Not used\s*Meeting notes \(turned off\)/);
  assert.doesNotMatch(await line.innerText(), /Weekly brief/, "a skill that wasn't used is never shown");
  assert.equal(await line.locator("details, summary, button, svg").count(), 0, "the line is plain text: nothing expands from it");
  assert.doesNotMatch(await line.innerText(), /Guidance loaded/);
  await shot(page, "reply-skills-used");
  assert.deepEqual(problems, []);
  await context.close();
}));

test("a reply that used no skill shows no skills line", { skip: skipReason }, withFixture({ skills: sampleSkills() }, async (fixture) => {
  const { context, page, input } = await openChat(fixture, {}, completeEvent({ activitySummary: ["Searched the web"] }));
  await input.click();
  await input.pressSequentially("Hello");
  await input.press("Enter");
  await page.getByText("Here is your update.").waitFor();
  assert.equal(await page.locator(".skills-used").count(), 0);
  await context.close();
}));

test("Skills tab, editor bounds and focus restoration on desktop and phone, light and dark", { skip: skipReason }, withFixture({ skills: sampleSkills() }, async (fixture) => {
  for (const sky of ["light", "dark"]) {
    for (const [label, width, height] of [["desktop", 1280, 900], ["phone", 390, 844]]) {
      const { context, page } = await openSkills(fixture, { sky, width, height });
      await shot(page, `extensions-skills-${label}-${sky}`);
      await page.getByRole("button", { name: "Add custom" }).click();
      await page.getByRole("menuitem", { name: /^Create skill/ }).click();
      const dialog = page.getByRole("dialog", { name: "New skill" });
      await dialog.waitFor();
      await dialog.locator(":focus").first().waitFor({ state: "attached", timeout: 3000 });
      const bounds = await dialog.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= height + 1);
      const save = await dialog.getByRole("button", { name:"Create skill" }).boundingBox();
      assert.ok(save.y >= bounds.y && save.y + save.height <= bounds.y + bounds.height + 1);
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await shot(page, `skill-editor-${label}-${sky}`);
      await dialog.getByRole("tab", { name: /^Reference files/ }).click();
      await dialog.getByRole("button", { name: "New file" }).click();
      await dialog.getByLabel("Reference path 1").fill("example.md");
      // Unsaved work asks before it is thrown away; agreeing closes the editor.
      let asked = "";
      page.once("dialog", (d) => { asked = d.message(); d.accept(); });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.match(asked, /Discard this new skill\?/);
      assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), "Add custom", "focus returns to what opened the editor");
      await context.close();
    }
  }
}));

for (const width of [390, 1280]) for (const sky of ["light", "dark"]) {
  test(`recording and draft restoration at ${width} in ${sky}`, { skip: skipReason }, withFixture({ skills: sampleSkills() }, async fixture => {
    const { page, context, problems } = await newPage({ width, height: 820, sky });
    try {
      await page.addInitScript(() => {
        window.SpeechRecognition = window.webkitSpeechRecognition = class {
          start() { window.speech = this; }
          abort() { window.cancelled = true; }
          stop() { window.stopped = true; }
        };
      });
      await page.goto(fixture.url + "/app/chat");
      const input = page.locator("textarea.composer__input").first();
      await input.waitFor({ timeout: 10000 });
      const capture = async name => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + "-" + width + "-" + sky + ".png") }); };
      await page.evaluate(() => document.fonts.ready);
      await page.locator(".reveal-words").first().evaluate(el => Promise.all(el.getAnimations({subtree:true}).map(a => a.finished)));
      await capture("workspace");
      await input.fill("Keep this");
      const mic = page.getByRole("button", { name: "Dictate a message" });
      await mic.click({timeout:4000});
      await page.waitForFunction(() => window.speech != null, null, { timeout: 3000 });
      await page.evaluate(() => window.speech.onresult({results:[[{ transcript:"first sentence" }]]}));
      await capture("listening");
      await page.locator(".voice-session select").selectOption("en-US");
      await page.waitForFunction(() => window.speech.lang === "en-US", null, {timeout:3000});
      await page.evaluate(() => window.speech.onresult({results:[[{transcript:"first sentence more"}]]}));
      // Recognition runs outside React's event handler. Wait for its render in WebKit too.
      await page.waitForFunction(() => document.querySelector(".voice-session__transcript")?.innerText === "Keep this first sentence more", null, { timeout: 3000 });
      assert.equal(await page.locator(".voice-session__transcript").innerText(),"Keep this first sentence more");
      assert.ok(await page.locator(".voice-session").evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.offsetHeight < 155));
      await page.getByRole("button", { name: "Cancel", exact: true }).click({timeout:3000});
      assert.equal(await input.inputValue(), "Keep this");
      assert.ok(await page.evaluate(() => window.cancelled));
      await mic.click();
      await page.evaluate(() => window.speech.onresult({results:[[{transcript:"new words"}]]}));
      await page.getByRole("button", {name:/^(Done|Finish dictation)$/}).click({timeout:3000});
      assert.equal(await input.inputValue(), "Keep this new words");
      assert.ok(await page.evaluate(() => window.stopped));
      await input.fill("Edited after stopping");
      await page.evaluate(() => window.speech.onresult({ results: [[{ transcript: "late final result" }]] }));
      assert.equal(await input.inputValue(), "Edited after stopping");
      if (width === 390) {
        await page.getByRole("button", {name:"Open navigation"}).click({timeout:3000});
        await page.getByText("Astronomy course", {exact:true}).first().waitFor({timeout:3000});
        await page.screenshot({animations:"disabled", ...(SHOTS && {path:path.join(SHOTS, "navigation-" + width + "-" + sky + ".png")})});
      }
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  }));
}

for (const width of [390, 1280]) for (const sky of ["light", "dark"]) {
  test(`Outlook receipt at ${width} in ${sky}`, {skip:skipReason}, withFixture({}, async fixture => {
    const card = { id:"00000000-0000-4000-8000-000000000123", toolName:"outlook_send_mail", status:"pending", actionDescription:"Send an email",
      payloadHash:"bound", risk:"destructive", riskReason:"This sends an email to another person.",
      payload:{ to_email:"recipient@example.org", senderLabel:"avery@example.org", subject:"Project review", body:"Hello Sam,\n\nCan we meet on Tuesday to review the new schedule?\n\nAvery" } };
    const {context,page,input,problems} = await openChat(fixture,{width,sky,height:840},completeEvent({pendingAction:card,reply:"Review this email before sending."}));
    let count = 0;
    try {
      page.setDefaultTimeout(5000);
      await page.route("**/api/connectors/actions/**", async route => {
        const approve = route.request().method() === "POST";
        if (approve) {
          count++;
          assert.deepEqual(route.request().postDataJSON(),{payloadHash:"bound",confirmDestructive:true});
        }
        await route.fulfill({json:{action:approve ? {...card,status:"completed"} : card}});
      });
      await input.fill("Write a message");
      await input.press("Enter");
      const receipt = page.locator(".action-approval-card");
      await receipt.waitFor();
      assert.match(await receipt.innerText(),/avery@example.org/);
      const capture = async state => {
        assert.ok(await receipt.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        if (SHOTS) await receipt.screenshot({path:path.join(SHOTS, state+"-"+width+"-"+sky+".png")});
      };
      await capture("approval");
      await receipt.getByRole("button",{name:/Approve/}).click();
      await receipt.locator("summary").click();
      assert.match(await receipt.innerText(),/Outlook accepted/);
      assert.doesNotMatch(await receipt.innerText(),/Email sent/);
      assert.equal(count,1);
      await capture("receipt");
      for (const [status, expected] of [["in_progress", /Processing/],["failed",/Email was not sent/],["uncertain",/Email status unknown/],["discarded",/discarded/],["expired",/expired/i]]) {
        const action = {...card, id: card.id + status, status};
        await page.route("**/api/connectors/actions/" + action.id, route => route.fulfill({json:{action}}));
        await page.route("**/api/chat/stream", route => route.fulfill({contentType:"text/event-stream", body:completeEvent({messageId:status,pendingAction:action})}), {times:1});
        await input.fill("Preview " + status);
        await input.press("Enter");
        const current = page.locator(".action-approval-card").last();
        await page.waitForFunction(([pattern]) => new RegExp(pattern,"i").test([...document.querySelectorAll(".action-approval-card")].at(-1)?.innerText || ""), [expected.source], {timeout:5000});
        assert.equal(await current.getByRole("button",{name:/Approve/}).count(),0);
        if (SHOTS) await current.screenshot({path:path.join(SHOTS,status+"-"+width+"-"+sky+".png")});
      }
      assert.deepEqual(problems,[]);
    } finally { await context.close(); }
  }));
}

test("Discover and Installed use actual directory entries and show searchable permissions", {skip:skipReason}, withFixture({
  skills:sampleSkills(), connectors:[{id:"outlook",name:"Outlook",category:"Communication",enabled:true,status:"connected",configured:true,scopes:["Mail.Send"],tools:[
    {name:"outlook_send_mail",description:"Send an email",confirmation:true,risk:"destructive",fields:["to_email","subject","body"]},
    {name:"outlook_list_messages",description:"List messages",confirmation:false,risk:"read",fields:["folder"]},
    // Enough tools that the sheet offers to search them (it does past five).
    ...["get_message","list_folders","list_events","search_people"].map(name => ({name:"outlook_"+name,description:name.replaceAll("_"," "),confirmation:false,risk:"read",fields:[]})),
  ]}]
}, async fixture => {
  for (const width of [390,1280]) for (const sky of ["light","dark"]) {
    const {context,page,problems} = await newPage({width,sky,height:850});
    try {
      page.setDefaultTimeout(6000);
      await page.goto(fixture.url+"/app/extensions");
      await page.getByRole("tab",{name:"Skills"}).click();
      await page.getByRole("button",{name:/^Installed/}).click();
      await page.getByRole("button",{name:"Weekly brief details",exact:true}).waitFor();
      await page.getByRole("tab",{name:"Connectors"}).click();
      await page.getByRole("button",{name:/^Discover/}).click();
      await page.getByRole("searchbox",{name:"Search connectors"}).fill("email");
      await page.getByRole("button",{name:"Outlook details"}).click();
      const directory = page.getByRole("dialog",{name:"Outlook"});
      await directory.getByRole("searchbox",{name:"Search Outlook tools"}).fill("send");
      assert.match(await directory.innerText(),/Always asks for your approval first/);
      assert.doesNotMatch(await directory.innerText(),/List messages/);
      await page.route("**/api/connectors/outlook/tools/outlook_send_mail", route => {
        assert.equal(route.request().method(), "PATCH");
        const { enabled } = route.request().postDataJSON();
        return route.fulfill({ json: { enabled, affected: ["outlook_send_mail"] } });
      });
      const toggle = directory.getByRole("switch", {name:"Allow Send mail"});
      assert.ok(await toggle.isChecked());
      await toggle.focus();
      await page.keyboard.press("Space");
      await directory.locator("input[role=switch]:not(:checked):enabled").waitFor();
      await directory.scrollIntoViewIfNeeded();
      await shot(page,"tools-"+width+"-"+sky);
      assert.deepEqual(problems,[]);
    } finally { await context.close(); }
  }
}));

for (const width of [390,1280]) {
  test("Skills discovery, settings, history, action, export and deletion at " + width, {skip:skipReason}, withFixture({skills:sampleSkills()}, async fixture => {
    const {page,context,problems} = await openSkills(fixture,{width,height:844,sky:width===390?"dark":"light"});
    page.setDefaultTimeout(6000);
    const button = name => page.getByRole("button",{name,exact:true});
    const snapshot = async name => {
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
      assert.ok(await page.locator('[role="dialog"]').evaluateAll(nodes=>nodes.every(node=>node.scrollWidth <= node.clientWidth+1)));
      await shot(page,name+"-"+width);
    };
    try {
      await button("Discover").click();
      await snapshot("discover");
      await page.getByRole("combobox",{name:"Category"}).selectOption("Productivity");
      assert.equal(await page.locator("#ext-panel .ext-card--skill").count(),1);
      await button("Review Action tracker").click();
      let dialog = page.getByRole("dialog",{name:"New skill"});
      await dialog.waitFor();
      await dialog.getByRole("tab",{name:"Behavior and access"}).click();
      await dialog.getByLabel("Use automatically").uncheck();
      await dialog.getByLabel("Share reference files with the model").uncheck();
      assert.equal(await dialog.getByLabel("Local action").inputValue(),"checklist");
      await dialog.getByLabel("Local action").scrollIntoViewIfNeeded();
      await snapshot("configuration");
      await dialog.getByRole("tab",{name:/^Reference files/}).click();
      await dialog.locator("input[type=file]").setInputFiles({name:"work.md",mimeType:"text/markdown",buffer:Buffer.from("Sample reference")});
      await dialog.getByLabel("Reference path 1").waitFor();
      assert.equal(await dialog.getByLabel("Reference text 1").inputValue(),"Sample reference");
      await dialog.getByLabel("Reference text 1").scrollIntoViewIfNeeded();
      await snapshot("references");
      await dialog.getByRole("button",{name:"Create skill"}).click();
      await dialog.waitFor({state:"detached"});
      const card = page.locator("#ext-panel .ext-item--skill",{has:page.getByRole("button",{name:"Action tracker details",exact:true})});
      await button("Action tracker details").click();
      await card.getByText("Manual, with /").waitFor();
      const skill = fixture.state.skills.at(-1);
      assert.equal(skill.settings.automatic,false);
      assert.equal(skill.settings.references,false);
      assert.equal(skill.settings.action,"checklist");
      skill.revisions=[{...skill, instructions:"Previous draft",version:"v1",updatedAt:"2026-12-10T12:00:00Z"}];
      await button("Edit Action tracker").click();
      dialog = page.getByRole("dialog",{name:"Edit skill"});
      await dialog.getByRole("tab",{name:/^History/}).click();
      await dialog.getByRole("button",{name:"Load v1 into the editor"}).click();
      await dialog.getByRole("tab",{name:"Instructions"}).click();
      assert.equal(await dialog.getByRole("textbox",{name:"Instructions",exact:true}).inputValue(),"Previous draft");
      await snapshot("history");
      await button("Save changes").click();
      await dialog.waitFor({state:"detached"});
      assert.equal(skill.instructions,"Previous draft");
      await page.route("**/api/skills/*/run",async route=>{
        const {runSkillAction}=await import("../src/skills/actions.js");
        await route.fulfill({json:runSkillAction(skill,route.request().postDataJSON().input)});
      });
      // The local action is tried from the editor's Behavior tab.
      await button("Edit Action tracker").click();
      await dialog.getByRole("tab",{name:"Behavior and access"}).click();
      await dialog.getByLabel("Try task extraction on sample text").fill("TODO: Review\n- [x] Draft");
      await button("Run on sample text").click();
      await dialog.getByText("1 open of 2 tasks").waitFor();
      await dialog.getByText("1 open of 2 tasks").scrollIntoViewIfNeeded();
      await snapshot("local-action");
      await dialog.getByRole("button",{name:"Close editor"}).click();
      await dialog.waitFor({state:"detached"});
      await page.route("**/api/skills/*/export",async route=>{
        const {exportSkill}=await import("../src/skills/export.js");
        await route.fulfill({contentType:"application/zip",body:await exportSkill(skill)});
      });
      await button("More actions for Action tracker").click();
      await page.getByRole("menuitem",{name:"Export ZIP"}).waitFor();
      await snapshot("management");
      const download=page.waitForEvent("download");
      await page.getByRole("menuitem",{name:"Export ZIP"}).click();
      assert.equal((await download).suggestedFilename(),"Action-tracker.zip");
      await button("More actions for Action tracker").click();
      page.once("dialog",prompt=>prompt.accept());
      await page.getByRole("menu",{name:"Actions for Action tracker"}).getByRole("menuitem",{name:"Delete"}).click();
      await card.waitFor({state:"detached"});
      await button("Add custom").click();
      await page.getByRole("menuitem",{name:/^Import skill file/}).click();
      const importer = page.getByRole("dialog",{name:"Import a skill"});
      await importer.waitFor();
      await snapshot("upload");
      await page.route("**/api/skills/upload-preview",route=>route.fulfill({json:{...skill,conflict:{existingName:skill.name,existingId:skill.id}}}));
      await importer.locator("input[type=file]").setInputFiles({name:"sample.md",mimeType:"text/markdown",buffer:Buffer.from("# Sample")});
      await page.getByLabel("Imported skill name").waitFor();
      await snapshot("conflict");
      assert.deepEqual(problems,[]);
    } finally { await context.close(); }
  }));

  test("Slash skills combine enabled picks at " + width, {skip:skipReason}, withFixture({skills:sampleSkills()}, async fixture=>{
    const {page,context,input,sent,problems}=await openChat(fixture,{width,height:844},completeEvent({}));
    page.setDefaultTimeout(5000);
    try {
      await input.fill("/");
      const list=page.getByRole("listbox",{name:"Skills"});
      await list.getByRole("option").first().waitFor();
      assert.equal(await list.getByRole("option").count(),2);
      assert.equal(await input.getAttribute("aria-controls"), await list.getAttribute("id"));
      await input.press("ArrowDown");
      assert.equal(await input.getAttribute("aria-activedescendant"),await list.getByRole("option").last().getAttribute("id"));
      await input.press("ArrowUp");
      await page.evaluate(()=>document.fonts.ready);
      await shot(page,"slash-"+width);
      await list.getByRole("option").last().click({trial:true});
      assert.ok(await list.getByRole("option").evaluateAll(rows=>rows.every(row=>{
        const box=row.getBoundingClientRect();
        return row.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
      })));
      for (const query of ["/pitch","/week"]) {
        await input.fill(query);
        await list.getByRole("option").first().waitFor();
        await input.press("Enter");
        await list.waitFor({state:"detached"});
      }
      assert.equal(await page.locator(".composer-mentions-chip--skill").count(),2);
      await input.fill("Write a report");
      await page.getByRole("button",{name:"Send message",exact:true}).click();
      await page.getByText("Here is your update.").first().waitFor();
      assert.deepEqual(sent.at(-1).selectedSkillIds,["skill_brand","skill_brief"]);
      assert.deepEqual(problems,[]);
    } finally { await context.close(); }
  }));
}

for (const width of [390,1280]) test("Manage skills from chat and return with an attached skill at "+width,{skip:skipReason},withFixture({skills:sampleSkills()},async fixture=>{
  const {page,context,input,problems}=await openChat(fixture,{width,height:844},completeEvent({}));
  page.setDefaultTimeout(5500);
  try {
    await page.getByRole("button",{name:"Add to message",exact:true}).click();
    await (width < 500 ? page.locator('[data-sheet-step="skills"]') : page.getByText("Skills",{exact:true}).first()).click();
    const manage=page.getByText("Manage skills",{exact:true});
    await manage.waitFor();
    assert.equal(await page.getByText("Meeting notes",{exact:true}).count(),0);
    await manage.click({trial:true});
    assert.ok(await manage.evaluate(el=>{const b=el.getBoundingClientRect();return b.top>=0 && b.bottom<=innerHeight;}));
    await shot(page,"picker-"+width);
    await manage.click();
    const tab=page.getByRole("tab",{name:"Skills",exact:true});
    await page.locator('#ext-panel[data-kind="skills"]').waitFor();
    assert.equal(await tab.getAttribute("aria-selected"),"true");
    await tab.press("ArrowLeft");
    assert.equal(await page.getByRole("tab",{name:"Connectors"}).getAttribute("aria-selected"),"true");
    await page.keyboard.press("End");
    await page.locator('#ext-panel[data-kind="skills"]').waitFor();
    assert.equal(await tab.getAttribute("aria-selected"),"true");
    const installed=page.getByRole("button",{name:/^Installed/});
    if (await installed.getAttribute("aria-pressed")!=="true") await installed.click();
    await (await skillMenu(page,"Weekly brief")).getByRole("menuitem",{name:"Use in chat"}).click();
    await input.waitFor();
    await page.getByRole("button",{name:"Remove skill Weekly brief"}).waitFor();
    await shot(page,"attached-"+width);
    assert.deepEqual(problems,[]);
  } finally { await context.close(); }
}));

for (const width of [320,1280]) test("Local workflows edit, run and clear old results at "+width,{skip:skipReason},withFixture({skills:sampleSkills()}, async fixture=>{
  const {page,context,problems}=await openSkills(fixture,{width,height:840});
  page.setDefaultTimeout(8000);
  try {
    const skill=fixture.state.skills.find(s=>s.id==="skill_brief");
    await page.route("**/api/skills/*/run",async route=>{
      const {runSkillAction}=await import("../src/skills/actions.js");
      await route.fulfill({json:runSkillAction(skill,route.request().postDataJSON().input)});
    });
    const dialog=page.getByRole("dialog",{name:"Edit skill"});
    const editBehavior=async()=>{
      const details = page.getByRole("button",{name:"Weekly brief details",exact:true});
      if (await details.getAttribute("aria-expanded") === "false") await details.click();
      await page.getByRole("button",{name:"Edit Weekly brief",exact:true}).click();
      await dialog.waitFor();
      await dialog.getByRole("tab",{name:"Behavior and access"}).click();
    };
    for (const [action,input,expected] of [
      ["outline","# Draft\n### Detail","Level gaps: 1"],
      ["sources","https://example.org/private","1 × example.org"],
      ["duplicates","Item\nitem","Repeated lines: 1"],
      ["table","City\tCount\nBoston\t","Blank cells: 1"],
    ]) {
      await editBehavior();
      await dialog.getByLabel("Local action").selectOption(action);
      await dialog.getByRole("button",{name:"Save changes"}).click();
      await dialog.waitFor({state:"detached"});
      assert.equal(skill.settings.action,action);
      // A saved action is tried from the same tab.
      await editBehavior();
      const card=dialog.locator(".skill-test");
      const field=card.getByLabel(/on sample text$/);
      assert.equal(await field.inputValue(),"");
      await field.fill(input);
      await card.getByRole("button",{name:"Run on sample text"}).click();
      const output=card.locator(".skill-result");
      await output.getByText(expected,{exact:false}).waitFor();
      await output.scrollIntoViewIfNeeded();
      assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      if(action==="table") await shot(page,"table-"+width);
      await field.fill("Changed");
      await output.waitFor({state:"detached"});
      await dialog.getByRole("button",{name:"Close editor"}).click();
      await dialog.waitFor({state:"detached"});
    }
    assert.deepEqual(problems,[]);
  } finally { await context.close(); }
}));

test("cloud dictation releases late grants and ignores cancelled recordings without erasing edits", { skip: skipReason }, withFixture({}, async fixture => {
  const { page, context, problems } = await newPage({ width: 1280, height: 820, sky: "light" });
  try {
    page.setDefaultTimeout(8000);
    let uploads = 0;
    let clipLanguage;
    await page.route("**/api/dictation/config", route => route.fulfill({ json: { cloud: true, maxSeconds: 60 } }));
    await page.route("**/api/dictation/transcribe", async route => {
      uploads++;
      const request = route.request();
      const data = await new Response(request.postDataBuffer(), { headers: { "Content-Type": request.headers()["content-type"] } }).formData();
      clipLanguage = data.get("language");
      return route.fulfill({ json: { text: "fresh text" } });
    });
    await page.addInitScript(() => {
      localStorage.setItem("vibhavgpt-dictation-cloud-consent", "granted");
      window.grants = [];
      window.released = [];
      window.recorders = [];
      Object.defineProperty(navigator, "mediaDevices", { value: {
        getUserMedia: () => new Promise(resolve => {
          const id = grants.length;
          grants.push(() => resolve({ getTracks: () => [{ stop: () => released.push(id) }] }));
        }),
      } });
      window.MediaRecorder = class {
        static isTypeSupported() { return true; }
        start() { this.state = "recording"; recorders.push(this); }
        stop() { this.state = "inactive"; }
        finish() { this.ondataavailable({ data: new Blob(["fixture"]) }); this.onstop(); }
      };
    });
    await page.goto(fixture.url + "/app/chat");
    const input = page.locator("textarea.composer__input").first();
    const click = name => page.getByRole("button", { name, exact: true }).click();
    await input.fill("Draft");
    await click("Dictate a message");
    await page.getByText("Waiting for microphone permission…").waitFor();
    await input.fill("Edited draft");
    await click("Cancel");
    assert.equal(await input.inputValue(), "Edited draft");
    await click("Dictate a message");
    await page.waitForFunction(() => grants.length === 2);
    await page.evaluate(() => { grants[1](); grants[0](); });
    await page.locator(".voice-session").waitFor();
    assert.deepEqual(await page.evaluate(() => [recorders.length, released]), [1, [0]]);
    await click("Cancel");
    await click("Dictate a message");
    await page.waitForFunction(() => grants.length === 3);
    await page.evaluate(() => grants[2]());
    await page.locator(".voice-session").waitFor();
    const language = page.getByRole("combobox", { name: "Dictation language" });
    assert.equal(await language.locator("option:checked").innerText(), "Detect language");
    await language.selectOption("fr-CA");
    await page.evaluate(() => recorders[0].finish());
    assert.deepEqual(await page.evaluate(() => released), [0, 1]);
    await click("Finish dictation");
    await page.evaluate(() => recorders[1].finish());
    await page.waitForFunction(() => document.querySelector("textarea.composer__input")?.value === "Edited draft fresh text");
    assert.equal(uploads, 1);
    assert.equal(clipLanguage, "fr-CA");
    assert.deepEqual(await page.evaluate(() => released), [0, 1, 2]);
    await click("Dictate a message");
    await page.waitForFunction(() => grants.length === 4);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("pagehide"));
      grants[3]();
    });
    await page.waitForFunction(() => released.includes(3));
    assert.equal(await page.evaluate(() => recorders.length), 2);
    assert.equal(uploads, 1);

    // Another tab withdraws permission during recording. The microphone
    // closes immediately and a delayed stop event must not upload the clip.
    const other = await context.newPage();
    await other.route("**/consent-fixture", route => route.fulfill({ contentType: "text/html", body: "<title>Preferences</title>" }));
    await other.goto(fixture.url + "/consent-fixture");
    await page.bringToFront();
    await click("Dictate a message");
    await page.waitForFunction(() => grants.length === 5);
    await page.evaluate(() => grants[4]());
    await page.waitForFunction(() => recorders.length === 3);
    await other.evaluate(() => localStorage.setItem("vibhavgpt-dictation-cloud-consent", "declined"));
    await page.waitForFunction(() => released.includes(4));
    await page.evaluate(() => recorders[2].finish());
    assert.equal(await input.inputValue(), "Edited draft fresh text");
    assert.equal(uploads, 1);

    // Clearing permission just before the callback, without a storage event,
    // exercises the last check before transmission.
    await page.evaluate(() => {
      window.addEventListener("storage", event => {
        if (event.key === "vibhavgpt-dictation-cloud-consent" && event.newValue === null) window.consentCleared = true;
      });
    });
    await other.evaluate(() => localStorage.removeItem("vibhavgpt-dictation-cloud-consent"));
    await page.waitForFunction(() => window.consentCleared);
    await click("Dictate a message");
    await click("Use cloud dictation");
    await page.waitForFunction(() => grants.length === 6);
    await page.evaluate(() => grants[5]());
    await page.waitForFunction(() => recorders.length === 4);
    await click("Finish dictation");
    await page.evaluate(() => {
      localStorage.removeItem("vibhavgpt-dictation-cloud-consent");
      recorders[3].finish();
    });
    await page.getByText(/No audio was sent/).waitFor();
    assert.equal(uploads, 1);
    assert.equal(await input.inputValue(), "Edited draft fresh text");
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
}));

test("device dictation keeps words separate and ignores late results after cancellation or finish", { skip: skipReason }, withFixture({}, async fixture => {
  const { page, context, problems } = await newPage({ width: 1280, height: 820, sky: "light" });
  try {
    page.setDefaultTimeout(8000);
    await page.route("**/api/dictation/config", route => route.fulfill({ json: { cloud: false } }));
    await page.addInitScript(() => {
      window.sessions = [];
      window.SpeechRecognition = class {
        start() { window.sessions.push(this); }
        abort() {}
        stop() {}
        report(...parts) { this.onresult({ results: parts.map(transcript => [{ transcript }]) }); }
      };
    });
    await page.goto(fixture.url + "/app/chat");
    const input = page.locator("textarea.composer__input").first();
    const click = name => page.getByRole("button", { name, exact: true }).click();
    await input.fill("Draft");
    await click("Dictate a message");
    await page.waitForFunction(() => window.sessions.length === 1);
    await page.evaluate(() => window.sessions[0].report("Discard"));
    await click("Cancel");
    assert.equal(await input.inputValue(), "Draft");
    await click("Dictate a message");
    await page.waitForFunction(() => window.sessions.length === 2);
    await page.evaluate(() => {
      window.sessions[1].report("Hello", "ప్రపంచం", "!");
      window.sessions[0].report("stale");
    });
    await page.getByText("Draft Hello ప్రపంచం!", { exact: true }).waitFor();
    await click("Finish dictation");
    await page.evaluate(() => window.sessions[1].report("late"));
    assert.equal(await input.inputValue(), "Draft Hello ప్రపంచం!");
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
}));

test("dictation language switches keep the transcript, recover unsupported locales and persist on a phone", { skip: skipReason }, withFixture({}, async fixture => {
  const { page, context, problems } = await newPage({ width: 375, height: 812, sky: "dark" });
  try {
    page.setDefaultTimeout(10000);
    await page.route("**/api/dictation/config", route => route.fulfill({ json: { cloud: false } }));
    await page.addInitScript(() => {
      window.sessions = [];
      window.SpeechRecognition = class {
        start() { window.sessions.push(this); }
        abort() {}
        stop() {}
        report(transcript) { this.onresult({ results: [[{ transcript }]] }); }
      };
    });
    await page.goto(fixture.url + "/app/chat");
    const click = name => page.getByRole("button", { name, exact: true }).click();
    const picker = page.getByRole("combobox", { name: "Dictation language" });
    const active = lang => page.waitForFunction(id => window.sessions.at(-1)?.lang === id, lang);
    await click("Dictate a message");
    assert.equal(await picker.inputValue(), "auto");
    await picker.selectOption("ta-IN");
    await active("ta-IN");
    await page.evaluate(() => sessions.at(-1).report("வணக்கம்"));
    await picker.selectOption("es-MX");
    await active("es-MX");
    await page.evaluate(() => { sessions.at(-2).report("stale"); sessions.at(-1).report("hola"); });
    await page.getByText("வணக்கம் hola", { exact: true }).waitFor();
    await page.evaluate(() => sessions.at(-1).onerror({ error: "language-not-supported" }));
    await page.getByText(/Choose another language and try again/).waitFor();
    await picker.selectOption("bn-BD");
    await click("Try again");
    await active("bn-BD");
    assert.ok(await picker.evaluate(el => el.closest(".voice-session__controls").scrollWidth <= el.closest(".voice-session__controls").clientWidth + 1));
    await click("Cancel");
    await page.reload();
    await click("Dictate a message");
    await active("bn-BD");
    assert.equal(await picker.inputValue(), "bn-BD");
    await click("Cancel");
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
}));
