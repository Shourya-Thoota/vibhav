// The generating tile in Image mode (ImageWorkspace.jsx): the spinner, "Generating · 5s" and the typical time used to run together on one
// line ("Generating · 5sUsually 15 to 60 seconds", owner report 2026-12-19). They are spaced, and the typical time sits on its own line.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync("frontend/src/studio.css", "utf8");
const rule = (selector) => css.match(new RegExp(`${selector.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

test("the label spaces the spinner and the elapsed time", () => {
  const label = rule(".studio-tile__pending-label");
  assert.match(label, /display:\s*flex/);
  assert.match(label, /column-gap:\s*8px/);
  assert.match(label, /align-items:\s*center/);
});

test("the typical time is on its own line, lined up with the text", () => {
  const hint = rule(".studio-tile__pending-label small");
  assert.match(hint, /flex-basis:\s*100%/);
  assert.match(hint, /padding-left:\s*calc\(var\(--vg-loader-size, 14px\) \+ 8px\)/);
});

test("the tile still renders the spinner, the elapsed time and the hint", () => {
  const jsx = readFileSync("frontend/src/components/ImageWorkspace.jsx", "utf8");
  assert.match(jsx, /<span className="studio-tile__pending-label"><span className="vg-loader" aria-hidden="true" \/><GeneratingElapsed startedAt=\{pending\.startedAt\} \/><small>\{IMAGE_TYPICAL_HINT\}<\/small><\/span>/);
});
