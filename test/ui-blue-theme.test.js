import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const theme = readFileSync(new URL("../frontend/src/theme/vibhav.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../frontend/src/App.jsx", import.meta.url), "utf8");
const home = readFileSync(new URL("../frontend/public/home/index.html", import.meta.url), "utf8");

test("phone chat keeps one mode switch and code stays inside the thread", () => {
  const shell = readFileSync(new URL("../frontend/src/chat-reference.css", import.meta.url), "utf8");
  const settings = readFileSync(new URL("../frontend/src/settings.css", import.meta.url), "utf8");
  const chat = readFileSync(new URL("../frontend/src/styles.css", import.meta.url), "utf8");
  assert.match(shell, /@media \(max-width: 760px\) \{\s*\.workspace__main > \.mode-tabs-bar \{ display: none; \}/);
  assert.match(settings, /\.settings-back-btn--desktop \{ display: none; \}/);
  assert.match(chat, /\.code-block \{[^}]*min-width: 0;/);
});

test("VibhavGPT is a blue theme: a navy dark ground, a pure white light ground, blue by default and no warm tones", () => {
  assert.match(theme, /--color-paper: #0b0f17/);
  assert.match(theme, /--glass-solid: #161d2d/);
  assert.match(theme, /:root\[data-theme="light"\] \{[^}]*--color-paper: #ffffff;/);
  for (const warm of ["#120f0d", "#221e1a", "#f6f1ea", "#f6f0e6", "#e7b89a", "#d7a3a8", "#fff8f3", "#1c1612"]) {
    assert.ok(!theme.includes(warm), `the theme has no warm ${warm}`);
  }
  assert.match(theme, /:root \{\s*--color-accent: var\(--color-accent-cerulean\);[^}]*--color-accent-ink: #ffffff;/);
  assert.match(app, /const DEFAULT_ACCENT = "cerulean";/);
  assert.match(theme, /--gloss-primary: linear-gradient\(180deg, color-mix\(in srgb, var\(--color-accent\)/);
  assert.doesNotMatch(home, /\.showcase\{[^}]*border-top/);
});

test("an old saved rust accent counts only once it was picked: the app wrote it for every reader", () => {
  const page = readFileSync(new URL("../frontend/index.html", import.meta.url), "utf8");
  const boot = readFileSync(new URL("../frontend/src/theme/appearance-boot.js", import.meta.url), "utf8");
  const run = (source, saved) => {
    const attributes = {};
    const localStorage = { getItem: (key) => saved[key] ?? null };
    const root = { setAttribute: (name, value) => { attributes[name] = value; }, removeAttribute: () => {} };
    runInNewContext(source, { document: { documentElement: root }, localStorage, window: { localStorage, addEventListener: () => {} } });
    return attributes["data-accent"];
  };
  const inline = page.match(/<script>\s*(\(function \(\) \{[\s\S]*?\}\)\(\);)\s*<\/script>/)[1];
  for (const [name, source] of [["index.html", inline], ["appearance-boot.js", boot]]) {
    assert.equal(run(source, { "vibhavgpt-accent": "ember" }), "cerulean", `${name}: the old default becomes blue`);
    assert.equal(run(source, { "vibhavgpt-accent": "ember", "vibhavgpt-accent-chosen": "1" }), "ember", `${name}: a picked rust stays`);
    assert.equal(run(source, { "vibhavgpt-accent": "pine" }), "pine", `${name}: another picked accent stays`);
  }
});
