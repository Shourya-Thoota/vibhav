import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium, firefox, webkit } from "@playwright/test";

import { startFixture, defaultConnectors, sampleSkills } from "./support/extensions-fixture.js";
import { auditContrast } from "../scripts/contrast-audit.mjs";

// The Extensions page and the + menu in a real browser, against frontend/dist and a fixture API (no provider, no real account).
// Behaviour: category sections, the planned list, the category filter, connect / details / disconnect, skills. Craft: the eight states, focus rings,
// 44px targets with 8px gaps, no sideways scroll at phone widths, contrast and the accent budget in both skies, reduced motion.

function findChrome() {
  const explicit = process.env.BROWSER_PATH || process.env.CHROME_BIN || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (explicit && fs.existsSync(explicit)) return explicit;
  const local = process.env.LOCALAPPDATA || "";
  for (const candidate of [
    "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    path.join(local, "Google", "Chrome", "Application", "chrome.exe"),
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  ]) if (candidate && fs.existsSync(candidate)) return candidate;
  try { const pw = chromium.executablePath(); if (pw && fs.existsSync(pw)) return pw; } catch { /* none */ }
  return undefined;
}

const skipReason = fs.existsSync(path.resolve("frontend/dist/index.html")) ? false : "frontend/dist is not built";
const SKIES = ["light", "dark"];

let browser;
test.before(async () => {
  if (skipReason) return;
  browser = await chromium.launch({ headless: true, executablePath: findChrome(), args: ["--no-sandbox"] });
});
test.after(async () => { await browser?.close(); });

async function open(fixture, { sky = "light", width = 1280, height = 900, route = "/app/extensions", reducedMotion = "reduce", engine = browser } = {}) {
  const context = await engine.newContext({ viewport: { width, height }, reducedMotion, colorScheme: sky, hasTouch: width < 500, isMobile: width < 500 && engine === browser });
  await context.addInitScript(([value]) => { try { localStorage.setItem("vibhavgpt-theme", value); localStorage.setItem("vibhavgpt-theme-chosen", "1"); } catch { /* storage unavailable */ } }, [sky]);
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await page.goto(`${fixture.url}${route}`, { waitUntil: "domcontentloaded" });
  await page.locator(".extensions-page").waitFor({ timeout: 20000 });
  await page.locator(".ext-card .ext-card__open").first().waitFor({ timeout: 20000 });
  return { context, page, problems };
}
const skillsTab = async (page) => { await page.getByRole("tab", { name: "Skills" }).click(); await page.locator('#ext-panel[data-kind="skills"]').waitFor(); await page.waitForFunction(() => !document.querySelector("#ext-panel .ext-loading")); };
const withFixture = (options, body) => async (t) => {
  if (skipReason) return;
  const fixture = await startFixture(options);
  try { await body(fixture, t); } finally { fixture.close(); }
};
const noneNeedPermissions = () => defaultConnectors().map((c) => ({ ...c, missingApps: [], blockerNotice: undefined }));

test("Extensions keeps its accessible name in a compact search and actions toolbar", withFixture({}, async (fixture) => {
  const { context, page } = await open(fixture);
  assert.equal(await page.getByRole("heading", { name: "Extensions", exact: true }).count(), 1, "screen readers retain the page heading");
  assert.equal(await page.locator(".ext-head .ext-search").count(), 1, "search sits in the compact header toolbar");
  assert.equal(await page.locator(".ext-head__actions").getByRole("button", { name: "Refresh" }).count(), 1);
  assert.equal(await page.locator(".ext-head__actions").getByRole("button", { name: /Add custom/ }).count(), 1);
  await context.close();
}));

// Page-side helpers, injected where used.
const COLOUR = `
  const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const rgba = (value) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = "#000"; ctx.fillStyle = value; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 }; };
  const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const ground = (el) => { let layers = []; for (let n = el; n; n = n.parentElement) { const c = rgba(getComputedStyle(n).backgroundColor); if (c.a > 0) layers.push(c); if (c.a >= 0.999) break; } let base = { r: 255, g: 255, b: 255, a: 1 }; for (const c of layers.reverse()) base = over(c, base); return base; };
  const token = (name) => { const probe = document.createElement("i"); probe.style.color = "var(" + name + ")"; document.body.append(probe); const c = rgba(getComputedStyle(probe).color); probe.remove(); return c; };
`;

// ---- The + menu --------------------------------------------------------------------------------------

test("the + menu offers Photos, Files and Response style, and no memory switch", withFixture({}, async (fixture) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.goto(`${fixture.url}/app/chat`, { waitUntil: "domcontentloaded" });
  await page.locator(".composer__add-trigger").click({ timeout: 20000 });
  const menu = page.locator(".ui-menu__panel, [role=menu]").first();
  await menu.waitFor({ state: "visible" });
  await page.waitForFunction(() => /Response style/.test(document.querySelector(".ui-menu__panel, [role=menu]")?.innerText ?? ""), null, { timeout: 8000 });
  const text = (await menu.innerText()).replace(/\s+/g, " ");
  for (const label of ["Photos", "Files", "Response style"]) assert.match(text, new RegExp(label), `${label} is in the menu`);
  assert.doesNotMatch(text, /memory/i, "no memory row");
  // Web search is part of every chat, so the + menu has no switches at all: nothing in it turns memory or search on or off.
  const switches = menu.locator('[role="switch"], [role="menuitemcheckbox"], input[type="checkbox"]');
  assert.equal(await switches.count(), 0, "no switch");
  assert.doesNotMatch(text, /web search/i, "and no search switch");
  await context.close();
}));

test("sending a message no longer carries a per-chat memory choice", withFixture({}, async (fixture) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const bodies = [];
  page.on("request", (req) => { if (/\/api\/chat\/stream/.test(req.url()) && req.method() === "POST") bodies.push(req.postData() ?? ""); });
  await page.route("**/api/chat/stream", (route) => route.fulfill({ status: 200, contentType: "text/event-stream", body: 'event: done\ndata: {"conversationId":"conv_x"}\n\n' }));
  await page.goto(`${fixture.url}/app/chat`, { waitUntil: "domcontentloaded" });
  const input = page.locator(".composer__input, textarea").first();
  await input.fill("hello");
  await input.press("Enter");
  await page.waitForTimeout(800);
  for (const body of bodies) assert.doesNotMatch(body, /useMemory/, "the request carries no memory flag, so the server uses the account setting");
  await context.close();
}));

// ---- Connectors: Discover ------------------------------------------------------------------------------

// The marketplace redesign (2026-12-12, design overhaul brief): two dimensions only (Connectors / Skills, Discover / Connected),
// one search, a compact category filter, category sections that open to show all, and cards whose whole surface opens the
// details. A card shows a state only when it has one; "Not connected" is no longer printed on every card (owner decision pending).
const VISIBLE = defaultConnectors().filter((c) => c.catalogVisible !== false);
const cardNames = (page, scope = ".extensions-page") => page.locator(`${scope} .ext-card:not(.ext-card--planned) .ext-card__open`).allInnerTexts().then((all) => all.map((t) => t.trim()));
const showAll = async (page) => { for (const more of await page.locator('.ext-section:not(.ext-section--planned) .ext-link-btn[aria-expanded="false"]').all()) await more.click(); };

test("Discover: connectors under category headings, each once; a card says its state when it has one; a category narrows them", withFixture({}, async (fixture) => {
  const { context, page, problems } = await open(fixture);
  const headings = (await page.locator(".ext-section__title").allInnerTexts()).map((t) => t.trim());
  assert.equal(headings.at(-1), "Planned", "planned services come last, apart");
  const categories = headings.slice(0, -1);
  assert.equal(new Set(categories).size, categories.length, "each category heading once");
  assert.deepEqual([...categories].sort(), [...new Set(VISIBLE.map((c) => c.category))].sort(), "a heading for every category that has a connector");
  await showAll(page);
  const names = await cardNames(page);
  assert.equal(names.length, VISIBLE.length, "every published connector is listed once");
  assert.equal(new Set(names).size, names.length);
  assert.ok(!names.includes("Google Workspace"), "an unpublished bundle is not listed");
  // States: a problem says what is wrong; a connected service is marked, in words for a screen reader; an ordinary card offers Connect.
  const card = (name) => page.locator(".ext-card", { has: page.getByRole("button", { name: `${name} details`, exact: true }) });
  assert.match(await card("Gmail").innerText(), /Needs permissions/, "Gmail says why it needs attention");
  assert.match(await card("Slack").innerText(), /Setup required/);
  assert.equal(await card("Slack").getByRole("button", { name: /^Connect / }).count(), 0, "setup required offers no Connect");
  assert.match(await card("Google Drive").innerText(), /Connected/);
  assert.equal(await card("Google Calendar").getByRole("button", { name: "Connect Google Calendar" }).count(), 1);
  assert.doesNotMatch(await card("Google Calendar").innerText(), /Not connected/, "a quiet card carries no state word");
  // The category filter narrows the cards to one section, marks itself, and All brings them back.
  const filter = page.getByRole("combobox", { name: "Category" });
  await filter.selectOption("Developer");
  assert.deepEqual(await cardNames(page), ["GitHub", "GitLab"]);
  assert.equal(await filter.getAttribute("data-state"), "success");
  await filter.selectOption("all");
  await showAll(page);
  assert.equal((await cardNames(page)).length, VISIBLE.length);
  // Search narrows to a flat list of matches, and the count is announced, not shown.
  await page.getByRole("searchbox", { name: "Search connectors" }).fill("google");
  const found = await cardNames(page);
  assert.ok(found.length >= 4 && found.every((n) => /^Google/.test(n)), found.join(", "));
  assert.match(await page.locator('.extensions-page p.sr-only[role="status"]').innerText(), new RegExp(`^${found.length} connectors`));
  assert.equal(await page.locator("section.ext-section[aria-labelledby]").count(), await page.locator(".ext-section__title").count(), "heading-led regions");
  assert.deepEqual(problems, []);
  await context.close();
}));

test("planned connectors: listed apart, under category headings, marked Planned, and never connectable", withFixture({}, async (fixture) => {
  const { context, page, problems } = await open(fixture);
  const writesBefore = fixture.state.calls.length;
  const planned = page.locator(".ext-section--planned");
  assert.match(await planned.locator(".ext-section__note").innerText(), /can.t be connected yet, and nothing is sent/);
  await planned.getByRole("button", { name: /^Show all/ }).click();
  const total = Number((await planned.locator(".ext-section__note").innerText()).match(/^(\d+)/)[1]);
  assert.ok(total >= 150, `${total} planned`);
  assert.equal(await planned.locator(".ext-card--planned").count(), total, "every planned connector is listed");
  assert.equal(await planned.locator(".ext-card--planned .ext-card__tag", { hasText: "Planned" }).count(), total, "each says Planned");
  assert.equal(await planned.locator(".ext-card--planned button, .ext-card--planned a").count(), 0, "no Connect button or link on a planned card");
  assert.ok(await planned.locator(".ext-subsection__title").count() > 5, "grouped under category headings");
  await page.getByRole("searchbox", { name: "Search connectors" }).fill("hubspot");
  assert.deepEqual((await page.locator(".ext-card--planned h3").allInnerTexts()).map((t) => t.trim()), ["HubSpot"], "search reaches planned services too");
  assert.equal(fixture.state.calls.length, writesBefore, "browsing planned connectors sends nothing to the server");
  assert.deepEqual(problems, []);
  await context.close();
}));

test("Connected lists what needs attention first, then what is connected, and nothing else", withFixture({}, async (fixture) => {
  const { context, page } = await open(fixture);
  const connectedView = page.getByRole("button", { name: /^Connected/ });
  assert.match((await connectedView.innerText()).replace(/\s+/g, " "), /^Connected 4$/, "the switch counts what is connected");
  await connectedView.click();
  assert.equal(await connectedView.getAttribute("aria-pressed"), "true");
  assert.deepEqual((await page.locator(".ext-section__title").allInnerTexts()).map((t) => t.trim()), ["Needs attention", "Connected"]);
  const rows = (section) => page.locator(`section[aria-labelledby="${section}"] .ext-item__open`).allInnerTexts().then((all) => all.map((t) => t.trim()));
  assert.deepEqual(await rows("ext-attention"), ["Gmail"]);
  assert.deepEqual((await rows("ext-connected")).sort(), ["Google Drive", "Weather", "Web Search"]);
  assert.equal(await page.getByRole("button", { name: "Reconnect" }).count(), 1, "Gmail offers Reconnect");
  assert.equal(await page.getByRole("switch", { name: "Use Weather in chat" }).count(), 0, "a built-in service has no switch");
  await page.getByRole("button", { name: "Google Drive details" }).click();
  assert.equal(await page.getByRole("switch", { name: "Use Google Drive in chat" }).isChecked(), true);
  await context.close();
}));

test("with nothing connected, Connected says so plainly and offers the directory", withFixture({ connectors: defaultConnectors().map((c) => ({ ...c, status: "disconnected", enabled: false })) }, async (fixture) => {
  const { context, page } = await open(fixture);
  const connectedView = page.getByRole("button", { name: /^Connected/ });
  assert.equal((await connectedView.innerText()).trim(), "Connected", "no zero");
  await connectedView.click();
  await page.getByText("No connected apps yet").waitFor();
  await page.getByRole("button", { name: "Browse connectors" }).click();
  assert.equal(await page.getByRole("button", { name: "Discover" }).getAttribute("aria-pressed"), "true");
  await context.close();
}));

test("a category option is offered only when it would show something", withFixture({}, async (fixture) => {
  const { context, page } = await open(fixture);
  const filter = page.getByRole("combobox", { name: "Category" });
  for (const view of ["Discover", "Connected"]) {
    await page.getByRole("button", { name: new RegExp(`^${view}`) }).click();
    const options = (await filter.locator("option").evaluateAll((all) => all.map((o) => o.value))).filter((v) => v !== "all");
    assert.ok(options.length > 1, `${view}: ${options.join(", ")}`);
    for (const value of options) {
      await filter.selectOption(value);
      assert.ok(await page.locator("#ext-panel .ext-card, #ext-panel .ext-item").count() > 0, `${view} / ${value} shows something`);
      assert.equal(await page.locator("#ext-panel .ext-empty").count(), 0);
    }
    await filter.selectOption("all");
  }
  // A search with no result says so and offers a way back.
  await page.getByRole("button", { name: "Discover" }).click();
  await page.getByRole("searchbox", { name: "Search connectors" }).fill("zzz-nothing");
  await page.getByText("Nothing matches").waitFor();
  await page.locator("#ext-panel").getByRole("button", { name: "Clear search" }).click();
  assert.ok(await page.locator(".ext-card").count() > 10, "clearing brings the directory back");
  await context.close();
}));

// ---- Connectors: what each control still does ----------------------------------------------------------

test("Connect, details, enable or disable, and Disconnect all work, and are named for their service", withFixture({}, async (fixture) => {
  const { context, page } = await open(fixture);
  await page.getByRole("button", { name: "Connect Notion" }).click();
  const card = page.locator('.ext-card[data-connector-id="notion"]');
  await card.locator('.ext-card__action[data-tone="ok"]').waitFor();
  assert.ok(fixture.state.calls.includes("POST /api/connectors/notion/initiate"));
  assert.equal(await page.getByRole("button", { name: "Connect Notion" }).count(), 0);
  assert.equal(await card.locator(".ext-card__action").getAttribute("data-state"), "success", "success: the card's action says it worked");
  assert.match(await card.innerText(), /Connected/);

  await page.getByRole("button", { name: "Notion details" }).click();
  const sheet = page.getByRole("dialog", { name: "Notion" });
  await sheet.waitFor();
  const toggle = sheet.getByRole("switch", { name: "Use Notion in chat" });
  assert.equal(await toggle.isChecked(), true);
  await sheet.locator("label.ui-switch", { has: page.getByRole("switch", { name: "Use Notion in chat" }) }).click();
  await page.waitForFunction(() => !document.querySelector('[aria-label="Use Notion in chat"]')?.checked);
  assert.ok(fixture.state.calls.includes("PATCH /api/connectors/notion"));
  assert.deepEqual(fixture.state.bodies.at(-1), { enabled: false });

  page.once("dialog", (dialog) => { assert.match(dialog.message(), /^Disconnect Notion\?/); dialog.accept(); });
  await sheet.getByRole("button", { name: "Disconnect Notion" }).click();
  await sheet.getByRole("button", { name: "Connect Notion" }).waitFor();
  assert.ok(fixture.state.calls.includes("POST /api/connectors/notion/disconnect"));
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });

  // A refused confirmation changes nothing.
  await page.getByRole("button", { name: "Google Drive details" }).click();
  page.once("dialog", (dialog) => dialog.dismiss());
  const before = fixture.state.calls.length;
  await page.getByRole("dialog", { name: "Google Drive" }).getByRole("button", { name: "Disconnect Google Drive" }).click();
  await page.waitForTimeout(300);
  assert.equal(fixture.state.calls.length, before);
  await page.keyboard.press("Escape");

  // The built-in services have no Disconnect and no switch.
  await page.getByRole("button", { name: "Weather details" }).click();
  const weather = page.getByRole("dialog", { name: "Weather" });
  await weather.waitFor();
  assert.equal(await weather.getByRole("button", { name: "Disconnect Weather" }).count(), 0);
  assert.equal(await weather.getByRole("switch", { name: "Use Weather in chat" }).count(), 0);
  await context.close();
}));

test("a failed Connect says so in words, marks the button, and can be tried again", withFixture({ initiate: "error" }, async (fixture) => {
  const { context, page } = await open(fixture);
  const connect = page.getByRole("button", { name: "Connect GitHub" });
  await connect.click();
  const alert = page.getByRole("alert");
  await alert.waitFor();
  assert.match(await alert.innerText(), /could not start authorization/i);
  assert.equal(await connect.getAttribute("data-state"), "error");
  assert.equal(await connect.isEnabled(), true, "and it can be tried again");
  assert.equal(await page.locator('.ext-card[data-connector-id="github"] .ext-card__action[data-tone="ok"]').count(), 0, "nothing was connected");
  await context.close();
}));

// ---- Skills --------------------------------------------------------------------------------------------

const installedSkills = async (page) => { await skillsTab(page); await page.getByRole("button", { name: /^Installed/ }).click(); };

test("an empty skill library has no count, one primary action, and plain sentences instead of a dashed box", withFixture({ skills: [] }, async (fixture) => {
  const { context, page } = await open(fixture);
  assert.equal((await page.getByRole("tab", { name: "Skills" }).innerText()).trim(), "Skills", "the tab is a word, not a word and a zero");
  await installedSkills(page);
  assert.equal((await page.getByRole("button", { name: /^Installed/ }).innerText()).trim(), "Installed", "no zero on the switch either");
  const empty = page.locator('#ext-panel [data-empty="skills"]');
  const sentences = await empty.locator(".ext-empty__body p").allInnerTexts();
  assert.equal(sentences.length, 3);
  assert.match(sentences.join(" "), /type @ or \//);
  assert.doesNotMatch((await empty.innerText()).replace(/\s+/g, " "), /\b0\b/, "no zero");
  assert.equal(await page.locator(".ext-btn--primary").count(), 1, "one primary action on the screen");
  assert.equal(await empty.getByRole("button", { name: "Create skill" }).count(), 1);
  const dashed = await page.locator("#ext-panel").evaluate((root) => [root, ...root.querySelectorAll("*")].filter((el) => ["Top", "Right", "Bottom", "Left"].some((side) => getComputedStyle(el)[`border${side}Style`] === "dashed")).length);
  assert.equal(dashed, 0, "no dashed box");
  await empty.getByRole("button", { name: "Browse templates" }).click();
  assert.equal(await page.locator("#ext-panel .ext-card--skill").count(), 10, "the ten templates");
  assert.equal(await page.locator(".ext-card__facts, .ext-card__account").count(), 0);
  await page.getByRole("button", { name: "Review Action tracker" }).click();
  assert.match(await page.locator(".ext-editor__provenance").innerText(), /Local action/);
  await context.close();
}));

test("installed skills: one dense list, an off skill says so, actions still work, and search filters it", withFixture({ skills: sampleSkills() }, async (fixture) => {
  const { context, page } = await open(fixture);
  await installedSkills(page);
  assert.match((await page.getByRole("button", { name: /^Installed/ }).innerText()).replace(/\s+/g, " "), /^Installed 3$/);
  assert.equal(await page.locator("#ext-panel .ext-item--skill").count(), 3);
  const item = (name) => page.locator(".ext-item--skill", { has: page.getByRole("button", { name: `${name} details`, exact: true }) });
  assert.equal(await item("Meeting notes").locator(".ext-state", { hasText: "Off" }).count(), 1, "an off skill is marked, with a word");
  assert.equal(await item("Weekly brief").locator(".ext-state").count(), 0, "an on skill carries no mark");
  assert.equal(await item("Weekly brief").locator(".ext-item__meta").isVisible(), false);
  assert.equal(await item("Weekly brief").getByRole("switch").count(), 0);
  // Turning a skill off from its menu, and on from its switch, both reach the server.
  await page.getByRole("button", { name: "More actions for Weekly brief" }).click();
  assert.equal(await page.getByRole("menuitem", { name: "Use in chat" }).isDisabled(), false);
  await page.getByRole("menuitem", { name: "Turn off" }).click();
  await item("Weekly brief").locator(".ext-state", { hasText: "Off" }).waitFor();
  assert.equal(fixture.state.skills.find((s) => s.id === "skill_brief").enabled, false);
  await page.getByRole("button", { name: "Weekly brief details" }).click();
  assert.equal(await item("Weekly brief").locator(".ext-item__meta").isVisible(), true);
  const switchMetrics = await item("Weekly brief").locator(".ui-switch__track").evaluate((track) => ({
    width: Math.round(track.getBoundingClientRect().width),
    height: Math.round(track.getBoundingClientRect().height),
    borderWidth: getComputedStyle(track).borderWidth,
  }));
  assert.ok(switchMetrics.width >= switchMetrics.height * 1.6, "the shared switch track stays wider than its thumb height");
  assert.equal(switchMetrics.borderWidth, "0px", "the shared switch has no heavy outline");
  const edit = page.getByRole("button", { name: "Edit Weekly brief" });
  assert.equal(await edit.getAttribute("class").then((name) => name.includes("ext-btn--quiet")), true, "Edit is a quiet secondary action");
  assert.ok(await edit.evaluate((button) => button.getBoundingClientRect().height >= 44), "the Edit target stays touch friendly");
  // A person presses the drawn switch, which is the input's label.
  await page.locator("label.ui-switch", { has: page.getByRole("switch", { name: "Weekly brief on" }) }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Weekly brief on"]')?.checked);
  assert.equal(fixture.state.skills.find((s) => s.id === "skill_brief").enabled, true);
  await page.getByRole("button", { name: "More actions for Meeting notes" }).click();
  // The last menu may still be fading out, so ask this skill's own menu.
  const notesMenu = page.getByRole("menu", { name: "Actions for Meeting notes" });
  await notesMenu.waitFor();
  assert.equal(await notesMenu.getByRole("menuitem", { name: "Use in chat" }).isDisabled(), true, "an off skill cannot be used in chat");
  await page.keyboard.press("Escape");
  await page.getByRole("searchbox", { name: "Search skills" }).fill("review");
  assert.equal(await page.locator("#ext-panel .ext-item--skill").count(), 1);
  await context.close();
}));

test("there is one filled accent button on a screen: Add custom", withFixture({ skills: sampleSkills() }, async (fixture) => {
  const { context, page } = await open(fixture);
  const filled = () => page.evaluate(`(() => { ${COLOUR}
    const accent = token("--color-accent");
    return [...document.querySelectorAll(".extensions-page button, .extensions-page a")].filter((el) => { const c = rgba(getComputedStyle(el).backgroundColor); return c.a > 0.9 && Math.abs(c.r - accent.r) + Math.abs(c.g - accent.g) + Math.abs(c.b - accent.b) < 6; }).map((el) => el.getAttribute("aria-label") || el.textContent.trim());
  })()`);
  assert.deepEqual(await filled(), ["Add custom"], "connectors: Connect is a quiet outline");
  await page.getByRole("button", { name: /^Connected/ }).click();
  assert.deepEqual(await filled(), ["Add custom"], "connected apps");
  await installedSkills(page);
  assert.deepEqual(await filled(), ["Add custom"], "skills");
  await context.close();
}));

// ---- The eight states --------------------------------------------------------------------------------------

const snapshot = (locator) => locator.evaluate((el) => {
  const s = getComputedStyle(el); const before = getComputedStyle(el, "::before");
  return { outlineStyle: s.outlineStyle, outlineWidth: parseFloat(s.outlineWidth), outlineColor: s.outlineColor, transform: s.transform, cursor: s.cursor, veil: Number(before.opacity), background: s.backgroundColor, focusVisible: el.matches(":focus-visible"), busy: el.getAttribute("aria-busy"), state: el.getAttribute("data-state"), disabled: el.disabled === true };
});
const ringAndPress = async (page, control, label) => {
  await page.mouse.move(0, 0);
  await page.keyboard.press("Shift");
  await control.focus();
  const focus = await snapshot(control);
  assert.equal(focus.focusVisible, true, `${label}: focus-visible`);
  assert.equal(focus.outlineStyle, "solid", `${label}: a solid ring`);
  assert.ok(focus.outlineWidth >= 2, `${label}: at least 2px (is ${focus.outlineWidth})`);
  const box = await control.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(250); // let the press transition finish
  const active = await snapshot(control);
  assert.ok(Number(active.transform.match(/matrix\(([^,]+)/)?.[1]) < 1, `${label}: active presses in (${active.transform})`);
  await page.mouse.move(0, 0);
  await page.mouse.up();
};

test("buttons have all eight states: rest, hover, focus, active, disabled, loading, error, success", withFixture({ skills: sampleSkills() }, async (fixture) => {
  const { context, page } = await open(fixture, { reducedMotion: "no-preference" });
  // The card's Connect.
  const connect = page.getByRole("button", { name: "Connect Dropbox" });
  const rest = await snapshot(connect);
  assert.ok(rest.outlineStyle === "none" || rest.outlineWidth === 0, "rest: no ring until focused");
  assert.equal(rest.focusVisible, false);
  await connect.hover();
  assert.notEqual((await snapshot(connect)).background, rest.background, "hover: it fills");
  await ringAndPress(page, connect, "Connect");
  assert.equal(fixture.state.calls.some((c) => c.endsWith("/initiate")), false, "releasing off the button does not click it");
  // A row button (Reconnect, in Connected).
  await page.getByRole("button", { name: /^Connected/ }).click();
  const reconnect = page.getByRole("button", { name: "Reconnect" });
  assert.equal((await snapshot(reconnect)).veil, 0, "rest: no overlay");
  await reconnect.hover();
  await page.waitForTimeout(250); // the overlay fades in over the motion token
  assert.ok((await snapshot(reconnect)).veil > 0, "hover: an overlay fades in");
  await ringAndPress(page, reconnect, "Reconnect");
  // Disabled says so.
  await page.getByRole("button", { name: "Discover" }).click();
  await page.getByRole("button", { name: "Slack details" }).click();
  const setup = page.getByRole("button", { name: "Slack requires owner setup" });
  const disabled = await snapshot(setup);
  assert.equal(disabled.disabled, true);
  assert.equal(disabled.cursor, "not-allowed", "disabled: says so");
  await page.keyboard.press("Escape");
  // The category filter: a ring, and a chosen filter is marked.
  const filter = page.getByRole("combobox", { name: "Category" });
  await page.keyboard.press("Shift");
  await filter.focus();
  const filterFocus = await snapshot(filter);
  assert.equal(filterFocus.outlineStyle, "solid");
  assert.ok(filterFocus.outlineWidth >= 2);
  await filter.selectOption("Developer");
  assert.equal(await filter.getAttribute("data-state"), "success", "success: a chosen filter is marked");
  // Skill actions.
  await installedSkills(page);
  const edit = page.getByRole("button", { name: "Weekly brief details" });
  await page.keyboard.press("Shift");
  await edit.focus();
  // A row opens from its name, and the whole row carries the ring.
  assert.equal(await edit.evaluate((el) => el.matches(":focus-visible")), true);
  assert.equal(await page.locator(".ext-item--skill", { has: edit }).evaluate((row) => getComputedStyle(row).outlineStyle), "solid");
  await context.close();
}));

test("loading and success are shown on the card itself", withFixture({}, async (fixture) => {
  const { context, page } = await open(fixture, { reducedMotion: "no-preference" });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/connectors/zoom/initiate", async (route) => { await gate; await route.continue(); });
  await page.getByRole("button", { name: "Connect Zoom" }).click();
  const busy = page.getByRole("status", { name: "Connecting Zoom" });
  await busy.waitFor();
  assert.ok(await busy.locator(".ext-spin").count(), "loading: a spinner, named for what it is doing");
  assert.equal(await page.getByRole("button", { name: "Connect Zoom" }).count(), 0, "and it cannot be pressed twice");
  release();
  const done = page.locator('.ext-card[data-connector-id="zoom"] .ext-card__action[data-state="success"]');
  await done.waitFor();
  assert.match(await done.innerText(), /Connected/, "success: the action says so");
  await context.close();
}));

test("under reduced motion nothing on the page is animating while a Connect is pending", withFixture({}, async (fixture) => {
  const { context, page } = await open(fixture, { reducedMotion: "reduce" });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/connectors/zoom/initiate", async (route) => { await gate; await route.continue(); });
  await page.getByRole("button", { name: "Connect Zoom" }).click();
  await page.getByRole("status", { name: "Connecting Zoom" }).waitFor();
  await page.waitForTimeout(150);
  const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && (a.effect?.target?.closest?.(".extensions-page") ?? null)).map((a) => a.animationName || a.transitionProperty));
  assert.deepEqual(running, [], "no spinner turns, no transition runs");
  release();
  await context.close();
}));

test("the page animates only transform and opacity, and never uses transition: all", withFixture({ skills: sampleSkills() }, async (fixture) => {
  const { context, page } = await open(fixture, { reducedMotion: "no-preference" });
  for (const tab of ["connectors", "skills"]) {
    if (tab === "skills") await installedSkills(page);
    const props = await page.evaluate(() => {
      const found = new Set();
      for (const el of document.querySelectorAll(".extensions-page *, .extensions-page *::before, .extensions-page *::after")) {
        const s = getComputedStyle(el);
        const durations = s.transitionDuration.split(",");
        s.transitionProperty.split(",").forEach((p, i) => { if (parseFloat(durations[i % durations.length]) === 0) return; found.add(p.trim()); });
      }
      return [...found];
    });
    for (const prop of props) assert.ok(["transform", "opacity"].includes(prop), `${tab}: a transition runs on "${prop}"`);
  }
  await context.close();
}));

// ---- Layout --------------------------------------------------------------------------------------------

for (const width of [320, 375, 414, 768]) {
  test(`no sideways scroll at ${width}px, on either tab, in both skies`, withFixture({ skills: sampleSkills() }, async (fixture) => {
    for (const sky of SKIES) {
      const { context, page } = await open(fixture, { sky, width, height: 800 });
      const measure = () => page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, view: innerWidth, html: getComputedStyle(document.documentElement).overflowX, bodyX: getComputedStyle(document.body).overflowX }));
      const poking = () => page.evaluate(() => [...document.querySelectorAll(".extensions-page *, .ext-sheet *")].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 0.5 || r.left < -0.5) && !el.closest(".sr-only"); }).map((el) => `${el.tagName}.${el.className}`).slice(0, 5));
      let m = await measure();
      assert.ok(m.doc <= m.view && m.body <= m.view, `${sky} connectors: ${JSON.stringify(m)}`);
      assert.equal(m.html, "clip"); assert.equal(m.bodyX, "clip");
      assert.deepEqual(await poking(), [], `${sky} connectors: nothing is wider than the screen`);
      await page.getByRole("button", { name: "Gmail details" }).click();
      await page.getByRole("dialog", { name: "Gmail" }).waitFor();
      m = await measure();
      assert.ok(m.doc <= m.view, `${sky} with the details open: ${JSON.stringify(m)}`);
      assert.deepEqual(await poking(), [], `${sky} details: nothing is wider than the screen`);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: /^Connected/ }).click();
      const warning = page.locator('.ext-item[data-connector-id="gmail"] .ext-state');
      assert.equal(await warning.innerText(), "Needs permissions");
      assert.ok(await warning.evaluate(el => el.getBoundingClientRect().right <= el.closest(".ext-item__body").getBoundingClientRect().right + 1));
      await installedSkills(page);
      m = await measure();
      assert.ok(m.doc <= m.view && m.body <= m.view, `${sky} skills: ${JSON.stringify(m)}`);
      assert.deepEqual(await poking(), [], `${sky} skills: nothing is wider than the screen`);
      await context.close();
    }
  }));
}

// A target may be drawn smaller than 44px when its hit area reaches 44px (a ::before or a stretched card link); this measures
// what a finger can actually press: the 44px square around the control's centre must land on the control.
const AUDIT_TARGETS = `(() => {
  const issues = [];
  // With the details sheet open, only the sheet is in reach: the page behind it is covered.
  const sheet = document.querySelector(".ext-sheet");
  const scope = sheet ? [sheet] : [...document.querySelectorAll(".extensions-page")];
  const controls = scope.flatMap((root) => [...root.querySelectorAll("button, select, input[type=search], input[role=switch], [role=tab]")]).filter((el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && !el.closest(".sr-only"); });
  // A switch is pressed through its drawn label; a row's name link stretches over its whole row.
  const target = (el) => el.matches("input[role=switch]") ? el.closest(".ui-switch") || el : el.matches(".ext-card__open, .ext-item__open") ? el.closest(".ext-card, .ext-item") || el : el;
  const hits = (el, x, y) => { const at = document.elementFromPoint(x, y); return at && (at === target(el) || target(el).contains(at) || at.contains(target(el)) && at.matches("label")); };
  const stretched = (el) => el.matches(".ext-card__open, .ext-item__open");
  for (const el of controls) {
    const r = target(el).getBoundingClientRect(); const name = el.getAttribute("aria-label") || el.textContent.trim().slice(0, 24);
    if (r.top < 0 || r.bottom > innerHeight) continue;
    const cx = r.left + r.width / 2; const cy = r.top + r.height / 2;
    if (r.height < 43.5 && !(hits(el, cx, cy - 21.5) && hits(el, cx, cy + 21.5))) issues.push(name + ": " + Math.round(r.height) + "px tall to a finger");
    if (r.width < 43.5 && !(hits(el, cx - 21.5, cy) && hits(el, cx + 21.5, cy))) issues.push(name + ": " + Math.round(r.width) + "px wide to a finger");
    if (el.matches("button") && !el.matches(".ext-card__open, .ext-item__open")) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) { if (!n.nodeValue.trim()) continue; const range = document.createRange(); range.selectNodeContents(n); const lines = new Set([...range.getClientRects()].map((q) => Math.round(q.top))); if (lines.size > 1) issues.push(name + ": wraps onto " + lines.size + " lines"); }
    }
  }
  for (let i = 0; i < controls.length; i += 1) for (let j = i + 1; j < controls.length; j += 1) {
    const [p, q] = [controls[i], controls[j]];
    if (p.contains(q) || q.contains(p) || stretched(p) || stretched(q)) continue;
    const a = target(p).getBoundingClientRect(); const b = target(q).getBoundingClientRect();
    const dx = Math.max(a.left - b.right, b.left - a.right); const dy = Math.max(a.top - b.bottom, b.top - a.bottom);
    if (dx < 8 - 0.5 && dy < 8 - 0.5) issues.push((p.getAttribute("aria-label") || p.textContent.trim()) + " / " + (q.getAttribute("aria-label") || q.textContent.trim()) + ": " + Math.round(Math.max(dx, dy)) + "px apart");
  }
  return issues;
})()`;

test("every control is at least 44px to a finger with 8px between neighbours, and a button's words stay on one line", withFixture({ skills: sampleSkills() }, async (fixture) => {
  for (const width of [390, 1280]) {
    const { context, page } = await open(fixture, { width, height: 900 });
    assert.deepEqual(await page.evaluate(AUDIT_TARGETS), [], `connectors at ${width}`);
    await page.getByRole("button", { name: /^Connected/ }).click();
    assert.deepEqual(await page.evaluate(AUDIT_TARGETS), [], `connected at ${width}`);
    await page.getByRole("button", { name: "Gmail details" }).click();
    await page.getByRole("dialog", { name: "Gmail" }).waitFor();
    assert.deepEqual(await page.evaluate(AUDIT_TARGETS), [], `details at ${width}`);
    await page.keyboard.press("Escape");
    await installedSkills(page);
    assert.deepEqual(await page.evaluate(AUDIT_TARGETS), [], `skills at ${width}`);
    await context.close();
  }
}));

// ---- Colour --------------------------------------------------------------------------------------------

for (const sky of SKIES) {
  test(`text is at least 4.5:1 and control edges 3:1 in the ${sky} sky, on both tabs`, withFixture({ skills: sampleSkills() }, async (fixture) => {
    const { context, page } = await open(fixture, { sky });
    const check = () => page.evaluate(`(() => { ${COLOUR}
      const audit = ${auditContrast.toString()};
      const roots = [...document.querySelectorAll(".extensions-page, .ext-sheet")];
      const text = audit().filter((f) => roots.some((root) => root.textContent.includes(f.text)));
      const edges = [];
      const need = (name, fg, el, min = 3) => { const r = ratio(over(fg, ground(el)), ground(el)); if (r < min) edges.push(name + ": " + r.toFixed(2) + ":1"); };
      for (const root of roots) for (const el of root.querySelectorAll(".ext-btn:not(.ext-btn--quiet):not(.ext-btn--text):not(.ext-btn--primary):not(.ext-btn--strong):not(:disabled), .ext-search, .ext-select__control, button.ext-card__action:not([data-tone])")) {
        const s = getComputedStyle(el); if (!el.getBoundingClientRect().width) continue;
        need((el.getAttribute("aria-label") || el.className) + " edge", rgba(s.borderTopColor), el.parentElement);
      }
      const primary = document.querySelector(".extensions-page .ext-btn--primary"); if (primary) need("primary fill", rgba(getComputedStyle(primary).backgroundColor), primary.parentElement);
      // A filled button has no drawn edge: its fill is its edge.
      for (const root of roots) for (const el of root.querySelectorAll(".ext-btn--strong:not(:disabled)")) if (el.getBoundingClientRect().width) need((el.getAttribute("aria-label") || el.className) + " fill", rgba(getComputedStyle(el).backgroundColor), el.parentElement);
      need("focus ring", token("--color-focus"), roots[0]);
      return { text, edges };
    })()`);
    let result = await check();
    assert.deepEqual(result.text, [], `${sky} connectors text`);
    assert.deepEqual(result.edges, [], `${sky} connectors controls`);
    await page.getByRole("button", { name: "Gmail details" }).click();
    await page.getByRole("dialog", { name: "Gmail" }).waitFor();
    result = await check();
    assert.deepEqual(result.text, [], `${sky} details text`);
    assert.deepEqual(result.edges, [], `${sky} details controls`);
    await page.keyboard.press("Escape");
    await installedSkills(page);
    result = await check();
    assert.deepEqual(result.text, [], `${sky} skills text`);
    assert.deepEqual(result.edges, [], `${sky} skills controls`);
    await context.close();
  }));
}

test("the focus ring is at least 3:1 against the page in both skies", withFixture({}, async (fixture) => {
  for (const sky of SKIES) {
    const { context, page } = await open(fixture, { sky });
    await page.keyboard.press("Shift");
    await page.getByRole("button", { name: "Connect Dropbox" }).focus();
    const ring = await page.evaluate(`(() => { ${COLOUR}
      const el = document.activeElement; const s = getComputedStyle(el);
      return { width: parseFloat(s.outlineWidth), style: s.outlineStyle, ratio: ratio(rgba(s.outlineColor), ground(el.parentElement)) };
    })()`);
    assert.equal(ring.style, "solid"); assert.ok(ring.width >= 2);
    assert.ok(ring.ratio >= 3, `${sky}: ring ${ring.ratio.toFixed(2)}:1`);
    await context.close();
  }
}));

for (const sky of SKIES) {
  test(`the accent covers at most 3% of the screen, as fills and marks only, in the ${sky} sky`, withFixture({ skills: sampleSkills() }, async (fixture) => {
    const { context, page } = await open(fixture, { sky, width: 1280, height: 900 });
    const budget = () => page.evaluate(`(() => { ${COLOUR}
      const accent = token("--color-accent"); const near = (c) => c.a > 0.5 && Math.abs(c.r - accent.r) + Math.abs(c.g - accent.g) + Math.abs(c.b - accent.b) < 8;
      let area = 0; const smallText = [];
      for (const el of document.querySelectorAll(".extensions-page *")) {
        const s = getComputedStyle(el); const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
        if (near(rgba(s.backgroundColor))) area += Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
        if (near(rgba(s.color)) && [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim())) smallText.push(el.textContent.trim().slice(0, 30));
      }
      return { share: area / (innerWidth * innerHeight), smallText };
    })()`);
    let m = await budget();
    assert.ok(m.share > 0 && m.share <= 0.03, `${sky} connectors: ${(m.share * 100).toFixed(2)}% (one filled button)`);
    assert.deepEqual(m.smallText, [], "the accent is not used for text");
    await installedSkills(page);
    m = await budget();
    assert.ok(m.share > 0 && m.share <= 0.03, `${sky} skills: ${(m.share * 100).toFixed(2)}%`);
    assert.deepEqual(m.smallText, []);
    await context.close();
  }));
}

// ---- Links ---------------------------------------------------------------------------------------------

for (const sky of SKIES) {
  test(`the GeoNames link in Settings > Location takes the theme's link colour in the ${sky} sky`, withFixture({}, async (fixture) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", colorScheme: sky });
    await context.addInitScript(([value]) => { try { localStorage.setItem("vibhavgpt-theme", value); localStorage.setItem("vibhavgpt-theme-chosen", "1"); } catch { /* none */ } }, [sky]);
    const page = await context.newPage();
    await page.goto(`${fixture.url}/app/settings/location`, { waitUntil: "domcontentloaded" });
    await page.locator('a[href*="geonames.org"]').first().waitFor({ timeout: 20000 });
    const m = await page.evaluate(`(() => { ${COLOUR}
      const el = document.querySelector('a[href*="geonames.org"]');
      const c = rgba(getComputedStyle(el).color); const want = token("--color-accent-text");
      return { same: c.r === want.r && c.g === want.g && c.b === want.b, rgb: [c.r, c.g, c.b], ratio: ratio(c, ground(el)), underline: getComputedStyle(el).textDecorationLine };
    })()`);
    assert.equal(m.same, true, `${sky}: link colour is the theme's (${m.rgb})`);
    assert.notDeepEqual(m.rgb, [0, 0, 238], "not the browser's default blue");
    assert.ok(m.ratio >= 4.5, `${sky}: ${m.ratio.toFixed(2)}:1`);
    assert.equal(m.underline, "underline", "and it still looks like a link without colour");
    await context.close();
  }));
}

// ---- Other engines: the structure and the phone width, not the pixels ---------------------------------

for (const [name, engine] of [["Firefox", firefox], ["WebKit", webkit]]) {
  test(`${name}: sections, the category filter and skills work and nothing scrolls sideways at 320px`, withFixture({ skills: sampleSkills() }, async (fixture, t) => {
    let other;
    try { other = await engine.launch({ headless: true, timeout: process.env.CI ? 180000 : 30000 }); }
    catch (error) {
      if (process.env.CI) throw error;
      return t.skip(name + " launch failed: " + error.message.split("\n")[0]);
    }
    try {
      const { context, page } = await open(fixture, { width: 320, height: 800, engine: other });
      assert.equal((await page.locator(".ext-section__title").allInnerTexts()).map((t) => t.trim()).at(-1), "Planned");
      await page.getByRole("combobox", { name: "Category" }).selectOption("Developer");
      assert.deepEqual(await cardNames(page), ["GitHub", "GitLab"]);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await installedSkills(page);
      assert.equal(await page.locator("#ext-panel .ext-item--skill").count(), 3);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await context.close();
    } finally { await other.close(); }
  }));
}

for (const sky of SKIES) {
  test(`Settings connector labels meet 4.5:1 contrast in ${sky} mode`, withFixture({}, async (fixture) => {
    const context = await browser.newContext({ reducedMotion: "reduce", colorScheme: "dark" });
    try {
      if (sky === "dark") await context.addInitScript(() => {
        localStorage.setItem("vibhavgpt-theme", "dark");
        localStorage.setItem("vibhavgpt-theme-chosen", "1");
      });
      const page = await context.newPage();
      await page.goto(fixture.url + "/app/settings/connectors");
      await page.locator(".connector-row__account").first().waitFor();
      assert.equal(await page.locator("html").getAttribute("data-theme"), sky);
      const ratios = await page.evaluate(`(() => { ${COLOUR}
        return [".status-badge--available", ".status-badge--connected", ".status-badge--warning", ".connector-row__notice", ".connector-row__account"].map(selector => {
          const el = document.querySelector(".connector-row " + selector);
          const bg = ground(el);
          return [selector, ratio(over(rgba(getComputedStyle(el).color), bg), bg)];
        });
      })()`);
      for (const [selector, value] of ratios) assert.ok(value >= 4.5, `${selector} contrast was ${value.toFixed(2)}:1`);
    } finally { await context.close(); }
  }));
}
