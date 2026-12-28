import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HISTORY_FILTER_MIN, groupHistory, historyBucket, matchesHistoryFilter } from "../frontend/src/sidebar-history.js";

// Batch 3B #31: the sidebar history is grouped by day, filterable by title, and its sections fold.
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const NOW = new Date(2026, 11, 8, 15, 0).getTime();
const at = (days, hour = 10) => new Date(2026, 11, 8 - days, hour).toISOString();

test("conversations fall into Today, Yesterday, Previous 7 days, Previous 30 days and Older", () => {
  assert.equal(historyBucket(at(0, 1), NOW), "Today");
  assert.equal(historyBucket(at(1, 23), NOW), "Yesterday");
  assert.equal(historyBucket(at(6), NOW), "Previous 7 days");
  assert.equal(historyBucket(at(20), NOW), "Previous 30 days");
  assert.equal(historyBucket(at(90), NOW), "Older");
  assert.equal(historyBucket(null, NOW), "Older", "a missing date is never shown as recent");
  assert.equal(historyBucket("not a date", NOW), "Older");
});

test("grouping keeps the list's own order and makes one run per label", () => {
  const items = [{ id: "a", updatedAt: at(0) }, { id: "b", updatedAt: at(0, 2) }, { id: "c", updatedAt: at(1) }, { id: "d", updatedAt: at(40) }];
  const groups = groupHistory(items, NOW);
  assert.deepEqual(groups.map((g) => [g.label, g.items.map((i) => i.id)]), [["Today", ["a", "b"]], ["Yesterday", ["c"]], ["Older", ["d"]]]);
  assert.deepEqual(groupHistory([], NOW), []);
});

test("the filter matches every word of the title, ignoring case and accents", () => {
  const chat = { title: "Résumé review for the Physics internship" };
  assert.equal(matchesHistoryFilter(chat, "resume physics"), true);
  assert.equal(matchesHistoryFilter(chat, "RÉSUMÉ"), true);
  assert.equal(matchesHistoryFilter(chat, "physics chemistry"), false);
  assert.equal(matchesHistoryFilter(chat, "   "), true, "an empty filter shows everything");
  assert.equal(matchesHistoryFilter({ title: "" }, "untitled"), true, "an untitled chat matches the name it is shown with");
  assert.equal(HISTORY_FILTER_MIN, 6);
});

test("the library folds its sections and groups rows by day; finding a chat is the header's search, not a second filter", () => {
  const library = read("../frontend/src/components/ConversationLibrary.jsx");
  assert.match(library, /aria-expanded=\{!isFolded\(section\)\} aria-controls=\{controls\}/);
  assert.match(library, /<div className="library__fold-body" id=\{projectsId\} hidden=\{isFolded\("projects"\)\}>/);
  assert.match(library, /<div className="library__rows" data-scroll="history" id=\{recentId\} hidden=\{isFolded\("recent"\)\}>/);
  // The redesign of 2026-12-12 removed the inline title filter: the sidebar's search (Ctrl or Cmd K) searches every chat.
  assert.doesNotMatch(library, /Filter \$\{heading|library__filter/, "one search, not two");
  assert.match(library, /\{datedRows\(unfiled\)\}/);
  const sidebar = read("../frontend/src/components/Sidebar.jsx");
  assert.match(sidebar, /\{groupHistory\(conversations\)\.map\(\(group\) => \(/, "Image and Build history are grouped the same way");
});

test("the selected row is a quiet tint with no stripe at its edge, outlined in forced colours", () => {
  const css = read("../frontend/src/sidebar-identity.css");
  assert.doesNotMatch(css, /data-active\]::before \{[^}]*width: 3px/, "no accent stripe");
  const nav = read("../frontend/src/nav.css");
  assert.match(nav, /\.workspace \.sidebar \.sb-row\[data-active\] \{ background: var\(--sb-active\);/);
  assert.match(nav, /\.workspace \.sidebar \.conversation-item\[data-active\] \{ background: var\(--sb-active\); \}/);
  assert.match(css, /@media \(forced-colors: active\) \{[^@]*\.conversation-item\[data-active\] \{ outline: 1px solid Highlight;/, "visible when tints are not");
  assert.match(css, /@media \(max-width: 760px\) \{[^@]*-webkit-line-clamp: 2;/, "phones give long titles two lines");
  assert.match(css, /\.library__fold, \.library__filter-clear \{ width: 44px; height: 44px;/, "44px touch targets on phones");
  assert.match(read("../frontend/src/App.jsx"), /import "\.\/usage-limits\.css";\nimport "\.\/sidebar-identity\.css";/, "loaded after the reference rules");
});
