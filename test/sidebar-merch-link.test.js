import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDesktopApp, visibleAppLinks, WINDOWS_DOWNLOAD_PATH } from "../frontend/src/desktop-app.js";
import { SOURCE_REPO_URL } from "../frontend/src/source-repo.js";

// Apps, Sources and the merch store. Since the redesign of 2026-12-12, Sources is a row of the main navigation, beside
// Extensions, in every workspace; Apps and the Merch Store moved into the account menu, which keeps the permanent column
// short. Most of these tests render the real Sidebar (react-dom/server) and the account menu's links (ResourceMenuItems,
// the component the menu renders) to markup and read the anchors' attributes; a few read source text, and say so.
//
// WHAT THIS DOES NOT PROVE: rendered markup is not a click, a new tab, or a layout.
// Nothing here opens the store, checks spacing, focus rings or touch targets on a
// phone, or shows how the Windows app or the Android app handle the links. Those
// need a real browser and the real apps (see the manual checks in the change notes).
const STORE = "https://store.vibhavgpt.com";
const MENU_ORDER = ["Apps", "Merch Store"];
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

async function loadSidebar() {
  const require = createRequire(new URL("../frontend/package.json", import.meta.url));
  const esbuild = require("esbuild");
  const result = await esbuild.build({
    stdin: {
      contents: `import { renderToStaticMarkup } from "react-dom/server";
        import Sidebar, { ResourceMenuItems } from "./components/Sidebar.jsx";
        const noop = () => {};
        export const renderMenu = (hidden) => renderToStaticMarkup(<ResourceMenuItems hidden={hidden} />);
        export const render = (props) => renderToStaticMarkup(<Sidebar api={async () => ({ conversations: [], groups: [] })} user={{ name: "Ada Learner", email: "ada@example.com" }}
          appearance={{}} rail={false} sidebarOpen={false} setSidebarOpen={noop} setCollapsed={noop} brand={<span>VibhavGPT</span>} tierKey="free" tierLabel="Free"
          page="chat" go={noop} newChat={noop} newChatInGroup={noop} openConversation={noop} onOpenImageSession={noop} onOpenWritingTools={noop} onSignOut={noop} {...props} />);`,
      resolveDir: new URL("../frontend/src/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
      loader: "jsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", loader: { ".css": "empty" }, logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
  });
  const dir = mkdtempSync(join(tmpdir(), "sidebar-resources-"));
  try {
    const file = join(dir, "sidebar.cjs");
    writeFileSync(file, result.outputFiles[0].text);
    return createRequire(import.meta.url)(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const { render, renderMenu } = await loadSidebar();

// Anchors in some markup, as plain objects: attributes, visible label text, and whether the icon is hidden from assistive tech.
function anchors(html) {
  return [...html.matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attributes, inner]) => {
    const attribute = (name) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1];
    return {
      href: attribute("href"), className: attribute("class"), target: attribute("target"), rel: attribute("rel"),
      title: attribute("title"), ariaLabel: attribute("aria-label"), railLabel: attribute("data-rail-label"), role: attribute("role"),
      label: /<span class="(?:sb-row__label|ui-menu__name)">([^<]*)<\/span>/.exec(inner)?.[1] ?? null,
      iconHidden: /<svg[^>]*aria-hidden="true"/.test(inner) || /<span class="ui-menu__icon" aria-hidden="true">/.test(inner),
      visibleText: inner.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").trim(),
    };
  });
}
const mainNav = (html) => /<nav[^>]*aria-label="Main"[^>]*>[\s\S]*?<\/nav>/.exec(html)?.[0] ?? "";
const sources = (html) => anchors(mainNav(html)).find((anchor) => anchor.href === "/sources");
const menu = (hidden) => anchors(renderMenu(hidden));
const merch = (links) => links.find((anchor) => anchor.href === STORE);

// Sets a browser-like global for one render and restores it, so the Electron checks never leak.
async function withGlobals(values, work) {
  const saved = Object.fromEntries(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  try { return await work(); } finally {
    for (const [key, descriptor] of Object.entries(saved)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  }
}

test("Sources is a row of the main navigation, after Extensions; Apps and the Merch Store are in the account menu, in that order", () => {
  const html = render({ variant: "chat", rail: false });
  const nav = mainNav(html);
  assert.ok(nav, "the main navigation");
  const at = (needle) => { const index = nav.indexOf(needle); assert.ok(index >= 0, needle); return index; };
  assert.ok(at('href="/app/extensions"') < at('href="/sources"'), "Sources follows Extensions");
  assert.equal(html.split('href="/sources"').length - 1, 1, "one Sources link");
  assert.deepEqual(menu().map((anchor) => anchor.label), MENU_ORDER);
  assert.equal(html.includes(STORE) || html.includes('href="/apps"'), false, "the closed account menu adds nothing to the column");
});

test("the five old entries are gone: no Android, Windows, Source code or YouTube link in the sidebar or its account menu", () => {
  for (const html of [render({ variant: "chat", rail: false }), renderMenu()]) {
    for (const gone of ['href="/android"', 'href="/vibhavgpt-windows"', SOURCE_REPO_URL, "youtube.com", ">Source code<", ">YouTube<", ">Android<", ">Windows<"]) {
      assert.equal(html.includes(gone), false, `no ${gone}`);
    }
  }
  assert.equal(menu().length, 2, "the menu holds Apps and the store");
});

test("Apps and Sources are plain internal links, with no new-tab rules", () => {
  const html = render({ variant: "chat", rail: false });
  const link = sources(html);
  assert.ok(link, "Sources link");
  assert.equal(link.label, "Sources");
  assert.equal(link.className, "sb-row", "a row of the main navigation");
  assert.equal(link.target, undefined, "Sources opens in the same tab");
  assert.equal(link.rel, undefined);
  assert.equal(link.ariaLabel, undefined, "the visible text is the name");
  assert.equal(link.iconHidden, true);
  const apps = menu().find((anchor) => anchor.href === "/apps");
  assert.ok(apps, "Apps link");
  assert.equal(apps.label, "Apps");
  assert.equal(apps.role, "menuitem");
  assert.equal(apps.target, "_self", "Apps opens in the same tab, like the download pages did");
  assert.equal(apps.rel, undefined);
  assert.equal(apps.iconHidden, true);
});

test("the Merch Store link is a labelled, safe new-tab link with a hidden icon", () => {
  const link = merch(menu());
  assert.equal(link.href, "https://store.vibhavgpt.com");
  assert.equal(link.label, "Merch Store", "the visible label is the name");
  assert.equal(link.visibleText, "Merch Store");
  assert.equal(link.target, "_blank");
  assert.equal(link.rel, "noopener noreferrer", "no opener, no referrer");
  assert.equal(link.role, "menuitem");
  assert.equal(link.iconHidden, true, "the icon stays out of the accessible name");
  assert.equal(link.title, undefined, "no native tooltip");
  assert.equal(renderMenu().split(STORE).length - 1, 1, "the address appears once");
});

test("the collapsed rail names Sources explicitly, with no visible label and the same tooltip text", () => {
  const link = sources(render({ variant: "chat", rail: true }));
  assert.ok(link, "Sources stays in the rail");
  assert.equal(link.ariaLabel, "Sources", "an explicit accessible name");
  assert.equal(link.railLabel, link.ariaLabel, "the tooltip text is the same name");
  assert.equal(link.title, undefined, "no native title doubling the tooltip");
  assert.equal(link.label, null, "no label span");
  assert.equal(link.visibleText, "", "nothing visible but the icon");
  assert.equal(link.iconHidden, true);
});

test("the mobile drawer is the same sidebar, with the same navigation", () => {
  // The drawer is this same Sidebar, with the rail always off and the drawer open.
  const html = render({ variant: "chat", rail: false, sidebarOpen: true });
  // The drawer's outer element, by its attributes rather than their order in the markup.
  const aside = /^<aside ([^>]*)>/.exec(html)?.[1] ?? "";
  for (const attribute of ['class="sidebar sb"', 'data-open="true"', 'data-variant="chat"']) assert.ok(aside.includes(attribute), `the drawer has ${attribute}`);
  assert.equal(sources(html)?.label, "Sources");
  assert.equal(html.split('aria-label="Main"').length - 1, 1, "one navigation, not a mobile copy beside a desktop copy");
});

test("every workspace has the same column: Study and Image keep Sources, and none shows the store", () => {
  // One column for every workspace, so nothing moves when you switch (the redesign of 2026-12-12). Study keeps New session
  // and its history (Writing Tools open in place on the Study home, with no sidebar item); Image has its history.
  for (const variant of ["chat", "study", "image"]) {
    const html = render({ variant });
    assert.equal(sources(html)?.label, "Sources", `${variant}: Sources`);
    assert.equal(html.includes(STORE), false, `${variant}: no store address in the column`);
    assert.equal(html.includes('href="/apps"'), false, `${variant}: Apps is in the account menu`);
  }
  assert.match(render({ variant: "study" }), /New study session/);
  assert.doesNotMatch(render({ variant: "study" }), /Writing Tools/);
});

test("a browser on Windows is not the desktop app: every link shows", async () => {
  const windowsBrowser = { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36" };
  const electronAgent = { platform: "Win32", userAgent: `${windowsBrowser.userAgent} Electron/33.0.0` };
  assert.equal(isDesktopApp({ navigator: windowsBrowser }), false, "Windows alone is not the desktop app");
  assert.equal(isDesktopApp({ navigator: electronAgent }), false, "nor is a user agent: only the app's own preload counts");
  assert.equal(isDesktopApp({ desktop: { isDesktop: false } }), false);
  for (const navigator of [windowsBrowser, electronAgent]) {
    const labels = await withGlobals({ navigator }, () => menu().map((anchor) => anchor.label));
    assert.deepEqual(labels, MENU_ORDER);
    assert.ok(await withGlobals({ navigator }, () => sources(render({ variant: "chat" }))));
  }
});

test("inside the Electron desktop app Apps and Merch Store are hidden, and Sources stays, expanded and in the rail", async () => {
  for (const preload of [{ desktopAPI: {} }, { desktop: { isDesktop: true, platform: "win32" } }]) {
    const where = `${Object.keys(preload)[0]} preload`;
    assert.equal(await withGlobals(preload, () => renderMenu()), "", `${where}: the menu has no Apps or store link, and no stray separator`);
    for (const rail of [false, true]) {
      const html = await withGlobals(preload, () => render({ variant: "chat", rail }));
      const link = sources(html);
      assert.ok(link, `${where}, rail ${rail}: Sources stays`);
      assert.equal(link.target, undefined, `${where}: Sources is an internal page`);
      assert.equal(html.includes(STORE) || html.includes(WINDOWS_DOWNLOAD_PATH), false, `${where}: no store or Windows download link`);
    }
  }
  assert.equal(renderMenu().includes(STORE), true, "and a browser render afterwards is unaffected");
});

test("hiding an item in Settings removes it from the account menu", () => {
  assert.deepEqual(menu(new Set(["merch"])).map((anchor) => anchor.label), ["Apps"]);
  assert.equal(renderMenu(new Set(["apps", "merch"])), "");
  assert.equal(sources(render({ variant: "chat", hiddenItems: ["sources"] })), undefined, "and Sources from the navigation");
});

test("visibleAppLinks drops webOnly links only in the desktop app, and never changes the list it is given", () => {
  const list = Object.freeze([
    Object.freeze({ href: "/apps", label: "Apps", webOnly: true }),
    Object.freeze({ href: "/sources", label: "Sources" }),
    Object.freeze({ href: STORE, label: "Merch Store", external: true, webOnly: true }),
    Object.freeze({ href: WINDOWS_DOWNLOAD_PATH, label: "Windows" }),
    Object.freeze({ href: "https://example.com/kept", label: "Kept", webOnly: false }),
  ]);
  const before = JSON.stringify(list);
  assert.deepEqual(visibleAppLinks(list, true).map((link) => link.label), ["Sources", "Kept"], "desktop app");
  assert.deepEqual(visibleAppLinks(list, false).map((link) => link.label), ["Apps", "Sources", "Merch Store", "Windows", "Kept"], "browser");
  assert.equal(JSON.stringify(list), before, "the input list is untouched");
  assert.equal(list.length, 5);
  assert.deepEqual(visibleAppLinks([], true), []);
});

// Source-text checks (not rendering): the fixed addresses, the entries, and the documented meaning of webOnly.
test("the addresses are fixed, Apps and the store are web-only, and webOnly is documented as desktop-app-only", async () => {
  // The rendered links, not the source: the exact addresses in a browser, and in the desktop app the web-only ones (Apps, the store) gone.
  assert.deepEqual(menu().map((anchor) => [anchor.label, anchor.href]), [["Apps", "/apps"], ["Merch Store", STORE]]);
  assert.equal(sources(render({ variant: "chat", rail: false })).href, "/sources");
  assert.equal(await withGlobals({ desktopAPI: {} }, () => renderMenu()), "", "Apps and the store are web-only");
  const sidebar = read("frontend/src/components/Sidebar.jsx");
  assert.doesNotMatch(sidebar, /fetch\([^)]*store\.vibhavgpt|store\.vibhavgpt[^"']*\?utm|sendBeacon|analytics/i, "no requests to the store and no tracking");
  assert.doesNotMatch(sidebar, /youtube\.com|github\.com|SOURCE_REPO_URL/i, "the repository and channel addresses live on the Sources page, not here");
  const desktop = read("frontend/src/desktop-app.js");
  assert.match(desktop, /webOnly[\s\S]{0,400}Electron desktop app[\s\S]{0,400}not[\s\S]{0,200}Android/i, "webOnly's meaning is documented, including that it says nothing about Android");
  assert.doesNotMatch(desktop, /navigator|userAgent|platform\s*===/, "desktop detection is not broadened");
});
