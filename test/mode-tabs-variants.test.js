// The workspace tabs (Chat | Image | Build, the "notch" variant) and the Chat | Study switcher (the "study" variant), as declared CSS
// properties per selector (test/support/css-rules.js), not source text. Updated 2026-11-26 to the current design, which the owner
// accepted: the notch holds three tabs whose width follows --tab-count, and the Study switcher's track matches the notch's own
// (var(--surface-2)), no longer a white block. Which tabs each control renders is checked in the browser (test/browser-app-wiring.test.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { declarations, readCss } from "./support/css-rules.js";

const mobileCss = readCss("frontend/src/mobile.css");
const chatRefCss = readCss("frontend/src/chat-reference.css");
const appJsx = fs.readFileSync(path.resolve("frontend/src/App.jsx"), "utf8");
const tokensCss = () => fs.readFileSync(path.resolve("frontend/src/theme/vibhav.css"), "utf8");

test("mode tabs variants: the workspace notch is one sliding-thumb pill, sized by its number of tabs", () => {
  const notch = declarations(mobileCss, ".mode-tabs--notch");
  assert.equal(notch.display, "grid");
  assert.equal(notch["grid-template-columns"], "repeat(var(--tab-count), minmax(0, 1fr))", "equal columns, one per tab");
  assert.equal(notch.width, "min(100%, calc(90px * var(--tab-count)))", "90px per tab, never wider than the space");
  assert.equal(notch["border-radius"], "var(--r-pill, 9999px)");
  assert.equal(declarations(mobileCss, ".mode-tabs--notch::before").transform, "translateX(calc(100% * var(--tab-index)))", "the thumb slides to the selected tab");
  const tab = declarations(mobileCss, ".mode-tabs--notch .mode-tabs__tab");
  assert.deepEqual([tab.height, tab["font-weight"], tab["justify-content"]], ["32px", "600", "center"], "labels are centred in 32px tabs");
  // The workspace header's own notch (chat-reference.css) uses the same geometry.
  const header = declarations(chatRefCss, ".workspace .mode-tabs--notch");
  assert.deepEqual([header.display, header["grid-template-columns"], header.width], ["grid", "repeat(var(--tab-count), minmax(0, 1fr))", "min(100%, calc(90px * var(--tab-count)))"]);
  assert.equal(declarations(chatRefCss, ".workspace .mode-tabs--notch::before").transform, "translateX(calc(100% * var(--tab-index)))");
});

test("mode tabs variants: Chat | Study is a segmented control on the notch's own track, with a sliding thumb and 44px segments", () => {
  const study = declarations(mobileCss, ".mode-tabs--study");
  assert.equal(study["--seg-surface"], "var(--surface-2)", "the same track as the workspace notch");
  assert.equal(study.background, "var(--seg-surface)", "the container paints the segment surface");
  assert.equal(study.padding, "var(--seg-pad)", "segments are padded evenly");
  assert.equal(study["border-radius"], "var(--r-pill, 9999px)");
  assert.equal(declarations(mobileCss, ".mode-tabs--study::before").transform, "translateX(calc(var(--tab-index, 0) * 100%))", "the thumb slides, so switching never reflows");
  assert.equal(declarations(mobileCss, ".mode-tabs--study .mode-tabs__tab")["min-height"], "44px", "each segment is a 44px touch target");
  assert.equal(declarations(mobileCss, '.mode-tabs--study .mode-tabs__tab[aria-selected="true"]')["font-weight"], "650", "selection is also carried by weight, not colour alone");
  assert.equal(declarations(mobileCss, ".mode-tabs--study::before", { media: "(prefers-reduced-motion: reduce)" }).transition, "none", "thumb motion respects reduced motion");
  // Under the composer: the container keeps its surface (only the tabs inside are transparent, so the thumb shows), and its row reserves
  // its height so the page does not jump.
  assert.notEqual(declarations(chatRefCss, ".workspace .start-below .mode-tabs--study").background, "transparent");
  assert.equal(declarations(chatRefCss, ".workspace .start-below__tabs")["min-height"], "50px");
});

test("mode tabs variants: Chat | Image keeps its original pre-6.1 pill, and Chat | Study wears the same treatment in both skies", () => {
  // Restored after Slice 6.1: the notch is the workspace's original (a --ref-row track, a --ref-seg thumb by day, --ref-composer by night,
  // with their own shadows), and Chat | Study takes those same values. The 6.1 ink-tint tokens are gone.
  assert.doesNotMatch(tokensCss(), /--pill-(track|thumb|edge)/, "the 6.1 pill tokens are removed");
  for (const css of [mobileCss, chatRefCss]) assert.doesNotMatch(css, /--pill-/);
  assert.match(chatRefCss, /\.workspace \.mode-tabs--notch \{[^}]*border-radius: 20px;\s*background: var\(--ref-row\);\s*box-shadow: inset 0 1px 2px rgb\(0 0 0 \/ 0\.05\), 0 1px 2px rgb\(0 0 0 \/ 0\.03\);/s);
  assert.match(chatRefCss, /\.workspace \.mode-tabs--notch::before \{[^}]*border-radius: 17px;\s*background: var\(--ref-seg\);\s*box-shadow: 0 1px 3px rgb\(0 0 0 \/ 0\.12\), 0 0 0 1px rgb\(0 0 0 \/ 0\.04\);/s);
  assert.match(chatRefCss, /:root:not\(\[data-theme="light"\]\) \.workspace \.mode-tabs--notch::before \{\s*background: var\(--ref-composer\);/);
  // Chat | Study: the same four values, by day and by night.
  assert.match(chatRefCss, /\.workspace \.mode-tabs--study \{\s*--seg-surface: var\(--ref-row\);\s*--seg-line: transparent;\s*--seg-shadow: inset 0 1px 2px rgb\(0 0 0 \/ 0\.05\), 0 1px 2px rgb\(0 0 0 \/ 0\.03\);\s*--seg-thumb: var\(--ref-seg\);\s*--seg-thumb-shadow: 0 1px 3px rgb\(0 0 0 \/ 0\.12\), 0 0 0 1px rgb\(0 0 0 \/ 0\.04\);/);
  assert.match(chatRefCss, /:root:not\(\[data-theme="light"\]\) \.workspace \.mode-tabs--study \{[^}]*--seg-thumb: var\(--ref-composer\);/s);
  assert.match(mobileCss, /\.mode-tabs--study::before \{[^}]*box-shadow: var\(--seg-thumb-shadow\);/s, "the study thumb takes the notch's raised shadow");
  for (const css of [mobileCss, chatRefCss]) assert.doesNotMatch(css, /--seg-surface:\s*(#fff|white|var\(--color-paper)/i, "never a paper or white block");
});

test("mode tabs variants: Accessibility, keyboard focus, and layout hierarchy", () => {
  // Focus visible styling exists for both variants
  assert.match(mobileCss, /\.mode-tabs--notch\s+\.mode-tabs__tab:focus-visible/s, "notch tab has focus-visible");
  assert.match(mobileCss, /\.mode-tabs--study\s+\.mode-tabs__tab:focus-visible/s, "study tab has focus-visible");

  // Layout hierarchy in App.jsx: WorkspaceNotice mounted before mode-tabs-bar
  const workspaceNoticeIndex = appJsx.indexOf("<WorkspaceNotice");
  const modeTabsBarIndex = appJsx.indexOf('className="mode-tabs-bar"');
  assert.ok(workspaceNoticeIndex > 0, "WorkspaceNotice is mounted in workspace");
  assert.ok(modeTabsBarIndex > 0, "mode-tabs-bar is mounted in workspace");
  assert.ok(
    workspaceNoticeIndex < modeTabsBarIndex,
    "WorkspaceNotice is mounted before mode-tabs-bar in JSX flow, preventing collision",
  );
});
