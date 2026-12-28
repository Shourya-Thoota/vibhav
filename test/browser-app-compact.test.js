import { usagePayload } from "./support/usage-fixture.js";
import { usageCounters } from "../frontend/src/usage-counters.js";
import test, { describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, webkit, firefox } from "@playwright/test";
import { serve } from "../scripts/design-capture.mjs";

// The app at its smaller size, with Study's tools as chips, Writing tools in place, compact menus, calmer Settings and the new
// Usage page, in three engines. Served from frontend/dist with the design fixtures (a fictitious account).
function browserPath() {
  const local = process.env.LOCALAPPDATA ?? "";
  return [process.env.BROWSER_PATH, "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe", path.join(local, "Google", "Chrome", "Application", "chrome.exe"), "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((candidate) => candidate && fs.existsSync(candidate));
}
const ENGINES = [
  ["Chromium", () => chromium.launch({ headless: true, executablePath: browserPath() })],
  ["WebKit", () => webkit.launch({ headless: true })],
  ["Firefox", () => firefox.launch({ headless: true, timeout: process.env.CI ? 180000 : 30000 })],
];
const built = fs.existsSync(path.resolve("frontend/dist/index.html"));
const near = (value, want, tolerance, label) => assert.ok(Math.abs(value - want) <= tolerance, `${label}: ${value} is not within ${tolerance} of ${want}`);

for (const [engine, launch] of ENGINES) describe(`The compact app in ${engine}`, { concurrency: false, timeout: 400000, skip: !built && "frontend/dist is not built" }, () => {
  let server; let base; let browser; let launchError = null;
  before(async () => {
    server = serve({ signedIn: true, emptyLibrary: false, tier:"pro" });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await launch().catch((error) => { if (process.env.CI) throw error; launchError = error; return null; });
  });
  after(async () => { await browser?.close(); server?.close(); });
  const skip = (t) => { if (!browser) { t.skip(`${engine} is not installed: ${launchError?.message.split("\n")[0]}`); return true; } return false; };

  async function open({ route, width = 1920, height = 1080, theme = "light", reducedMotion = "no-preference", wait = ".opening__title" }) {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion });
    await context.addInitScript((sky) => { try { localStorage.setItem("vibhavgpt-theme", sky); localStorage.setItem("vibhavgpt-theme-chosen", "1"); } catch {} }, theme);
    // WebKit hides the real core count (it says 4 on the 2-core CI runner), so there the app's own low-power rule never applied and the contour
    // background was drawn in software at about 3 frames a second, slowing every click. Chromium and Firefox report the truth; make WebKit do so too.
    await context.addInitScript((cores) => Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { get: () => cores, configurable: true }), os.availableParallelism());
    const page = await context.newPage();
    const problems = []; const requests = [];
    page.on("request", (request) => requests.push({ method: request.method(), url: request.url() }));
    page.on("pageerror", (error) => problems.push(`pageerror: ${error.message.slice(0, 140)}`));
    page.on("console", (message) => { if (message.type() === "error" && !/401|Failed to load resource|interactive-widget|frame-ancestors|Refused to frame|net::ERR|Unable to post message to https:\/\/widgets\.cleverhumanizer\.ai/.test(message.text())) problems.push(`console: ${message.text().slice(0, 140)}`); });
    if (route === "/app/usage") await page.route("**/api/usage", route=>route.fulfill({json:usagePayload({tier:"plus",spentCredits:3,flex:1250,imagesUsed:12,documentsUsed:6})}));
    page.setDefaultTimeout(5500);
    await page.goto(`${base}${route}`, { waitUntil: "networkidle" });
    // A quiet network can precede the signed-in React tree on a busy runner.
    // Separate fixture startup from the existing 5.5 s greeting and interaction checks.
    if (route === "/app/chat" || route === "/app/study") {
      await page.locator(".workspace .composer__input").waitFor({ state: "visible", timeout: 20000 });
    }
    await page.locator(wait).first().waitFor();
    await page.waitForTimeout(700);
    return { context, page, problems, requests };
  }

  test("there is no web search switch on desktop or mobile, and a message sends no search flags", async t => {
    if (skip(t)) return;
    for (const width of [1280, 390]) {
      const { context, page } = await open({route:"/app/chat", width, height:850});
      try {
        const add = page.getByRole("button", {name:"Add to message", exact:true});
        await add.click();
        await page.waitForTimeout(300);
        assert.equal(await page.getByText(/Automatic web search/).count(), 0);
        assert.equal(await page.getByRole(width === 390 ? "button" : "menuitemcheckbox", {name:/web search/i}).count(), 0);
        await page.keyboard.press("Escape");
        const composer = page.locator(".workspace .composer__input");
        await composer.fill("Who is the current CEO of Apple?");
        const sent = page.waitForRequest(req=>new URL(req.url()).pathname === "/api/chat/stream" && req.method() === "POST");
        await composer.press("Enter");
        const body = (await sent).postDataJSON();
        assert.equal("automaticWebSearch" in body, false);
        assert.equal("webSearch" in body, false);
      } finally {
        await context.close();
      }
    }
  });

  test("size: body text is 14px, the sidebar and greeting are the smaller sizes at 1920, 1536 and 1366, and a phone is untouched", async (t) => {
    if (skip(t)) return;
    // The redesigned sidebar (nav.css) is 268px from 1600px up and 256px below it.
    for (const [width, height, sidebar] of [[1920, 1080, 268], [1536, 864, 256], [1366, 768, 256]]) {
      const { context, page, problems } = await open({ route: "/app/chat", width, height });
      const m = await page.evaluate(() => ({ root: getComputedStyle(document.documentElement).fontSize, body: getComputedStyle(document.body).fontSize, sidebar: document.querySelector(".sidebar").getBoundingClientRect().width, title: parseFloat(getComputedStyle(document.querySelector(".opening__title")).fontSize), composer: (({ width: w, height: h }) => ({ w, h }))(document.querySelector(".composer").getBoundingClientRect()), overflow: document.documentElement.scrollWidth - innerWidth, sidebarText: parseFloat(getComputedStyle(document.querySelector(".sidebar .sb-row__label, .sidebar__link")).fontSize) }));
      assert.equal(m.root, "14px", `${width}px: 1rem is 14px`);
      assert.equal(m.body, "14px", `${width}px: body text is 14px`);
      near(m.sidebar, sidebar, 1, `${width}px: the sidebar`);
      near(m.title, 41.5, 0.6, `${width}px: the greeting`);
      near(m.composer.w, 693, 2, `${width}px: the composer's width`); assert.ok(m.composer.h >= 67 && m.composer.h <= 72, `${width}px: and height (${m.composer.h}px; compact 67–72px envelope)`);
      near(m.sidebarText, 14, 0.2, `${width}px: sidebar rows are 14px text`);
      assert.equal(m.overflow, 0, `${width}px: no horizontal overflow`);
      assert.deepEqual(problems, []);
      await context.close();
    }
    { const { context, page } = await open({ route: "/app/chat", width: 390, height: 844 });
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), "16px", "a phone keeps its sizes: they are set for touch");
      await context.close(); }
    { const { context, page } = await open({ route: "/pricing", width: 1920, height: 1080, wait: "h1" });
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), "16px", "pages outside the app (Pricing, sign-in) are not scaled");
      await context.close(); }
  });

  test("the gradient follows the selected accent in both themes, from the shared tokens", async (t) => {
    if (skip(t)) return;
    for (const theme of ["light", "dark"]) {
      const { context, page } = await open({ route: "/app/chat", theme });
      const seen = {};
      for (const accent of ["cerulean", "nebula", "pine", "ember", "amber"]) {
        await page.evaluate((id) => document.documentElement.setAttribute("data-accent", id), accent);
        const m = await page.evaluate(() => ({
          token: getComputedStyle(document.querySelector(".workspace")).getPropertyValue("--ref-glow-stops"),
          painted: [null,"::before"].map(p=>getComputedStyle(document.querySelector(".workspace__main"),p).backgroundImage).join(" "),
          calm: getComputedStyle(document.documentElement).getPropertyValue("--page-wash-calm"),
        }));
        assert.match(m.token, /color-mix\(in srgb,/, `${theme} ${accent}: the wash is a mix of the accent into the sky`);
        assert.doesNotMatch(m.token, /rgb\(138 104 245|rgb\(150 112 255|#0a061c|#faf8ff/, `${theme} ${accent}: no fixed violet is left in the wash`);
        assert.match(m.painted, /radial-gradient/, `${theme} ${accent}: the wash is painted`);
        seen[accent] = m.painted;
      }
      assert.equal(new Set(Object.values(seen)).size, 5, `${theme}: each accent paints a different gradient`);
      await context.close();
    }
  });

  test("Chat's home has the greeting, the composer and the switcher, and no suggestion rows", async (t) => {
    if (skip(t)) return;
    const { context, page, problems } = await open({ route: "/app/chat" });
    assert.equal(await page.locator(".chat-starters, .chat-starters button").count(), 0, "no suggestion rows");
    for (const selector of [".opening__title", ".composer", ".start-below [role=tablist]"]) assert.equal(await page.locator(selector).first().isVisible(), true, selector);
    assert.deepEqual(await page.locator(".start-below [role=tab]").allTextContents(), ["Chat", "Study"], "under the composer: Chat | Study");
    assert.deepEqual(await page.locator(".mode-tabs-bar [role=tab]").allTextContents(), ["Chat", "Image", "Build"], "Study remains below the composer");
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("Study's tools are one row of chips at every desktop size, wrap on a phone and never stack in a column", async (t) => {
    if (skip(t)) return;
    for (const [width, height] of [[1920, 1080], [1536, 864], [1366, 768]]) {
      const { context, page } = await open({ route: "/app/study", width, height });
      const chips = await page.locator(".study-starters .btn").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { text: e.textContent.trim(), x: r.left, y: r.top, right: r.right, h: r.height }; }));
      assert.deepEqual(chips.map((c) => c.text), ["Explain a topic", "Flashcards", "Quiz me", "Summary", "Study plan", "Writing tools"]);
      assert.ok(chips.every((c) => Math.abs(c.y - chips[0].y) <= 2), `${width}px: all six on one row`);
      assert.ok(chips.every((c, i) => i === 0 || c.x > chips[i - 1].right - 1), `${width}px: left to right`);
      assert.ok(chips.every((c) => c.x >= 0 && c.right <= width), `${width}px: all on screen`);
      near(chips[0].h, 34, 1, `${width}px: compact`);
      await context.close();
    }
    const { context, page } = await open({ route: "/app/study", width: 390, height: 844 });
    const chips = await page.locator(".study-starters .btn").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: Math.round(r.top), right: r.right, h: r.height }; }));
    assert.equal(chips.length, 6);
    assert.ok(new Set(chips.map((c) => c.y)).size >= 2, "wraps onto more than one row on a phone");
    assert.ok(Math.abs(chips[0].y - chips[1].y) <= 2, "and is not a column: the first two sit side by side");
    assert.ok(chips.every((c) => c.x >= 0 && c.right <= 390 && c.h >= 40), "inside the screen, each a 40px touch target");
    await context.close();
  });

  test("a Study tool works in place; Writing tools opens in place, with no reload and no sidebar item, and Back closes just the panel", async (t) => {
    if (skip(t)) return;
    const { context, page, problems } = await open({ route: "/app/study" });
    await page.evaluate(() => { window.__sameDocument = "yes"; });
    const path = await page.evaluate(() => location.pathname + location.search);
    assert.equal(await page.locator(".sidebar").getByText("Writing Tools").count(), 0, "no Writing Tools item in the sidebar");
    // A tool fills the box and sends nothing.
    await page.locator(".study-starters .btn", { hasText: "Quiz me" }).click();
    assert.equal(await page.locator(".composer__input").inputValue(), "Quiz me");
    // Type something of our own, then open the tools.
    await page.locator(".composer__input").fill("half-typed message");
    const before = await page.evaluate(() => history.length);
    await page.locator(".study-starters__tool").click();
    await page.locator(".writing-tools-inline").waitFor();
    assert.equal(await page.locator(".writing-tools-inline h2").textContent(), "AI Detector");
    assert.equal(await page.locator(".study-starters__tool").getAttribute("aria-expanded"), "true");
    assert.equal(await page.evaluate(() => location.pathname + location.search), path, "the address did not change: no separate page");
    assert.equal(await page.evaluate(() => window.__sameDocument), "yes", "no reload");
    assert.equal(await page.evaluate(() => history.length), before + 1, "one history entry");
    assert.equal(await page.locator(".composer__input").inputValue(), "half-typed message", "the message is still there");
    assert.equal(await page.locator(".study-starters .btn").count(), 6, "the chips are still there");
    // Back closes the panel and nothing else.
    await page.goBack();
    await page.locator(".writing-tools-inline").waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.__sameDocument), "yes", "Back did not leave Study");
    assert.equal(await page.evaluate(() => location.pathname + location.search), path);
    assert.equal(await page.locator(".composer__input").inputValue(), "half-typed message", "Back rebuilt nothing: the half-typed message is still there");
    assert.equal(await page.locator(".study-starters__tool").getAttribute("aria-expanded"), "false");
    // The panel's own Close button does the same, and the chip toggles it.
    await page.locator(".study-starters__tool").click();
    await page.locator(".writing-tools-inline").waitFor();
    await page.locator(".writing-tools__back").click();
    await page.locator(".writing-tools-inline").waitFor({ state: "detached" });
    await page.locator(".study-starters__tool").click();
    await page.locator(".writing-tools-inline").waitFor();
    await page.locator(".study-starters__tool").click();
    await page.locator(".writing-tools-inline").waitFor({ state: "detached" });
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("the + menu: compact rows show descriptions, dividers, and Response style is keyboard operable", async (t) => {
    if (skip(t)) return;
    const { context, page, problems, requests } = await open({ route: "/app/chat" });
    await page.locator(".composer__add-trigger").click();
    const menu = page.locator(".ui-menu__panel");
    await menu.waitFor();
    const rows = await menu.locator("> .ui-menu__item, > .ui-menu__sub > .ui-menu__item").evaluateAll((els) => els.map((e) => ({ name: e.querySelector(".ui-menu__name").textContent.trim(), description: e.querySelector(".ui-menu__description")?.textContent.trim(), h: e.getBoundingClientRect().height, sub: e.getAttribute("aria-haspopup") })));
    assert.deepEqual(rows.map(r=>r.name),["Photos","Files","Response style"]);
    assert.match(rows.find(r=>r.name==="Photos").description,/Images from your device/);
    assert.match(rows.find(r=>r.name==="Files").description,/PDF, Word/);
    assert.equal(await menu.getByText(/web search/i).count(),0,"search needs no switch");
    for (const row of rows) assert.ok(row.h >= 36 && row.h <= 56,row.name+" "+row.h);
    const step=menu.locator('[data-view="style"]');
    await step.focus();
    await page.keyboard.press("Enter");
    const back = menu.getByRole("menuitem",{name:"Back from Response style"});
    await back.waitFor();
    await page.waitForFunction(()=>document.activeElement?.classList.contains("composer-add-menu__back"));
    assert.deepEqual(await menu.locator(".ui-menu__name").allTextContents(),["Response style","Balanced","Concise","Detailed","Learning","Custom"]);
    assert.match(await menu.innerText(),/Concise/);
    await page.keyboard.press("Enter");
    await page.waitForFunction(()=>document.activeElement?.dataset.view==="style");
    await page.keyboard.press("Escape");
    await menu.waitFor({state:"detached"});
    await page.locator(".composer__add-trigger").click();
    await step.click();
    await menu.getByText("Detailed",{exact:true}).click();
    await menu.waitFor({state:"detached"});
    assert.ok(requests.some(r=>r.method==="PATCH" && r.url.includes("/api/profile")));
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("Study's + menu includes the library and opens Writing tools in place, and no Response mode", async (t) => {
    if (skip(t)) return;
    const { context, page } = await open({ route: "/app/study" });
    await page.locator(".composer__add-trigger").click();
    const menu = page.locator(".ui-menu__panel");
    await menu.waitFor();
    assert.deepEqual(await menu.locator("[role^=menuitem] .ui-menu__name").allTextContents(), ["Photos", "Files", "Study library", "Writing tools"]);
    assert.equal(await menu.locator("> [role=separator]").count(), 1, "one divider, after attachments and before the tool controls");
    assert.notEqual(await menu.locator("> :last-child").getAttribute("role"), "separator", "and none dangling at the end, where Response mode would have been");
    await menu.getByText("Writing tools").click();
    await menu.getByText("AI Detector").click();
    await page.locator(".writing-tools-inline").waitFor();
    assert.equal(await page.locator(".writing-tools-inline iframe").count(), 1);
    await context.close();
  });

  test("the current model and thinking pickers are keyboard operable with accessible descriptions", async (t) => {
    if (skip(t)) return;
    const { context, page, problems, requests } = await open({ route: "/app/chat" });
    const picker=page.locator(".model-trigger").first();
    await picker.focus();
    await page.keyboard.press("Enter");
    const list=page.locator(".model-modal");
    await list.waitFor();
    const rows=list.locator("[data-model-option]");
    assert.deepEqual(await rows.locator(".model-row__name").allTextContents(),["Lumen","Vulcan","Zenith"]);
    assert.ok(await rows.evaluateAll(items=>items.every(row=>row.getBoundingClientRect().height>=43.5 && row.querySelector(".model-row__desc")?.textContent.trim())));
    const vulcan=list.locator('[data-model-option="vesper"]');
    await vulcan.focus();
    await page.keyboard.press("Enter");
    await list.waitFor({state:"detached"});
    assert.match(await picker.innerText(),/Vulcan/);
    const trigger = page.locator(".composer__effort .ui-select__trigger");
    const first = (await trigger.textContent()).trim();
    await trigger.focus();
    await page.keyboard.press("Enter");
    const effort = page.locator(".ui-select__list");
    await effort.waitFor();
    assert.deepEqual(await effort.locator(".ui-option__label").allTextContents(),["Low","Medium","High"]);
    await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter");
    await effort.waitFor({ state: "detached" });
    // The design fixture's profile endpoint always answers "low", so the visible value snaps back; the change reaching the server is the proof.
    assert.ok(requests.some((r) => r.method !== "GET" && /\/api\/profile/.test(r.url)), "choosing with the keyboard saved the change");
    assert.equal(await effort.count(), 0, "and closed the list");
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("Settings: every section is still there, with plain muted icons and a grey selected row", async (t) => {
    if (skip(t)) return;
    const { context, page, problems } = await open({ route: "/app/settings/account", wait: ".settings-dock" });
    const m = await page.evaluate(() => {
      const icons = [...document.querySelectorAll(".settings-dock__icon")].map((e) => { const s = getComputedStyle(e); return { bg: s.backgroundColor, w: e.getBoundingClientRect().width, shadow: s.boxShadow }; });
      const selected = getComputedStyle(document.querySelector('.settings-dock__item[aria-current="page"]')).backgroundColor;
      return { names: [...document.querySelectorAll(".settings-dock__name")].map((e) => e.textContent.trim()), icons, selected };
    });
    assert.deepEqual(m.names, ["General","Appearance","Profile","Personalization","Location","Media","Security","Connectors","Data controls","Usage","Billing"], "all sections kept, and the two new ones");
    for (const icon of m.icons) { assert.equal(icon.bg, "rgba(0, 0, 0, 0)", "no coloured tile"); assert.equal(icon.shadow, "none"); near(icon.w, 20, 1, "icon box"); }
    const [r, g, b] = m.selected.match(/[\d.]+/g).map(Number);
    assert.ok(Math.max(r, g, b) - Math.min(r, g, b) < 12, `the selected row is a neutral grey, not an accent tint (${m.selected})`);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("Usage shows the plan, update time and all three server counters", async (t) => {
    if (skip(t)) return;
    for (const theme of ["light", "dark"]) {
      const { context, page, problems } = await open({ route: "/app/usage", theme, wait: ".usage-counters" });
      assert.match(await page.locator(".usage-head__title").textContent(),/^Usage\s*Plus plan$/);
      assert.match(await page.locator(".usage-head__updated").innerText(),/^Updated \d{1,2}:\d{2}/);
      const rows=await page.locator("[data-counter]").evaluateAll(items=>items.map(row=>[row.dataset.counter,row.querySelector(".usage-counter__value").textContent]));
      const payload=usagePayload({tier:"plus",spentCredits:3,flex:1250,imagesUsed:12,documentsUsed:6});
      assert.deepEqual(rows,usageCounters(payload).rows.map(r=>[r.id,r.value]));
      assert.deepEqual(rows.map(r=>r[0]),["credits","images","documents"]);
      assert.match(await page.locator('[data-uo-section="extra"]').innerText(),/1,250 credits/);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.deepEqual(problems, []);
      await context.close();
    }
  });

  test("reduced motion: Study's chips and the in-place panel behave the same, with no errors", async (t) => {
    if (skip(t)) return;
    const { context, page, problems } = await open({ route: "/app/study", reducedMotion: "reduce" });
    assert.equal(await page.locator(".study-starters .btn").count(), 6);
    await page.locator(".study-starters__tool").click();
    await page.locator(".writing-tools-inline").waitFor();
    await page.goBack();
    await page.locator(".writing-tools-inline").waitFor({ state: "detached" });
    assert.deepEqual(problems, []);
    await context.close();
  });
});
