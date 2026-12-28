import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Writing Tools in Study mode: Clever AI's Detector and Humanizer in
// sandboxed frames. VibhavGPT has no writing-tools backend of its own.
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the old /api/study detect and humanize endpoints are gone", () => {
  const server = read("src/server.js");
  assert.doesNotMatch(server, /\/api\/study\/(?:detect|humanize)/i);
  assert.doesNotMatch(read("src/study/router.js"), /["'`]\/(?:detect|humanize)/i);
  assert.doesNotMatch(read("frontend/src/components/StudyWritingTools.jsx"), /\/api\/study/, "nothing calls them");
  assert.doesNotMatch(read(".env.example"), /CLEVER_AI_API/, "no settings left for them");
});

// The Writing Tools screen embeds Clever AI's Detector and Humanizer as
// sandboxed frames, compiled with the frontend's esbuild and rendered here.
async function renderTools(props = {}) {
  const require = createRequire(new URL("../frontend/package.json", import.meta.url));
  const esbuild = require("esbuild");
  const result = await esbuild.build({
    stdin: {
      contents: `import { renderToStaticMarkup } from "react-dom/server";
        import StudyWritingTools, { WIDGETS, embedUrl } from "./components/StudyWritingTools.jsx";
        export { WIDGETS, embedUrl };
        export const render = (props) => renderToStaticMarkup(<StudyWritingTools {...props} />);`,
      resolveDir: new URL("../frontend/src/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
      loader: "jsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", loader: { ".css": "empty" }, logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const dir = mkdtempSync(join(tmpdir(), "writing-tools-"));
  try {
    const file = join(dir, "tools.cjs");
    writeFileSync(file, result.outputFiles[0].text);
    const module = createRequire(import.meta.url)(file);
    return { ...module, html: module.render(props) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const DETECTOR_URL = "https://widgets.cleverhumanizer.ai/embed/95f9d2d141d74ec580880c266b813f7b?theme=light";
const frames = (html) => [...html.matchAll(/<div class="writing-tools-widget-wrapper" style="display:(block|none)" data-tab="(\w+)"><iframe ([^>]*)><\/iframe><\/div>/g)]
  .map(([, display, tab, attributes]) => ({ display, tab, attributes }));

test("only the detector is embedded in a sandbox", async () => {
  const { html, WIDGETS, embedUrl } = await renderTools();
  assert.deepEqual(WIDGETS.map((widget) => embedUrl(widget.id)), [DETECTOR_URL]);
  const [detector] = frames(html);
  assert.equal(detector.tab, "detector");
  assert.ok(detector.attributes.includes(`src="${DETECTOR_URL}"`), "the Detector frame's URL");
  for (const { attributes } of [detector]) {
    assert.match(attributes, /loading="lazy"/);
    assert.match(attributes, /sandbox="allow-scripts allow-same-origin allow-forms allow-popups"/);
    assert.doesNotMatch(attributes, /allow-top-navigation|allow-modals/, "nothing more than the four permissions");
    assert.match(attributes, /style="width:100%;height:600px;border:none;display:block"/);
  }
  assert.match(detector.attributes, /title="AI Detector"/);
});

test("Clever AI's script never runs on the page; only verified resize messages from its frames are accepted", () => {
  const component = read("frontend/src/components/StudyWritingTools.jsx");
  assert.doesNotMatch(component, /widget\.js|<script|createElement\(["']script|dangerouslySetInnerHTML/, "no third-party code on the page");
  assert.match(component, /event\.source !== node\.contentWindow \|\| event\.origin !== WIDGET_ORIGIN \|\| event\.data\?\.channel !== channel \|\| event\.data\?\.type !== "clever:resize"/);
  assert.match(component, /postMessage\(\{ type: "clever:init", channel, scheme: "light" \}, WIDGET_ORIGIN\)/, "the init message goes only to the widget's origin");
  assert.match(component, /next >= 100 && next <= 20000/, "heights are bounded");
});

test("the screen keeps the VibhavGPT header and tells people Clever AI handles their text", async () => {
  const { html } = await renderTools({ onBack: () => {} });
  assert.match(html, /Close<\/button>/);
  assert.doesNotMatch(html, /writing-tools__eyebrow|writing-tools__title|VIBHAVGPT WRITING TOOLS/i, "no kicker or duplicate title above the tool");
  assert.doesNotMatch(html, /AI Humanizer/);
  assert.match(html, /<p class="writing-tools__notice">Writing tools run via Clever AI\. Text processed through these tools is handled according to provider guidelines and does not affect your VibhavOS chat history\.<\/p>/);
  assert.doesNotMatch(html, /VibhavOS AI Detector|VibhavOS Humanizer/, "Clever's tools aren't presented as VibhavOS's own");
  assert.match(read("frontend/src/App.jsx"), /writingToolsOpen \? <div className="writing-tools-inline"><StudyWritingTools onBack=/, "it lives in Study mode, in place on the home screen");
});

test("the Privacy Policy discloses that Clever AI processes Writing Tools text", () => {
  const knowledge = read("frontend/src/product-knowledge.js");
  assert.match(knowledge, /Clever AI provides the AI Detector in Study. Text you enter goes directly to Clever AI/);
});

test("each frame sits in a card on the app's paper surface that never cuts the frame short, so the widget's footer shows", async () => {
  // The current look, kept by the owner (2026-11-26): the card takes the theme's paper surface, and its overflow: hidden only rounds the
  // frame's corners because nothing limits the card's height. Read as declared properties per selector, not source text.
  const { declarations } = await import("./support/css-rules.js");
  const css = read("frontend/src/writing-tools.css");
  const card = declarations(css, ".writing-tools-widget-wrapper");
  assert.deepEqual([card["max-width"], card["border-radius"], card.border, card.background, card["box-shadow"]], ["820px", "16px", "1px solid rgba(0, 0, 0, 0.08)", "var(--color-paper-2)", "0 4px 20px rgba(0, 0, 0, 0.06)"]);
  assert.equal(card.overflow, "hidden", "rounded corners");
  assert.equal(card.height ?? null, null, "no fixed height");
  assert.equal(card["max-height"] ?? null, null, "and no height limit, so overflow: hidden never cuts the frame short");
  const notice = declarations(css, ".writing-tools__notice");
  assert.deepEqual([notice.margin, notice["font-size"], notice["line-height"], notice.color, notice["text-align"]], ["14px auto 0", "13px", "1.5", "var(--color-muted)", "center"]);
  assert.doesNotMatch(css, /position: absolute|pointer-events: none|::after|::before/, "no overlay or mask over the frame");
  assert.match(css, /@media \(max-width: 760px\)/, "it adapts to phones, at the app's phone width");
});

test("the tools scroll with the Study home's own column, well past the end of the widget", () => {
  const css = read("frontend/src/writing-tools.css");
  assert.doesNotMatch(css, /\.writing-tools-scroll/, "no scroll area of a screen of its own: the home column scrolls");
  assert.match(read("frontend/src/compact.css"), /\.workspace \.chat:has\(\.writing-tools-inline\) \{ padding-top: clamp\(16px, 4vh, 44px\); \}/, "with the panel open the page starts higher");
  assert.match(css, /\.writing-tools \{[^}]*padding: var\(--space-sm\) var\(--space-md\) 80px;/, "a short top, 80px of room at the bottom");
  assert.doesNotMatch(css, /max-height/, "nothing caps a frame's height");
  assert.match(read("frontend/src/styles.css"), /\.workspace__main\[data-product-mode="study"\] > \.screen,\s*\.workspace__main\[data-product-mode="build"\] > \.screen \{ display: flex; flex: 1; flex-direction: column; min-height: 0; \}/, "the column the scroll area fills");
  const component = read("frontend/src/components/StudyWritingTools.jsx");
  assert.match(component, /\{WIDGETS\.map\(\(widget\) => <WidgetFrame key=\{widget\.tab\}/, "both frames get the resize listener");
  assert.match(component, /setHeight\(next\)/);
});

test("Settings rows and groups have room to breathe on wider screens", () => {
  const css = read("frontend/src/settings.css");
  const block = css.slice(css.lastIndexOf("@media (min-width: 761px) {"));
  assert.match(block, /\.settings-row \{ gap: var\(--space-xs\) var\(--space-md\); padding: var\(--space-md\) var\(--space-lg\); \}/);
  // Slice 6: the same room, from the spacing scale rather than raw pixels.
  assert.match(block, /\.settings-stack \{ gap: var\(--space-xl\); \}/);
  assert.match(block, /\.settings-group__head \{ margin-bottom: var\(--space-sm\); \}/);
  assert.match(block, /\.settings-row__text \{ gap: var\(--space-2xs\); \}/, "help text sits clearly under its label");
});
