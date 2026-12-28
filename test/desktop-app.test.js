import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DESKTOP_APP_CLASS, isDesktopApp, markDesktopApp, visibleAppLinks, WINDOWS_DOWNLOAD_PATH } from "../frontend/src/desktop-app.js";
import { anchors, loadSidebar, withGlobals } from "./support/render-sidebar.js";

// Inside the Windows app the sidebar drops its Apps and Merch Store links (the app
// has its own installer, and loads every vibhavgpt.com address in its window), and
// <body> gets .is-desktop-app, which turns on a few playful touches (desktop.css).
// In a browser neither happens.
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const LINKS = [
  { href: "/android", label: "Android" },
  { href: WINDOWS_DOWNLOAD_PATH, label: "Windows" },
  { href: "https://github.com/Shourya-Thoota/vibhavos", label: "Source code" },
];

test("the desktop app is recognised by its preload, and a browser is not", () => {
  assert.equal(isDesktopApp({}), false, "a browser: no desktopAPI, no desktop");
  assert.equal(isDesktopApp({ desktop: { isDesktop: true, platform: "win32" } }), true, "1.1.x exposes window.desktop");
  assert.equal(isDesktopApp({ desktopAPI: {} }), true, "1.2.0 and later also expose window.desktopAPI");
  assert.equal(isDesktopApp({ desktop: { isDesktop: false } }), false);
});

test("the helper still hides the Windows page in the desktop app, and the account menu lists one Apps link instead of the platform pages", async () => {
  assert.deepEqual(visibleAppLinks(LINKS, isDesktopApp({})).map((link) => link.label), ["Android", "Windows", "Source code"]);
  assert.deepEqual(visibleAppLinks(LINKS, isDesktopApp({ desktopAPI: {} })).map((link) => link.label), ["Android", "Source code"]);
  // What the sidebar and its account menu show (rendered, not their source): one Apps link and no platform pages, in a browser and in
  // the desktop app.
  const render = await loadSidebar();
  for (const preload of [{}, { desktopAPI: {} }]) {
    const hrefs = await withGlobals(preload, () => [...anchors(render({ variant: "chat" })), ...anchors(render.menu())].map((anchor) => anchor.href));
    for (const gone of ["/android", WINDOWS_DOWNLOAD_PATH]) assert.equal(hrefs.includes(gone), false, `no ${gone} link (${Object.keys(preload)[0] ?? "browser"})`);
  }
  assert.equal([...anchors(render({ variant: "chat" })), ...anchors(render.menu())].filter((anchor) => anchor.href === "/apps").length, 1, "one Apps link in a browser");
  assert.equal(WINDOWS_DOWNLOAD_PATH, "/vibhavgpt-windows");
});

test("Source code and YouTube moved to the Sources page: the sidebar has one Sources link, and external links keep their protections", async () => {
  // The rendered sidebar and its account menu (not their source): one Sources link, no channel or repository link, and every external link opens in a new tab
  // without an opener.
  const render = await loadSidebar();
  const links = [...anchors(render({ variant: "chat" })), ...anchors(render.menu())];
  assert.equal(links.filter((anchor) => anchor.href === "/sources").length, 1, "one Sources link");
  assert.equal(links.some((anchor) => /youtube\.com|github\.com/.test(anchor.href ?? "")), false, "the channel and repository addresses are no longer in the sidebar");
  const external = links.filter((anchor) => /^https?:/.test(anchor.href ?? ""));
  assert.ok(external.length >= 1, "the store is an external link");
  for (const anchor of external) assert.deepEqual([anchor.target, anchor.rel], ["_blank", "noopener noreferrer"], `${anchor.href} opens safely`);
  const sources = { href: "/sources", label: "Sources" };
  assert.deepEqual(visibleAppLinks([...LINKS, sources], isDesktopApp({ desktopAPI: {} })).map((link) => link.label), ["Android", "Source code", "Sources"], "an internal page with no webOnly flag stays in the desktop app");
});

test("only the desktop app's <body> is marked, before the app renders", () => {
  const classes = new Set();
  const page = (extra) => ({ ...extra, document: { body: { classList: { add: (name) => classes.add(name) } } } });
  assert.equal(markDesktopApp(page({})), false);
  assert.equal(classes.size, 0, "the web is untouched");
  assert.equal(markDesktopApp(page({ desktop: { isDesktop: true } })), true);
  assert.deepEqual([...classes], [DESKTOP_APP_CLASS]);
  assert.equal(DESKTOP_APP_CLASS, "is-desktop-app");
  const main = read("frontend/src/main.jsx");
  assert.ok(main.indexOf("markDesktopApp();") > 0 && main.indexOf("markDesktopApp();") < main.indexOf("createRoot("), "marked before the first render");
});

test("the playful touches live only under .is-desktop-app, move only transform and opacity, and respect reduced motion", () => {
  const css = read("frontend/src/desktop.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const playful = css.slice(css.indexOf(".is-desktop-app {"));
  const media = playful.match(/@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n\}/);
  assert.ok(media, "every hover and animation sits inside prefers-reduced-motion: no-preference");
  for (const [, selectors] of media[1].matchAll(/([^{}]+)\{[^{}]*\}/g)) {
    for (const selector of selectors.split(",")) assert.match(selector.trim(), /^\.is-desktop-app\s/, selector.trim());
  }
  // What moves: the individual transform properties and opacity only.
  for (const [, name, body] of css.matchAll(/@keyframes (desktop-[\w-]+) \{([\s\S]*?\})\s*\}/g)) {
    for (const [, property] of body.matchAll(/([a-z-]+):/g)) assert.ok(["scale", "rotate", "translate", "opacity"].includes(property), `${name} animates ${property}`);
  }
  assert.match(css, /--desktop-spring: cubic-bezier\(0\.34, 1\.56, 0\.64, 1\)/);
  // The empty-chat planet was removed in the redesign; its hover went with it.
  for (const piece of [".sidebar__new:hover", ".sidebar .ui-icon-button:hover", ".sidebar__brand:hover img", ".sidebar__brand:hover::after", '.composer[data-send-pulse="odd"]', '.composer[data-send-pulse="even"]']) {
    assert.ok(media[1].includes(`.is-desktop-app ${piece}`), piece);
  }
  // No other stylesheet mentions the desktop class, so nothing leaks to the web.
  const sheets = readdirSync(new URL("../frontend/src/", import.meta.url)).filter((name) => name.endsWith(".css") && name !== "desktop.css");
  for (const sheet of sheets) assert.doesNotMatch(read(`frontend/src/${sheet}`), /is-desktop-app/, sheet);
  assert.doesNotMatch(css, /—/);
});

test("each send flips the composer's pulse so its pop restarts, and only real sends count", () => {
  const app = read("frontend/src/App.jsx");
  assert.equal(app.match(/data-send-pulse=\{sendPulse \? \(sendPulse % 2 \? "odd" : "even"\) : undefined\}/g)?.length, 2, "both composer layouts");
  const send = app.slice(app.indexOf("async function send(event) {"), app.indexOf("function startTurn("));
  assert.ok(send.indexOf("setSendPulse((count) => count + 1);") > send.indexOf("if (visionModelRequired)"), "counted only once the message will go");
});
