// Local development check. The temporary manifest simulates access to two
// synthetic sites. The real toolbar grant still requires manual verification.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { prepare } from "./prepare.mjs";

const root = await mkdtemp(join(tmpdir(), "vibhavgpt-tabs-"));
const extension = join(root, "chrome");
const origins = ["https://first.invalid", "https://second.invalid"];
let context;
try {
  await prepare("chrome", extension);
  const file = join(extension, "manifest.json");
  const manifest = JSON.parse(await readFile(file, "utf8"));
  assert.equal(manifest.host_permissions, undefined);
  manifest.host_permissions = origins.map(origin => origin + "/*");
  await writeFile(file, JSON.stringify(manifest));
  context = await chromium.launchPersistentContext(join(root, "profile"), {
    channel: "chromium", executablePath: process.env.BROWSER_PATH || undefined, headless: true,
    args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension],
  });
  context.setDefaultTimeout(8000);
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
  const panel = await context.newPage();
  await panel.goto(new URL("app.html", worker.url()).href);
  const press = selector => panel.locator(selector).first().evaluate(node => node.click());
  const chips = () => panel.locator("#chips li .chip-body").evaluateAll(items => items.map(item => [...item.children].map(line => line.textContent)));
  const prompt = panel.locator("#prompt");
  await prompt.fill("Compare these");
  const tabs = [];
  for (const [index, origin] of origins.entries()) {
    const tab = await context.newPage();
    tabs.push(tab);
    await tab.route("**/*", route => route.fulfill({
      contentType: "text/html",
      body: "<title>Tab " + index + "</title><p>Quote " + index + "</p><textarea>Private</textarea>",
    }));
    await tab.goto(origin + "/?private=1");
    await tab.bringToFront();
    await tab.locator("p").evaluate(node => window.getSelection().selectAllChildren(node));
    // Keep the source tab active. The panel runs in a background extension page.
    await press("#add-quote");
    await panel.waitForFunction(n => document.querySelectorAll("#chips li").length === n, index + 1);
  }
  await press("#add-title");
  await panel.waitForFunction(() => document.querySelectorAll("#chips li").length === 3);
  assert.deepEqual(await chips(), [["Quote from first.invalid", "Quote 0"], ["Quote from second.invalid", "Quote 1"], ["Title from second.invalid", "Tab 1"]]);
  await panel.locator("#chips li button").last().evaluate(button => button.click());
  await tabs[0].bringToFront();
  await press("#add-title");
  await panel.waitForFunction(() => document.querySelectorAll("#chips li").length === 3);
  assert.deepEqual((await chips()).at(-1), ["Title from first.invalid", "Tab 0"]);
  assert.equal(await prompt.inputValue(), "Compare these");
  assert.equal(await panel.locator(".message").count(), 0);
  await press("#new-chat");
  assert.equal(await panel.locator("#chips li").count(), 0);
  console.log("PASS Chrome multi-tab selection, title, removal, ordering, nothing sent and new chat");
} finally {
  await context?.close();
  await rm(root, { recursive: true, force: true });
}
