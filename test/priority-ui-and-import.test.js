import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const FIXES_ROOT = path.resolve(".");

test("Track 1: Public navigation is compact on desktop and menu sheet is strictly hidden", () => {
  const publicPagesCss = fs.readFileSync(path.join(FIXES_ROOT, "frontend/src/public-pages.css"), "utf8");
  const homeHtml = fs.readFileSync(path.join(FIXES_ROOT, "frontend/public/home/index.html"), "utf8");
  const publicNavJsx = fs.readFileSync(path.join(FIXES_ROOT, "frontend/src/components/PublicNav.jsx"), "utf8");

  // 1. Desktop hides public sheet, div.sheet, #site-sheet, and menu-toggle with !important
  assert.match(
    publicPagesCss,
    /@media\s*\(min-width:\s*768px\)\s*\{[\s\S]*?\.public-sheet[\s\S]*?display:\s*none\s*!important/i,
    "Desktop media query strictly hides .public-sheet with !important"
  );
  assert.match(
    publicPagesCss,
    /@media\s*\(min-width:\s*768px\)\s*\{[\s\S]*?#site-sheet[\s\S]*?display:\s*none\s*!important/i,
    "Desktop media query strictly hides #site-sheet with !important"
  );
  assert.match(
    publicPagesCss,
    /@media\s*\(min-width:\s*768px\)\s*\{[\s\S]*?\.menu-toggle[\s\S]*?display:\s*none\s*!important/i,
    "Desktop media query hides .menu-toggle with !important"
  );

  // 2. Hidden attribute has !important display: none
  assert.match(
    publicPagesCss,
    /\[hidden\]\s*\{[\s\S]*?display:\s*none\s*!important/i,
    "[hidden] rule uses display: none !important to prevent class specificity override"
  );

  // 3. The homepage's phone menu (redesigned 2026-11-20: a nav#site-menu under the header) starts hidden, and is strictly hidden on a
  //    desktop by the same breakpoint its links appear at.
  assert.match(homeHtml, /<nav class="site-menu" id="site-menu"[^>]*hidden>/, "the homepage menu starts hidden");
  assert.match(homeHtml, /@media \(min-width:861px\)\{\.site-menu\{display:none!important\}\}/, "the homepage menu is strictly hidden on a desktop");

  // 4. Resize listener closes the homepage menu when the window reaches the desktop layout (above 860px)
  assert.match(homeHtml, /window\.innerWidth\s*>\s*860/, "home/index.html has a resize listener closing the menu at the desktop breakpoint");
  assert.match(publicNavJsx, /window\.innerWidth\s*>=\s*768/, "PublicNav.jsx has resize listener closing sheet at 768px");

  // 5. Escape and outside click listeners in PublicNav.jsx
  assert.match(publicNavJsx, /e\.key\s*===\s*["']Escape["']/, "PublicNav handles Escape keydown");
  assert.match(publicNavJsx, /aria-controls=["']site-sheet["']/, "Menu toggle has aria-controls='site-sheet'");
});

test("Track 2: Chat controls consolidated in composer only (no floating duplicate header)", () => {
  const appJsx = fs.readFileSync(path.join(FIXES_ROOT, "frontend/src/App.jsx"), "utf8");

  // 1. No floating top selector container or ChatHeader in chat DOM
  assert.doesNotMatch(appJsx, /<div className=\"chat-top-selector-container\">/, "No floating chat-top-selector-container");
  assert.doesNotMatch(appJsx, /<ChatHeader\b/, "No ChatHeader rendered above greeting in App.jsx");

  // 2. Exactly one model selector in the composer: the trigger that opens the centered model picker (2026-11-14), not a dropdown.
  assert.equal((appJsx.match(/<ModelTrigger /g) || []).length, 1, "Exactly one model trigger in App.jsx");
  assert.doesNotMatch(appJsx, /className=\"composer__model\"/, "the old dropdown selector is gone");

  // 3. Exactly one thinking control shows in the composer: checked on the rendered app (test/browser-app-wiring.test.js), since the house
  //    models' control and the marketplace models' control are two elements in the source that never show together.
});

test("Track 3: no cyan/blue cloud background; the light sky is plain white and the dark ground is navy", () => {
  const cosmosCss = fs.readFileSync(path.join(FIXES_ROOT, "frontend/src/cosmos.css"), "utf8");
  const vibhavCss = fs.readFileSync(path.join(FIXES_ROOT, "frontend/src/theme/vibhav.css"), "utf8");

  // 1. cosmos.css no longer uses sky-blue for its sky gradients
  assert.doesNotMatch(
    cosmosCss,
    /color-mix\(in srgb, var\(--color-sky-blue\) 20%, transparent\)/,
    "cosmos.css does not use var(--color-sky-blue) 20% cloud gradient"
  );

  // 2. The light sky is plain white (owner decision, 2026-11-14): no peach, amber or rose undertones.
  for (const warm of ["#fdede2", "#fbf2e3", "#f8e8ea", "#fbf9f5"]) {
    assert.doesNotMatch(cosmosCss, new RegExp(warm), `cosmos.css has no ${warm}`);
    assert.doesNotMatch(vibhavCss, new RegExp(warm), `vibhav.css has no ${warm}`);
  }

  // 3. The dark page-wash ends in deep navy (owner decision, 2026-12-26: a blue theme).
  assert.match(vibhavCss, /#080a10/, "vibhav.css dark mode page-wash includes the deep navy base");
});

test("Track 4 & 5: Skills import UI labels and copy", () => {
  // The importer (SkillImport.jsx) and the editor (SkillEditor.jsx) are their own files since the redesign of 2026-12-12.
  const extJsx = ["Extensions.jsx", "SkillImport.jsx", "SkillEditor.jsx"].map((file) => fs.readFileSync(path.join(FIXES_ROOT, "frontend/src/components/extensions", file), "utf8")).join("\n");

  // 1 to 3. The buttons, the form's field labels, the approval copy and the accepted file types are checked on the rendered page
  //    (test/browser-app-wiring.test.js). Only the jargon check stays here, because it must hold for every string in the file.
  assert.doesNotMatch(extJsx, /New Declarative Skill/, "Purged 'New Declarative Skill' jargon");
  assert.doesNotMatch(extJsx, /consequential external mutations/, "Purged 'consequential external mutations' jargon");
  assert.match(extJsx, /className="ext-drop"/, "Dropzone element present");
  assert.match(extJsx, /Confirm import/, "Confirm import button present in preview stage");
});

