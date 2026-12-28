import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Writing Tools (the AI Detector) open in place on the Study home screen, from a chip under the composer or from the
// composer's + menu. They need no session, they are not a screen or a sidebar item of their own, and the browser's Back closes them.
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("frontend/src/App.jsx");

// The real components, compiled with the frontend's esbuild and rendered to HTML.
async function renderComponents() {
  const require = createRequire(new URL("../frontend/package.json", import.meta.url));
  const esbuild = require("esbuild");
  const result = await esbuild.build({
    stdin: {
      contents: `import { renderToStaticMarkup } from "react-dom/server";
        import Sidebar from "./components/Sidebar.jsx";
        import StudyWritingTools from "./components/StudyWritingTools.jsx";
        const noop = () => {};
        export const sidebar = (props) => renderToStaticMarkup(<Sidebar variant="study" api={async () => ({ conversations: [] })} user={{ name: "Ada Learner", email: "ada@example.com" }}
          appearance={{}} rail={false} sidebarOpen={false} setSidebarOpen={noop} setCollapsed={noop} brand={<span>VibhavGPT</span>} tierKey="free" tierLabel="Free"
          page="chat" go={noop} newChat={noop} newChatInGroup={noop} openConversation={noop} onOpenImageSession={noop} onSignOut={noop} {...props} />);
        export const tools = (props) => renderToStaticMarkup(<StudyWritingTools api={async () => ({})} {...props} />);`,
      resolveDir: new URL("../frontend/src/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
      loader: "jsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", loader: { ".css": "empty" }, logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
  });
  const dir = mkdtempSync(join(tmpdir(), "writing-tools-entry-"));
  try {
    const file = join(dir, "components.cjs");
    writeFileSync(file, result.outputFiles[0].text);
    return createRequire(import.meta.url)(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the Study sidebar has no Writing Tools item: New study session is its only action, and the tools open in place", async () => {
  const render = await renderComponents();
  const html = render.sidebar({});
  assert.doesNotMatch(html, /Writing Tools/, "no sidebar item");
  assert.doesNotMatch(html, /aria-label="Study tools"/, "and no nav for one");
  assert.match(html, /New study session/);
  assert.doesNotMatch(app, /writingToolsActive|onOpenWritingTools=\{openWritingTools\}/, "the sidebar is not given the tools");
  assert.doesNotMatch(read("frontend/src/components/Sidebar.jsx"), /onOpenWritingTools|writingToolsActive/, "and takes no props for them");
});

test("the tools render on their own, with no session or document, and a Close button", async () => {
  const render = await renderComponents();
  const html = render.tools({ onBack: () => {} });
  assert.match(html, /<button type="button" class="btn btn--secondary writing-tools__back" aria-label="Close Writing tools">.*?Close<\/button>/);
  assert.doesNotMatch(html, /role="radiogroup"/);
  assert.match(html, /<h2>AI Detector<\/h2>/, "a second-level heading: the page's own greeting is its first");
  assert.doesNotMatch(html, /<h1/, "the page has one h1");
  assert.match(html, /<iframe [^>]*title="AI Detector"/, "the tools load in their own frames, with no session needed");
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(render.tools({}), /Close<\/button>/, "no close button without something to close");
});

test("the Study home screen has the tools as one row of chips, and Writing tools opens its panel there", () => {
  assert.match(app, /<div className="study-starters" role="group" aria-label="Study tools">/);
  assert.match(app, /\{STUDY_STARTERS\.map\(\(label\) => <button type="button" className="btn btn--secondary" key=\{label\} onClick=\{\(\) => \{ setDraft\(label\); inputRef\.current\?\.focus\(\); \}\}>/, "each tool works in place: it fills the box and sends nothing");
  assert.match(app, /<button type="button" className="btn btn--secondary study-starters__tool" aria-expanded=\{Boolean\(toolsPanel\)\} onClick=\{\(\) => \(toolsPanel \? onCloseWritingTools\?\.\(\) : onOpenWritingTools\("detector"\)\)\}>/, "the chip toggles the panel");
  assert.match(app, /\{toolsPanel\}\s*<\/>/, "the panel renders under the chips");
  assert.match(app, /renderChat\(\{ mode: productMode, onOpenWritingTools: productMode === "study" \? openWritingTools : undefined \}\)/, "only Study's home screen gets the chip");
  const css = read("frontend/src/compact.css");
  assert.match(css, /\.workspace \.study-starters \{\s*display: flex;\s*flex-wrap: wrap;\s*justify-content: center;/, "a row that wraps on a phone, never a column");
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ""), /\.study-starters[^{]*\{[^}]*(display: grid|flex-direction: column)/, "nothing stacks the chips");
  assert.match(css, /\.study-starters__tool \{ color: var\(--color-accent-text\)/, "the one that opens a panel carries the accent");
});

test("opening the tools adds one history entry, Back only closes the panel, and starting over or switching mode closes it too", () => {
  assert.match(app, /const writingToolsOpen = page === "chat" && productMode === "study" && studyView === "writing";/);
  assert.match(app, /const openWritingTools = \(\) => \{\s*const first = studyViewRef\.current !== "writing";[\s\S]*?if \(activeConversationId\) newChat\(\);\s*setStudyView\("writing"\);\s*setSidebarOpen\(false\);\s*go\("chat"\);[\s\S]*?if \(first\) window\.history\.pushState\(\{ writingTools: true \}, ""/, "opens at once on the asked-for tool, from a fresh Study home, with one history entry");
  assert.match(app, /const closeWritingTools = \(\) => \{\s*if \(window\.history\.state\?\.writingTools\) window\.history\.back\(\);\s*else setStudyView\("chat"\);\s*\};/, "closing goes back through history, so the entry does not pile up");
  assert.match(app, /if \(studyViewRef\.current === "writing" && !window\.history\.state\?\.writingTools\) \{ setStudyView\("chat"\); return; \}/, "Back closes the panel and rebuilds nothing, so a half-typed message stays");
  assert.match(app, /toolsPanel=\{writingToolsOpen \? <div className="writing-tools-inline"><StudyWritingTools onBack=\{closeWritingTools\} \/><\/div> : null\}/, "the panel is handed to the Study home, not given a screen of its own");
  assert.doesNotMatch(app, /writing-tools-scroll/, "no separate screen");
  assert.match(app, /const newChat = \(\) => \{\s*draftRef\.current = "";\s*setStudyView\("chat"\);/, "New study session leaves the tools (and clears the carried draft first)");
  assert.match(app, /const openConversation = \(conversationId, mode = productMode\) => \{\s*draftRef\.current = "";\s*setStudyView\("chat"\);/, "opening a session leaves the tools (and clears the carried draft first)");
  assert.match(app, /useEffect\(\(\) => \{ if \(productMode !== "study"\) setStudyView\("chat"\); \}, \[productMode\]\);/);
  assert.doesNotMatch(read("frontend/src/components/StudyWorkspace.jsx"), /StudyWritingTools/, "the unused StudyWorkspace no longer pretends to host them");
});

test("the composer's + menu has only AI Detector in Study, one step in, each opening its own tab, and Response style one step in elsewhere", () => {
  const menu = app.slice(app.indexOf("const addMenuStep"), app.indexOf("const addSheetButton"));
  assert.match(menu, /\{onOpenWritingTools && addMenuStep\("tools", <PenLine size=\{16\} \/>, "Writing tools", null\)\}/);
  assert.match(menu, /\{addView === "tools" && onOpenWritingTools && <>\s*\{addMenuBack\("Writing tools"\)\}\s*<MenuSeparator \/>\s*<MenuItem icon=\{<ScanSearch size=\{16\} \/>\} description="Check text for AI writing patterns" onSelect=\{\(\) => onOpenWritingTools\("detector"\)\}>AI Detector<\/MenuItem>/);
  assert.match(app, /onClick=\{\(\) => \{ closeSheet\(\); onOpenWritingTools\("detector"\); \}\}>[\s\S]*?AI Detector<small>Check text for AI writing patterns<\/small>/, "the phone sheet too");
  assert.ok(menu.indexOf(">Files</MenuItem>") < menu.indexOf('addMenuStep("tools"'), "Photos and Files stay first");
  assert.match(app, /const responseStyleSupported = mode !== "study" && preferencesLoaded;/, "Study answers in its own style, so it never offers one");
  assert.match(menu, /\{responseStyleSupported && addMenuStep\("style", <AlignLeft size=\{16\} \/>, "Response style", responseModeLabel\)\}/);
  assert.match(menu, /\{addView === "style" && responseStyleSupported && <>/);
  assert.match(app, /\{responseStyleSupported && \(\s*<button type="button" className="add-sheet__row" data-sheet-step="style"/, "the phone row too");
  assert.match(app, /<BottomSheet open=\{narrow && sheet === "style" && responseStyleSupported\}/);
  assert.match(menu, /<MenuGroup label="Response style">[\s\S]*?RESPONSE_MODES\.map[\s\S]*?<\/MenuGroup>\s*<MenuSeparator \/>\s*<MenuItem [^\n]*onSelect=\{onOpenSettings\}>Custom<\/MenuItem>/);
  assert.doesNotMatch(menu, /<MenuSub\b/, "the + menu has no nested floating menu: each set opens in the same panel");
  assert.doesNotMatch(app, /<MenuLabel>(Add to message|Writing tools|Response style)<\/MenuLabel>/, "groups are told apart by dividers, not headings");
});

test("a submenu is a real menu: a chevron row with aria-haspopup, ArrowRight to open, ArrowLeft or Escape to close just it", () => {
  const ui = read("frontend/src/components/ui.jsx");
  assert.match(ui, /export function MenuSub\(/);
  for (const piece of ['role="menuitem"', 'aria-haspopup="menu"', "aria-expanded={open}", 'event.key === "ArrowRight"', 'event.key === "ArrowLeft" || event.key === "Escape"', "event.stopPropagation()", "<ChevronRight"]) assert.ok(ui.includes(piece), `keeps: ${piece}`);
  assert.match(ui, /\.filter\(\(item\) => !item\.closest\("\.ui-menu__submenu"\)\)/, "the outer menu's arrow keys do not wander into an open submenu");
});

test("obsolete shortcuts only open the detector", async () => {
  const render = await renderComponents();
  const html = render.tools({initialTab:"humanizer"});
  assert.doesNotMatch(app + html, /AI Humanizer|1e5f37671c4f49c696409a6a12345c5f/);
  assert.match(html, /Results are estimates/);
});
