import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Web search is part of every chat: no switch, searched when a message needs it. Picking the web search connector still forces a
// search, a message that declines it is honoured, and the composer shows progress during a search.
process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the composer has no web search switch and sends no search flags: search is part of every chat", () => {
  const app = read("frontend/src/App.jsx");
  assert.doesNotMatch(app, /setWebSearch|webToggle|const \[webSearch/);
  assert.doesNotMatch(app, /<span>Web<\/span>|aria-label="Web search"|aria-label="Turn off web search"|Web search<small>/);
  const payload = app.slice(app.indexOf("const reply = await streamChat("), app.indexOf("const reply = await streamChat(") + 900);
  assert.doesNotMatch(payload, /\bautomaticWebSearch\b|\bwebSearch\b/);
  assert.doesNotMatch(app, /Automatic web search|toggleAutomaticWebSearch|vibhavgpt-auto-web-search/);
  for (const sheet of ["styles.css", "mobile.css", "planetary.css"]) {
    assert.doesNotMatch(read(`frontend/src/${sheet}`), /pill-toggle|composer__tools?\b|add-sheet__switch/, `${sheet} keeps no styles for the removed controls`);
  }
});

test("searching still starts on its own, and the live status still says so", async () => {
  const { requiresFreshWebSearch } = await import("../src/chat/web-search.js");
  assert.equal(requiresFreshWebSearch("What is the latest news on the Mars mission today?"), true);
  assert.equal(requiresFreshWebSearch("Explain photosynthesis"), false);
  assert.equal(requiresFreshWebSearch("What is the latest news on the Mars mission? Do not search."), false);
  const router = read("src/chat/router.js");
  assert.match(router, /const noWebSearch = braveDisabled \|\| declinesWebSearch\(content\);/);
  assert.match(router, /const automaticWebSearch = true;/);
  assert.match(router, /const webSearchAllowed = !noWebSearch && \(automaticWebSearch \|\| explicitSearch\)/);
  assert.match(router, /const useWebSearch = webSearchAllowed && !weatherRequest/);
  assert.match(router, /requiresFreshWebSearch\(content\)/);
  assert.match(router, /searchPlan\.continuationNeedsSearch/);
  assert.match(router, /selectedConnectors\.includes\("web_search"\)/);
  const { CHAT_TOOLS } = await import("../src/chat/tool-calls.js");
  assert.ok(CHAT_TOOLS.some((tool) => tool.function.name === "web_search"), "the model can also ask for a search");
  // A search shows "Searching the web", whether or not its answer can be kept: no extra wording about storage.
  const app = read("frontend/src/App.jsx");
  assert.match(app, /const next = phase === "searching" \? "Searching the web"/);
  assert.doesNotMatch(app, /temporarySearch|Web search is temporary|Temporary web-search request|was temporary and was not saved/);
});
