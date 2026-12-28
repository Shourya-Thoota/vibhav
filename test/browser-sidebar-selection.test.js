import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, firefox } from "@playwright/test";
import { prepare } from "../browser-extension/prepare.mjs";

test("sidebar builds grant no permanent site access and never overwrite a directory", async t => {
  const root = await mkdtemp(join(tmpdir(), "sidebar-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ["chrome", "edge", "firefox"]) {
    const target = join(root, name);
    await prepare(name, target);
    const manifest = JSON.parse(await readFile(join(target, "manifest.json"), "utf8"));
    assert.equal(manifest.host_permissions, undefined);
    assert.equal(manifest.content_scripts, undefined);
    // Firefox has no Auto-Browse: it reaches nothing and can ask for nothing. The others reach VibhavGPT alone, and may ask for a
    // site only while the person is using Auto-Browse.
    assert.deepEqual(manifest.optional_host_permissions, name === "firefox" ? undefined : ["https://*/*", "http://*/*"]);
    assert.ok(manifest.content_security_policy.extension_pages.includes(name === "firefox" ? "connect-src 'none';" : "connect-src https://api.vibhavgpt.com;"));
    assert.deepEqual(manifest.permissions, name === "firefox" ? ["activeTab", "scripting"] : ["activeTab", "scripting", "sidePanel", "storage"]);
    assert.equal(name === "firefox" ? manifest.sidebar_action.default_panel : manifest.side_panel.default_path, name === "firefox" ? "panel.html" : "app.html");
    // The real icon at every size the browser asks for, and nothing else added to reach it.
    assert.deepEqual(Object.keys(manifest.icons), ["16", "32", "48", "128"]);
    assert.deepEqual(manifest.action.default_icon, manifest.icons);
    for (const [size, file] of Object.entries(manifest.icons)) {
      const png = await readFile(join(target, file));
      assert.equal(png.readUInt32BE(16), Number(size), file);
      assert.equal(png.readUInt32BE(20), Number(size), file);
    }
    await assert.rejects(prepare(name, target), { code: "EEXIST" });
  }
});

test("sidebar toolbar uses the browser-specific action and waits for a click", async () => {
  const source = await readFile("browser-extension/shared/open.js", "utf8");
  let onClick;
  let opens = 0;
  runInNewContext(source, { browser: {
    action: { onClicked: { addListener(fn) { onClick = fn; } } },
    sidebarAction: { open() { opens++; } },
  } });
  assert.equal(opens, 0);
  await onClick();
  assert.equal(opens, 1);
  // Chrome and Edge open the panel from the click, which is what grants access to the tab. Letting the browser open it does not.
  const settings = [], opened = [];
  let onChromeClick;
  runInNewContext(source, { chrome: {
    action: { onClicked: { addListener(fn) { onChromeClick = fn; } } },
    sidePanel: { setPanelBehavior(options) { settings.push({ ...options }); }, open(options) { opened.push({ ...options }); } },
  } });
  assert.deepEqual(settings, [{ openPanelOnActionClick: false }]);
  assert.deepEqual(opened, []);
  await onChromeClick({ id: 4, windowId: 2 });
  assert.deepEqual(opened, [{ windowId: 2 }]);
});

test("sidebar only copies reviewed drafts and discards stale reads", async t => {
  const engine = process.env.SIDEBAR_BROWSER || "chrome";
  assert.ok(["chrome", "edge", "firefox"].includes(engine));
  let env, browser;
  t.after(async () => { await browser?.close(); });
  if (engine === "firefox" && process.platform === "darwin") {
    // Headless Firefox can hang before launch on a Mac without a profile root.
    // Keep the test isolated from all existing browser profiles.
    const home = await mkdtemp(join(tmpdir(), "sidebar-firefox-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    await mkdir(join(home, "Downloads"));
    await mkdir(join(home, "Library/Application Support/Firefox/Profiles"), { recursive: true });
    env = { ...process.env, HOME: home, CFFIXED_USER_HOME: home };
  }
  browser = engine === "firefox" ? await firefox.launch({ headless: true, env, timeout: 30000 })
    : await chromium.launch(engine === "edge" ? { channel: "msedge", headless: true }
      : { executablePath: process.env.BROWSER_PATH || process.env.CHROME_BIN || undefined, headless: true });
  const page = await browser.newPage({viewport: { width: 320, height: 680 }});
  page.setDefaultTimeout(6000);
  const unexpected = [];
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === "https://fixture.invalid" && ["/panel.html", "/panel.css", "/panel.js"].includes(url.pathname)) {
      return route.fulfill({ path: "browser-extension/shared" + url.pathname });
    }
    unexpected.push(url.origin);
    await route.abort();
  });
  await page.addInitScript(() => {
    window.tab = { id: 12, url: "https://example.org/" };
    window.reads = 0;
    window.browser = {
      tabs: {query: async () => [{ ...window.tab }]},
      scripting: {executeScript: async ({func}) => {
        window.reads++;
        const result = func();
        if (window.hold) await new Promise(resolve => { window.resume = resolve; });
        return [{ result }];
      }},
    };
    Object.defineProperty(navigator, "clipboard", {configurable: true, value: {write: async ([item]) => {
      if (window.deny) throw new Error();
      const image = await item.getType("image/png");
      window.imageType = image.type;
    }, writeText: async text => {
      if (window.deny) throw new Error();
      window.copied = text;
    }}});
  });
  await page.goto("https://fixture.invalid/panel.html");
  const draft = page.locator("#draft");
  const read = page.locator("#read");
  const status = page.locator("#status");
  const select = (text, editable = false) => page.evaluate(({text, editable}) => {
    const node = document.createElement("div");
    if (editable) node.contentEditable = "true";
    node.style.whiteSpace = "pre-wrap";
    node.textContent = text;
    document.body.append(node);
    window.getSelection().selectAllChildren(node);
  }, { text, editable });
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  assert.equal(await page.evaluate(() => window.reads), 0);
  // The smaller panel has no Auto-Browse.
  assert.equal(await page.getByText("Auto-Browse").count(), 0);
  await draft.fill("Explain this");
  const titleButton = page.locator("#title");
  await page.evaluate(() => { window.tab.title = "An ordinary title"; });
  await titleButton.click();
  assert.equal(await page.locator("#quotes blockquote").innerText(), "An ordinary title");
  assert.equal(await draft.inputValue(), "Explain this");
  await page.locator("#cancel").click();
  await page.evaluate(() => { window.tab.title = "https://example.org/?private=1"; });
  await titleButton.click();
  await page.getByText(/No stable page title/).waitFor();
  assert.equal(await page.locator("#quotes li").count(), 0);
  assert.equal(await page.evaluate(() => window.reads), 0);
  await select("Line one\n<script>unsafe()</script>");
  await read.click();
  assert.equal(await draft.inputValue(), "Explain this");
  assert.equal(await page.locator("#quotes script").count(), 0);
  await page.evaluate(() => { window.tab = {id: 13, url: "https://second.example/path?private=1"}; });
  await select("Second site");
  await read.click();
  assert.deepEqual(await page.locator("#quotes bdi").allTextContents(), ["example.org", "second.example"]);
  assert.doesNotMatch(await page.locator("#quotes").innerText(), /private=1/);
  const checks = page.locator("#quotes input");
  await checks.first().uncheck();
  await checks.last().uncheck();
  assert.ok(await page.locator("#append").isDisabled());
  await checks.first().check();
  assert.ok(await page.locator("#append").isEnabled());
  await page.locator("#quotes button").last().click();
  await page.locator("#append").click();
  const expected = "Explain this\n\n> Line one\n> <script>unsafe()</script>";
  assert.equal(await draft.inputValue(), expected);
  assert.equal(await page.evaluate(() => window.copied), undefined);
  await page.locator("#copy").click();
  assert.equal(await page.evaluate(() => window.copied), expected);
  assert.equal(await page.locator("a").getAttribute("href"), "https://vibhavgpt.com/app/chat");
  await select("Second site");
  await read.click();
  await page.evaluate(() => { window.tab = {id: 14, url: "https://third.example/"}; });
  await select("Third site");
  await read.click();
  await page.locator("#append").click();
  const combined = expected + "\n\n> Second site\n\n> Third site";
  assert.equal(await draft.inputValue(), combined);
  await select("Private detail");
  await read.click();
  await checks.first().uncheck();
  await select("Approved detail");
  await read.click();
  await page.locator("#append").click();
  assert.equal(await draft.inputValue(), combined + "\n\n> Approved detail");
  await draft.fill(combined);
  await select("Pending");
  await read.click();
  await page.locator("#cancel").click();
  assert.equal(await draft.inputValue(), combined);
  assert.equal(await page.locator("#quotes li").count(), 0);
  await draft.fill(expected);
  await page.evaluate(() => { window.deny = true; });
  await page.locator("#copy").click();
  assert.match(await status.innerText(), /keyboard/);
  await select("Do not read", true);
  await read.click();
  assert.match(await status.innerText(), /outside a form/);
  await select("a".repeat(8001));
  await read.click();
  assert.match(await status.innerText(), /shorter/);
  assert.equal(await draft.inputValue(), expected);
  await page.evaluate(() => { window.hold = true; });
  for (const action of ["switch", "cancel", "clear"]) {
    await select("Discard me");
    await read.click();
    await page.waitForFunction(() => typeof window.resume === "function");
    if (action !== "switch") await page.locator("#" + action).click();
    await page.evaluate(changeTab => {
      if (changeTab) window.tab.id++;
      window.resume();
      delete window.resume;
    }, action === "switch");
    await page.waitForFunction(() => !document.querySelector("#read").disabled);
    assert.equal(await draft.inputValue(), action === "clear" ? "" : expected);
    assert.equal(await page.locator("#quotes li").count(), 0);
    assert.ok(await page.locator("#review").isHidden());
  }
  const previousReads = await page.evaluate(() => window.reads);
  await page.evaluate(() => { window.tab.incognito = true; window.hold = false; });
  await read.click();
  assert.equal(await page.evaluate(() => window.reads), previousReads);
  await page.locator("summary").click();
  await draft.fill("Keep my question");
  const file = page.locator("#file");
  const imageStatus = page.locator("#image-status");
  const preview = page.locator("#preview");
  const copyImage = page.locator("#copy-image");
  const png = { name: "private.png", mimeType: "image/png", buffer: await page.screenshot({clip:{x:0,y:0,width:32,height:24}}) };
  await file.setInputFiles(png);
  await preview.waitFor();
  assert.deepEqual(await preview.evaluate(node => [node.width, node.height]), [32, 24]);
  assert.equal(await page.evaluate(() => window.imageType), undefined);
  await copyImage.click();
  await page.getByText(/Image copying is unavailable/).waitFor();
  await page.evaluate(() => { window.deny = false; });
  await copyImage.click();
  await page.getByText(/Screenshot copied/).waitFor();
  assert.equal(await page.evaluate(() => window.imageType), "image/png");
  await page.locator("#remove-image").click();
  assert.equal(await draft.inputValue(), "Keep my question");
  assert.equal(await preview.evaluate(node => node.width), 0);
  assert.equal(await file.inputValue(), "");
  await file.setInputFiles({ ...png, buffer: Buffer.from("<svg></svg>") });
  await page.getByText(/Could not read/).waitFor();
  assert.ok(await copyImage.isHidden());
  await page.evaluate(() => {
    const decode = window.createImageBitmap;
    window.createImageBitmap = blob => new Promise(resolve => {
      window.finishDecode = async () => { window.createImageBitmap = decode; resolve(await decode(blob)); };
    });
  });
  await file.setInputFiles(png);
  await page.waitForFunction(() => Boolean(window.finishDecode));
  await page.locator("#clear").click();
  await page.evaluate(async () => { await window.finishDecode(); });
  assert.equal(await draft.inputValue(), "");
  assert.equal(await imageStatus.textContent(), "");
  assert.ok(await preview.isHidden());
  assert.ok(await copyImage.isHidden());
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await draft.fill("Copy these words manually");
  await page.locator("#copy").click();
  await page.getByText(/with your keyboard/).waitFor();
  assert.deepEqual(await draft.evaluate(el => [document.activeElement === el, el.selectionStart, el.selectionEnd]),
    [true, 0, "Copy these words manually".length]);
  await file.setInputFiles(png);
  await preview.waitFor();
  await copyImage.click();
  await page.getByText(/Attach the file directly/).waitFor();
  assert.equal(await draft.inputValue(), "Copy these words manually");
  assert.deepEqual(unexpected, []);
});
