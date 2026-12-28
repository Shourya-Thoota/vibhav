// The homepage's External models credits line (2026-11-27). The interactive card said "Billed in AI credits. Credit usage varies by
// model." while the prerendered homepage said "Uses your plan's AI credits. Credit usage varies by model.": the line had two wordings
// chosen by the credits mode, and the cave homepage's island passed no mode (orbitSlides(null)) while the prerender used the build's
// VITE_CREDITS_PUBLIC_COPY. Now the line is one shared string, and the island reads the same credits setting as the prerender, so the
// two versions are identical for every slide. The browser half of this check is in test/browser-orbit-showcase.test.js. The web entrance
// at / no longer has a showcase (2026-12-24); the showcase stays on the native app's static landing.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { EXTERNAL_MODELS_CREDITS_LINE, orbitSlides } from "../frontend/src/orbit-showcase-data.js";
import { PUBLIC_CREDITS_MODE } from "../frontend/src/credits-copy.js";

const MODES = [null, "off", "expiry", "carry"];
const VENDOR = /\b(openai|anthropic|groq|openrouter|google|gemini|z\.ai|zhipu|glm|mistral|deepseek|qwen|llama|cohere|xai|grok|moonshot|kimi|claude|gpt-?\d)\b/i;
const read = (rel) => fs.readFileSync(path.resolve(rel), "utf8");

test("one credits line for External models, the same in every credits mode, naming no provider and no purchased credits", () => {
  assert.equal(EXTERNAL_MODELS_CREDITS_LINE, "Uses AI credits. Credit usage varies by model.");
  for (const mode of MODES) assert.equal(orbitSlides(mode).find((s) => s.id === "external").allowance, EXTERNAL_MODELS_CREDITS_LINE, String(mode));
  assert.doesNotMatch(EXTERNAL_MODELS_CREDITS_LINE, VENDOR);
  // External models are never paid from purchased usage credits, so the line must not suggest they are.
  assert.doesNotMatch(EXTERNAL_MODELS_CREDITS_LINE, /usage credits|flex/i);
});

test("the static homepage's island reads the same credits setting as the prerendered page, never a fixed null", () => {
  const island = read("frontend/src/orbit-showcase-island.jsx");
  assert.doesNotMatch(island, /orbitSlides\(null\)/);
  assert.match(island, /const mode = useCreditsMode\(\);/);
  assert.match(island, /orbitSlides\(mode\)/);
  // useCreditsMode starts from the build's mode, the one the prerender used, so the first render matches the static HTML.
  assert.match(read("frontend/src/credits-runtime.js"), /serverMode === undefined \? PUBLIC_CREDITS_MODE : serverMode/);
  assert.match(read("frontend/src/orbit-showcase-fallback.jsx"), /mode = PUBLIC_CREDITS_MODE/);
});

const built = fs.existsSync(path.resolve("frontend/dist/home/index.html"));
test("built homepage: every slide's prerendered allowance line is exactly what the interactive card renders", { skip: !built && "frontend/dist is not built" }, () => {
  const html = read("frontend/dist/home/index.html");
  const decode = (text) => text.replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  const prerendered = [...html.matchAll(/<p class="orbits__allow">([\s\S]*?)<\/p>/g)].map((m) => decode(m[1]));
  const interactive = orbitSlides(PUBLIC_CREDITS_MODE).map((slide) => slide.allowance);
  assert.deepEqual(prerendered, interactive);
  assert.equal(prerendered.at(-1), EXTERNAL_MODELS_CREDITS_LINE);
});
