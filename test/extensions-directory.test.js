import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { STATUS_FILTERS, availableStatusFilters, groupConnectors, connectorNeedsPermissions } from "../frontend/src/components/extensions/connector-directory.js";
import { COMPARISON_GROUPS } from "../frontend/src/plan-comparison.js";
import { PRODUCT_KNOWLEDGE } from "../frontend/src/product-knowledge.js";
import { connectorState } from "../frontend/src/components/extensions/extension-labels.js";
import { defaultConnectors } from "./support/extensions-fixture.js";

// The Extensions page after its redesign (connector directory and skills), the removed + menu memory switch, and the memory wording.
// This file reads source, styles and data; the behaviour in a browser is in browser-extensions-directory.test.js.
const root = path.resolve(import.meta.dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const JSX = "frontend/src/components/extensions/Extensions.jsx";
const CSS = "frontend/src/components/extensions/extensions-directory.css";
const stripCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const stripJsComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const published = () => defaultConnectors().filter((c) => c.catalogVisible !== false);

// ---- Grouping and the filter ----------------------------------------------------------------------------

test("the list is Connected first, then plain category headings, and a connected connector is listed once", () => {
  const groups = groupConnectors(published());
  assert.equal(groups[0].title, "Connected");
  assert.deepEqual(groups[0].items.map((c) => c.id), ["gmail", "googledrive", "weather", "web_search"]);
  assert.deepEqual(groups.slice(1).map((g) => g.title), ["Productivity", "Communication", "Developer", "Project management", "Data", "Design", "Scheduling", "Media"], "the directory's own category order");
  const ids = groups.flatMap((g) => g.items.map((c) => c.id));
  assert.equal(new Set(ids).size, ids.length, "no connector appears twice");
  assert.equal(ids.length, published().length, "and none is lost");
  for (const group of groups.slice(1)) assert.ok(group.items.every((c) => c.status !== "connected"), `${group.title} holds only connectors that are not connected`);
  assert.equal(new Set(groups.map((g) => g.id)).size, groups.length, "each group has its own id, for its heading");
});

test("there is no Connected group when nothing is connected, and a connector without a category is listed under Other", () => {
  const none = published().map((c) => ({ ...c, status: "disconnected", enabled: false }));
  assert.equal(groupConnectors(none).some((g) => g.title === "Connected"), false);
  const loose = [{ id: "x", name: "X", status: "disconnected" }, { id: "y", name: "Y", category: "Data", status: "disconnected" }];
  assert.deepEqual(groupConnectors(loose).map((g) => g.title), ["Other", "Data"]);
  assert.deepEqual(groupConnectors([]), []);
});

test("a filter is offered only when it would show something, so there is no empty 'Needs permissions'", () => {
  const all = published();
  assert.deepEqual(availableStatusFilters(all).map((o) => o.id), ["all", "connected", "not_connected", "needs_permissions"], "Gmail needs permissions, so all four are offered");
  assert.ok(connectorNeedsPermissions(all.find((c) => c.id === "gmail")));

  const fine = all.map((c) => ({ ...c, missingApps: [], unavailableFeatures: [] }));
  assert.deepEqual(availableStatusFilters(fine).map((o) => o.id), ["all", "connected", "not_connected"], "nothing needs permissions: that option is not there");

  const allConnected = fine.map((c) => (c.id === "slack" ? { ...c, status: "connected" } : { ...c, status: "connected" }));
  assert.deepEqual(availableStatusFilters(allConnected).map((o) => o.id), ["all", "connected"], "nothing is unconnected: Not connected is not there");

  assert.deepEqual(availableStatusFilters(all, { query: "weather" }).map((o) => o.id), ["all", "connected"], "a search narrows the options to what is left");
  assert.deepEqual(availableStatusFilters(all, { query: "github" }).map((o) => o.id), ["all", "not_connected"]);
  assert.deepEqual(availableStatusFilters(all, { query: "zzz" }).map((o) => o.id), ["all"], "nothing matches: only All");
  // The chosen filter is always listed, so the control never shows a value that is not in it.
  assert.ok(availableStatusFilters(all, { query: "zzz", selected: "needs_permissions" }).some((o) => o.id === "needs_permissions"));
  // The filters themselves are unchanged.
  assert.deepEqual(STATUS_FILTERS.map((o) => o.id), ["all", "connected", "not_connected", "needs_permissions"]);
});

// ---- The page's source ----------------------------------------------------------------------------------

// The marketplace redesign (2026-12-12, owner brief): cards carry a quiet state line only when it says something, a small action
// at the upper right, and open their details in a panel. This replaces the 2026-11-26 rule that every card printed "Not connected"
// and the category chips carried counts: a card that is not connected now shows its Connect action, named for the service.
test("each state has a word, drawn by one shared function, and a card shows it only when it says something", () => {
  const all = published();
  const by = (id) => all.find((c) => c.id === id);
  assert.deepEqual(connectorState(by("gmail")), { tone: "warn", label: "Needs permissions" });
  assert.deepEqual(connectorState(by("googledrive")), { tone: "ok", label: "Connected" });
  assert.deepEqual(connectorState(by("weather")), { tone: "ok", label: "Built in" });
  assert.equal(connectorState(by("github")).label, "Not connected");
  for (const [status, label] of [["needs_reconnect", "Needs reconnecting"], ["verification_required", "Verification required"], ["pending_auth", "Waiting for authorization"], ["configuration_required", "Setup required"]]) {
    assert.equal(connectorState({ id: "x", status }).label, label, status);
  }
  assert.equal(connectorState({ id: "x", status: "connected", enabled: false }).label, "Turned off");
  assert.equal(connectorState({ id: "x", availability: "planned" }).label, "Planned");
  for (const connector of all) assert.match(connectorState(connector).label, /[A-Za-z]{4,}/, `${connector.id}: a word, not a colour alone`);
  const jsx = stripJsComments(read(JSX));
  assert.match(jsx, /if \(!state\.label \|\| state\.label === "Not connected"\) return null;/, "no quiet word on a card that is simply not connected: its action says Connect");
  assert.match(jsx, /<span className="ext-card__tag">Planned<\/span>/, "a planned card says Planned");
  // Counts: only the Connected or Installed view carries one; the spoken status line stays for a screen reader.
  assert.match(jsx, /className="ext-seg__count"/);
  assert.doesNotMatch(jsx, /extensions-tabs__badge|extensions-filter-count|ext-chip__count/, "no badge on the tabs and no counts on the categories");
  assert.match(jsx, /<p className="sr-only" role="status" aria-live="polite">/);
  assert.doesNotMatch(jsx, /connectors-empty|empty-skills-panel|border: 1px dashed|dashed/);
});

test("a mark never stands alone: every icon on a card or row comes with its word, at least for a screen reader", () => {
  const jsx = stripJsComments(read(JSX));
  // The check and warning icons beside a state always sit inside .ext-state with the label.
  assert.match(jsx, /<span className="ext-state" data-tone=\{state\.tone\}>\{state\.tone === "warn" \? <AlertTriangle aria-hidden="true" \/> :[\s\S]*?\}\{state\.label\}<\/span>/);
  // The card's upper-right action: a named button, or a state with an sr-only word.
  for (const name of ["`Connect ${name}`", "`Reconnect ${name}`"]) assert.ok(jsx.includes(name), name);
  assert.match(jsx, /data-tone="ok"[^>\n]*title=\{state\.label\}><Check aria-hidden="true" \/><span className="sr-only">\{state\.label\}<\/span>/);
  assert.match(jsx, /\{!enabled && <span className="ext-state" data-tone="off">Off<\/span>\}/, "a skill is marked only when it is off");
  assert.match(jsx, /<h2 className="ext-section__title" id=\{id\}>\{title\}<\/h2>/, "category sections keep their headings");
});

test("every control is named for its service, and the behaviour behind them is unchanged", () => {
  const jsx = stripJsComments(read(JSX));
  const detail = stripJsComments(read("frontend/src/components/extensions/ConnectorDetail.jsx"));
  for (const name of ["Connect ${name}", "Reconnect ${name}", "${name} details", "Manage ${name}"]) assert.ok(jsx.includes("`" + name + "`"), `aria-label ${name}`);
  for (const name of ["Disconnect ${name}", "Use ${name} in chat", "${name} requires owner setup"]) assert.ok(detail.includes("`" + name + "`"), `details: aria-label ${name}`);
  assert.doesNotMatch(jsx, /aria-label=\{`Use \$\{name\} in chat/, "chat settings only appear in details");
  // The same requests, in the same order, with the same confirmation.
  assert.ok(jsx.includes("/initiate`"));
  assert.ok(jsx.includes("/disconnect`"));
  assert.match(jsx, /method: "PATCH",\s*body: JSON\.stringify\(\{ enabled: nextState \}\)/);
  assert.match(jsx, /window\.confirm\(`Disconnect \$\{displayName\}\? Tools from this service will stop being available to your assistant\.`\)/);
  assert.match(jsx, /openConnectorAuthorization\(/);
  assert.match(jsx, /api\("\/api\/connectors\/" \+ connector\.id \+ "\/tools\/" \+ tool, \{ method: "PATCH", body: JSON\.stringify\(\{ enabled \}\) \}\)/, "a tool's switch is the same request");
  // Turning a connector on or off, disconnecting it and its tools live in its details, a dialog opened from the card.
  assert.match(jsx, /<Sheet open=\{Boolean\(detail\)\} onClose=\{\(\) => setDetailId\(null\)\} labelledBy=\{detailHeading\} variant="side">/);
  assert.match(read("frontend/src/components/extensions/Sheet.jsx"), /role="dialog"[\s\S]*aria-modal="true"/);
  assert.match(detail, /<Switch/);
  assert.match(read("frontend/src/components/ui/switch.jsx"), /role="switch"/, "details share the app's one native, named switch");
  assert.match(detail, /const linked = connected && !system;/, "the built-in services still cannot be disconnected");
  assert.match(detail, /\{linked && \(\s*<>[\s\S]*?aria-label=\{`Disconnect \$\{name\}`\}/, "Disconnect is drawn only for a linked account");
  assert.match(detail, /Always asks for your approval first/, "actions are told apart from reads");
});

test("the page has one primary action, Add custom, which holds Create skill and both imports, and templates open in the editor", () => {
  const jsx = stripJsComments(read(JSX));
  assert.equal((jsx.match(/ext-btn--primary/g) ?? []).length, 1, "one filled action");
  assert.match(jsx, /<Plus aria-hidden="true" \/><span>Add custom<\/span>/);
  for (const item of [">Create skill</MenuItem>", ">Import skill file</MenuItem>", ">Import from GitHub</MenuItem>"]) assert.equal(jsx.split(item).length - 1, 1, item);
  assert.doesNotMatch(jsx, /extensions-actions-row/, "no second set of actions");
  assert.doesNotMatch(jsx, /extensions-tabs__badge/, "no count chip on the tab");
  assert.match(jsx, /onClick=\{\(\) => newSkill\(templateDraft\(template\)\)\}/, "a template opens, editable, in the editor before anything is saved");
  assert.match(read("frontend/src/components/extensions/SkillLibrary.jsx"), /export function templateDraft\(/);
});

test("the empty Skills state says what a skill is and what happens in chat, and each sentence is true of the code", () => {
  const jsx = read(JSX);
  const empty = jsx.match(/<div className="ext-empty" role="status" data-empty="skills">([\s\S]*?)<div className="ext-row__actions">/)[1];
  const sentences = [...empty.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => m[1].replace(/&rsquo;/g, "’").trim());
  assert.deepEqual(sentences, [
    "A skill is a set of instructions you save once, such as how you want a weekly update written.",
    "In chat, type @ or / and pick a skill. Its instructions are added to the assistant’s guidance for that reply.",
    "If you pick none, an enabled skill is used only when your message matches what it is for. Turn a skill off to stop that.",
  ], "two or three plain sentences");
  // 1. A skill is saved instructions (plain prompt text, no code).
  const service = read("src/skills/service.js");
  assert.match(service, /Skill instructions are required\./);
  assert.match(service, /declarative prompt instructions only/);
  // 2. In chat the picked skill's instructions go into the assistant's guidance for that reply.
  const chat = read("src/chat/router.js");
  // Stage 5: only the skills chosen for the request reach the model, as untrusted guidance (skills/selection.js).
  const selection = read("src/skills/selection.js");
  assert.match(chat, /const skillsContext = skillsPromptBlock\(skillSelection\);/);
  assert.match(selection, /<SelectedSkills>\nThese skills were chosen for this request/);
  // 3. The picker is the slash in the message box.
  assert.match(read("frontend/src/composer-mentions.js"), /detectSkillSlash/);
  assert.match(read("frontend/src/components/composer/ComposerMentions.jsx"), /detectMentionTrigger/);
  // 4. With none picked, only an enabled skill the message matches is used; a disabled one never is (test/skills-selection.test.js).
  assert.match(selection, /const automaticAllowed = \(skill\) => Boolean\(skill\.enabled\) && skill\.settings\?\.automatic !== false;/);
  assert.match(selection, /const automaticFor = \(skill, lookup\) => automaticAllowed\(skill\) && \(!lookup \|\| servesLookups\(skill\)\);/);
  assert.match(selection, /\.filter\(\(skill\) => automaticFor\(skill, lookup\) && !used\.some/);
  assert.match(selection, /\.filter\(\(\{ score \}\) => score >= AUTO_THRESHOLD\)/);
  assert.doesNotMatch(sentences.join(" "), /\b(?:leverage|seamless|robust|powerful|unlock|supercharge|effortless|cutting-edge|revolutionary|elevate)\b/i);
});

test("the page keeps its stable hooks and the shared styles the Settings connectors page still uses", () => {
  const jsx = read(JSX);
  for (const hook of ['className="page page--wide extensions-page"', "extensions-back", 'role="tablist"', "extensions-tabs__tab", "skills-library", 'kind === "connectors"', 'kind === "skills"']) assert.ok(jsx.includes(hook), hook);
  const shared = read("frontend/src/components/extensions/extensions.css");
  for (const rule of [".connector-row", ".status-badge", ".connectors-list", ".skill-dialog", ".skill-dropzone", ".service-logo"]) assert.ok(shared.includes(rule), `${rule} is still there for the pages and dialogs that use it`);
  for (const gone of [".category-pill", ".extension-card", ".extensions-filter-btn", ".empty-skills-panel", ".skill-row {"]) assert.equal(shared.includes(gone), false, `${gone} is gone`);
  const settings = read("frontend/src/components/ConnectorsSettings.jsx");
  assert.match(settings, /className="connector-row"|className=\{`connector-row/, "Settings > Connectors still renders its own rows");
  assert.match(settings, /<Switch\b/, "and its on/off control is the shared switch");
});

// ---- The stylesheet ------------------------------------------------------------------------------------

test("the stylesheet uses theme tokens only: every var() exists, and no raw colour, length, shadow or stripe is written", () => {
  const css = stripCssComments(read(CSS));
  const theme = read("frontend/src/theme/vibhav.css");
  const defined = new Set([...theme.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  const used = new Set([...css.matchAll(/var\((--[a-z0-9-]+)/gi)].map((m) => m[1]));
  for (const token of used) assert.ok(defined.has(token), `${token} is defined in the theme`);
  for (const token of ["--hit-min", "--gap-hit", "--ring-width", "--ring-offset", "--logo-md", "--page-narrow", "--switch-width", "--switch-height", "--switch-knob", "--switch-inset", "--switch-travel", "--skill-meta-column", "--veil-hover", "--veil-press", "--veil-fill", "--dur-spin", "--color-warn"]) {
    assert.ok(defined.has(token), `${token} was added to the theme before the stylesheet used it`);
  }
  const body = css.replace(/@media[^{]*\{/g, "{"); // a breakpoint is a media query, which cannot read a token
  assert.doesNotMatch(body, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "no raw colour");
  assert.doesNotMatch(body, /(?<![\w-])-?\d*\.?\d+(?:px|rem|em|ms|s)\b/, "no raw length or duration: each is a token");
  assert.doesNotMatch(css, /box-shadow|text-shadow|drop-shadow/, "no shadows");
  assert.doesNotMatch(css, /border-(?:left|inline-start)\s*:/, "no stripe on a row");
  assert.doesNotMatch(css, /dashed|dotted/, "no dashed box");
  assert.doesNotMatch(css, /!important/);
  assert.doesNotMatch(css, /transition\s*:\s*all\b|transition-property\s*:\s*all\b/, "no transition: all");
});

test("only transform and opacity animate, and nothing moves under reduced motion", () => {
  const css = stripCssComments(read(CSS));
  const props = [...css.matchAll(/transition\s*:\s*([^;]+);/g)].flatMap((m) => m[1].split(",").map((part) => part.trim().split(/\s+/)[0])).filter((p) => p && p !== "none");
  assert.ok(props.length >= 6, "there are transitions");
  for (const prop of props) assert.ok(["transform", "opacity"].includes(prop), `transition on ${prop} is only transform or opacity`);
  for (const frames of css.matchAll(/@keyframes\s+[\w-]+\s*\{([\s\S]*?\})\s*\}/g)) assert.match(frames[1], /^\s*(?:to|from|\d+%)\s*\{\s*transform:/, "keyframes move only a transform");
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /transition: none;/);
  assert.match(reduced, /\.ext-spin \{ animation: none; \}/);
  for (const selector of [".ext-btn", ".ext-btn::before", ".ext-btn__chevron", ".ext-select__control", ".extensions-tabs__tab::after"]) assert.ok(reduced.includes(selector), `${selector} stops moving`);
  const switchCss = stripCssComments(read("frontend/src/components/ui/switch.css"));
  for (const m of switchCss.matchAll(/transition\s*:\s*([^;]+);/g)) for (const part of m[1].split(",")) assert.ok(["transform", "none"].includes(part.trim().split(/\s+/)[0]), `the switch moves only its knob: ${part.trim()}`);
  assert.match(switchCss, /prefers-reduced-motion: reduce\)[^}]*\.ui-switch__track::after[^}]*transition: none/, "and its knob stops under reduced motion");
});

test("every control has all eight states, with a solid ring of at least 2px", () => {
  const css = stripCssComments(read(CSS));
  const rule = (selector) => css.split("}").map((r) => r.trim()).filter((r) => r.startsWith(selector)).join("} ");
  for (const [name, base] of [["button", ".ext-btn"], ["filter", ".ext-select__control"]]) {
    for (const [state, selector] of [
      ["hover", `${base}:hover`], ["focus-visible", `${base}:focus-visible`], ["active", `${base}:active`], ["disabled", `${base}:disabled`],
    ]) assert.ok(css.includes(selector), `${name}: ${state} (${selector})`);
  }
  assert.ok(css.includes('.ext-btn[aria-busy="true"]') && css.includes('.ext-select__control[aria-busy="true"]'), "loading");
  assert.ok(css.includes('.ext-btn[data-state="error"]') && css.includes('.ext-select__control[aria-invalid="true"]'), "error");
  assert.ok(css.includes('.ext-btn[data-state="success"]') && css.includes('.ext-select__control[data-state="success"]'), "success");
  assert.match(rule(".ext-btn:focus-visible"), /outline: var\(--ring-width\) solid var\(--color-focus\);/, "a solid ring");
  assert.match(rule(".ext-btn:disabled"), /cursor: not-allowed/);
  assert.match(rule(".ext-btn:active"), /transform: scale\(var\(--press-scale\)\)/);
  assert.match(rule(".ext-btn {"), /min-height: var\(--hit-min\);[\s\S]*min-width: var\(--hit-min\)/, "a 44px target");
  assert.match(css, /\.ext-btn::before \{[^}]*opacity: 0;/, "hover and press fade an overlay, so only opacity animates");
  // The theme's ring is 2px, and a control is 44px.
  const theme = read("frontend/src/theme/vibhav.css");
  assert.match(theme, /--ring-width: 2px;/);
  assert.match(theme, /--hit-min: 44px;/, "in px: the desktop type scale shrinks rem, and a target must not shrink with it");
  assert.match(theme, /--gap-hit: 8px;/);
  assert.match(css, /\.ext-row__actions \{[^}]*gap: var\(--gap-hit\)/, "neighbouring controls are 8px apart");
});

test("the accent is a fill for the one primary action and the focus ring, never small text", () => {
  const css = stripCssComments(read(CSS));
  const accentLines = css.split("\n").filter((l) => /--color-accent\b(?!-)/.test(l));
  for (const line of accentLines) assert.doesNotMatch(line, /(?<![\w-])color\s*:\s*var\(--color-accent\)/, `accent is not a text colour: ${line.trim()}`);
  // The primary button and an on switch both use the accent as a fill.
  const fills = [...css.matchAll(/([^{}]+)\{[^}]*background:\s*var\(--color-accent\)/g)].map((m) => m[1].trim());
  assert.deepEqual(fills, [".ext-btn--primary"]);
  assert.match(stripCssComments(read("frontend/src/components/ui/switch.css")), /\.ui-switch input:checked \+ \.ui-switch__track[^{]*\{[^}]*background: var\(--color-accent\)/, "an on switch is the other accent fill");
  const jsx = read(JSX);
  assert.equal((jsx.match(/ext-btn--primary/g) ?? []).length, 1, "one filled primary action in the page");
});

// ---- Tokens: contrast in both skies -------------------------------------------------------------------

const hex = (value) => { const n = parseInt(value.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const luminance = ([r, g, b]) => { const c = [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [luminance(hex(a)), luminance(hex(b))].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

test("the warning colour reads at 4.5:1 on its own tint and on the paper, in both skies", () => {
  const theme = read("frontend/src/theme/vibhav.css");
  const values = (name) => [...theme.matchAll(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6});`, "g"))].map((m) => m[1]);
  // The dark sky is defined before the light one in the theme.
  const [warnDark, warnLight] = values("--color-warn");
  const [softDark, softLight] = values("--color-warn-soft");
  const [paperDark, paperLight] = values("--color-paper");
  assert.ok(warnDark && warnLight && softDark && softLight && paperDark && paperLight, "all six values found");
  for (const [sky, warn, soft, paper] of [["dark", warnDark, softDark, paperDark], ["light", warnLight, softLight, paperLight]]) {
    assert.ok(ratio(warn, soft) >= 4.5, `${sky}: warning on its tint ${ratio(warn, soft).toFixed(1)}:1`);
    assert.ok(ratio(warn, paper) >= 4.5, `${sky}: warning on the paper ${ratio(warn, paper).toFixed(1)}:1`);
  }
});

// ---- The memory switch and the memory wording ------------------------------------------------------------

test("the + menu has no memory switch and the composer no longer reads or sends a per-chat memory choice", () => {
  const app = stripJsComments(read("frontend/src/App.jsx"));
  // "Use memory when answering" is the account-wide Settings switch (Slice 3), not the removed per-chat one.
  assert.doesNotMatch(app, /Use memory(?! when answering)|useMemoryChosen|setUseMemory|memoryAccountOn|\buseMemory\b/, "none of the switch's code is left");
  // The menu: Photos, Files, then one step each for the writing tools, skills, connectors and response style where they apply, with the
  // divider drawn only when one of them follows.
  assert.match(app, /const responseStyleSupported = mode !== "study" && preferencesLoaded/);
  const menu = app.slice(app.indexOf(">Photos</MenuItem>"), app.indexOf("</Menu>", app.indexOf(">Photos</MenuItem>")));
  assert.match(menu, />Files<\/MenuItem>/);
  // The divider is drawn only when a step follows it, so it is never left dangling; there is no web-search switch to follow it.
  assert.match(menu, />Files<\/MenuItem>\s*\{\(onOpenWritingTools \|\| showSkills \|\| showConnectors \|\| responseStyleSupported\) && <MenuSeparator \/>\}/, "no divider left dangling");
  assert.doesNotMatch(menu, /automaticWebSearch|Automatic web search/);
  assert.doesNotMatch(menu, /Brain size=\{16\} \/>\} description=\{memory/);
});

test("memory itself still works: Settings can turn it off, the Memory page lists and deletes it, and the server still honours a per-chat choice", () => {
  const app = read("frontend/src/App.jsx");
  assert.match(app, /<SettingsGroup title="How memory works"/);
  // Slice 3: using memories and saving new ones are separate Settings switches.
  assert.match(app, /label="Use memory when answering"/, "the Settings switch for using memory");
  assert.match(app, /label="Save new memories"/, "the Settings switch for saving memory");
  assert.match(app, /Clear all memory/, "the Memory page");
  const router = read("src/memory/router.js");
  assert.match(router, /memoryRouter\.delete\("\/:id"/, "delete one");
  assert.match(router, /memoryRouter\.delete\("\/"/, "delete all");
  assert.match(router, /memoryRouter\.put\("\/settings"/, "turn it off");
  // The per-conversation value is kept on the server (not deleted): a chat that was set to Off stays Off.
  const chat = read("src/chat/router.js");
  assert.match(chat, /requestedUseMemory/);
  assert.match(read("src/db/schema.js"), /useMemory: boolean\("use_memory"\)/);
  assert.ok(fs.existsSync(path.join(root, "test/chat-use-memory.test.js")), "and its tests remain");
});

test("the public memory statement matches the product: turn it off or delete it, and no copy claims a per-chat control", () => {
  const row = COMPARISON_GROUPS.find((g) => g.title === "Every plan").rows.find((r) => /^Memory/.test(r.label));
  assert.equal(row.label, "Memory you can turn off or delete");
  assert.deepEqual(row.values, [true, true, true, true]);
  const free = PRODUCT_KNOWLEDGE.plans.find((p) => p.id === "free").details.join(" ");
  assert.match(free, /Every plan can search its past chats, turn memory off or delete what it has saved, and add an optional location for local answers\./);
  for (const file of ["frontend/src/plan-comparison.js", "frontend/src/product-knowledge.js", "frontend/src/public-pages.js", "frontend/src/credits-copy.js", "frontend/src/Legal.jsx", "frontend/src/onboarding.js", "frontend/public/home/index.html"]) {
    assert.doesNotMatch(stripJsComments(read(file)), /memory[^.]{0,40}(?:single|one|this|each|per) (?:chat|conversation)|(?:single|one|this|each|per) (?:chat|conversation)[^.]{0,40}memory|also for a single chat/i, `${file} does not claim per-chat memory control`);
  }
});

// ---- Links -----------------------------------------------------------------------------------------------

test("links in text take the theme's link class, not the browser's default blue", () => {
  const link = read("frontend/src/styles.css").match(/\.link \{[^}]*\}/)[0];
  assert.match(link, /color: var\(--color-accent-text\);/);
  assert.match(read("frontend/src/components/LocationSettings.jsx"), /<a className="link" href="https:\/\/www\.geonames\.org\/"/);
  const card = read("frontend/src/components/ActionApprovalCard.jsx");
  assert.match(card, /const link = providerFileLink\(action\.result\);/);
  assert.match(card, /<a className="link" href=\{link\}/);
  assert.match(read("frontend/src/components/ConnectorsSettings.jsx"), /<a className="link" href=\{manualAuthLink\}/);
  // Extensions shows it as the shared Banner's one action: a button-styled link, never the browser's default blue.
  assert.match(read(JSX), /action=\{<a className="btn btn--secondary" href=\{manualAuthLink\}/);
});
