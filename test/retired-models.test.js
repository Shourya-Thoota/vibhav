// "Why are some models not available?" (frontend/src/model-marketplace.js, RETIRED_MODEL_ENTRIES): every entry traces to a documented source, and a stale one fails here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { RETIRED_MODEL_ENTRIES, describeRetiredModel, retiredModelsFor } from "../frontend/src/model-marketplace.js";
import { RETIRED_THIRD_PARTY_IDS, THIRD_PARTY_MODELS } from "../frontend/src/model-marketplace.js";

const evidence = fs.readFileSync("docs/models/marketplace-evidence.md", "utf8");

test("the list is exactly the documented one", () => {
  assert.deepEqual(RETIRED_MODEL_ENTRIES.map((entry) => [entry.id, entry.replacedBy ?? "privacy"]), [
    ["claude-fable-5.2", "privacy"],
    ["claude-opus-5.6", "privacy"],
    ["gpt-6-sol", "gpt-6.2-sol"],
    ["gpt-6.1-sol", "gpt-6.2-sol"],
    ["gpt-6-astra", "gpt-6.3-astra"],
    ["gpt-6.2-astra", "gpt-6.3-astra"],
    ["gemini-4-argon", "gemini-4-neon"],
    ["gemini-4-hydrogen", "gemini-helium"],
    ["claude-sonnet-5.5", "claude-sonnet-5.6"],
    ["glm-5v-turbo", "glm-5.3"],
    ["glm-5.3-flashx", "glm-5.3-flash"],
    ["glm-5.3-flash", "privacy"],
    ["glm-5.3", "privacy"],
  ]);
});

test("a replaced model's entry matches the retired-id mapping, and every retired id has an entry", () => {
  for (const entry of RETIRED_MODEL_ENTRIES.filter((e) => e.replacedBy)) {
    assert.equal(RETIRED_THIRD_PARTY_IDS[entry.id], entry.replacedBy, `${entry.id}: the mapping reads it as ${entry.replacedBy}`);
    assert.ok(THIRD_PARTY_MODELS.some((model) => model.id === entry.replacedBy), `${entry.replacedBy} is a catalog model`);
  }
  const listed = new Set(RETIRED_MODEL_ENTRIES.map((entry) => entry.id));
  for (const id of Object.keys(RETIRED_THIRD_PARTY_IDS)) assert.ok(listed.has(id), `${id} is retired but has no entry`);
});

test("a privacy entry is backed by the evidence record of its failed zero-retention check", () => {
  const privacy = RETIRED_MODEL_ENTRIES.filter((entry) => entry.privacy).map((entry) => entry.id);
  assert.deepEqual(privacy, ["claude-fable-5.2", "claude-opus-5.6", "glm-5.3-flash", "glm-5.3"]);
  assert.match(evidence, /\*\*Fable is not offered\*\*/);
  assert.match(evidence, /\*\*Opus 5\.6 is not offered\.\*\*[\s\S]{0,500}`retention-not-zero`/);
  assert.match(evidence, /\*\*Update, 2026-12-18: GLM 5\.3 now fails zero retention as well\.\*\*/);
  assert.match(evidence, /`retainsPrompts: true`/);
  assert.match(evidence, /\*\*GLM 5\.3 Flash is omitted\*\*/);
  assert.match(evidence, /GLM 5\.3 Flash \(`z-ai\/glm-5\.3-flash`\).*\*\*fails: `retention-not-zero`\*\*/);
  assert.match(evidence, /## Gemini 4 Neon replaces Gemini 4 Argon/);
  assert.match(evidence, /GPT-6\.1 Sol replaces GPT-6 Sol/);
  assert.match(evidence, /GLM 5\.3 replaces GLM-5V Turbo and GLM-5\.3 FlashX/);
});

test("each entry has a name, a local logo and a plain reason with no ids, hosts or route names", () => {
  for (const entry of RETIRED_MODEL_ENTRIES) {
    const shown = describeRetiredModel(entry);
    assert.ok(shown.name && !/^[a-z0-9.-]+$/.test(shown.name), `${entry.id}: a display name`);
    assert.ok(fs.existsSync(`frontend/public/brand/providers/${{ openai: "openai", gemini: "gemini", zai: "zai", anthropic: "anthropic" }[shown.logo]}.png`), `${entry.id}: logo ${shown.logo}`);
    assert.ok(shown.reason.trim().length > 10, `${entry.id}: a reason`);
    assert.doesNotMatch(shown.reason, /\b[a-z][a-z0-9]*-[a-z0-9.-]+\b/, `${entry.id}: no lower-case ids`);
    assert.doesNotMatch(shown.reason, /router|z\.ai|ai studio|vertex|bedrock|\bhost|\broute/i, `${entry.id}: no hosts or route names`);
  }
  assert.equal(describeRetiredModel({ id: "gemini-4-argon", replacedBy: "gemini-4-neon" }).reason, "Replaced by Gemini 4 Neon, a newer model.");
  assert.deepEqual(retiredModelsFor([])[0], { id: "claude-fable-5.2", name: "Fable", logo: "anthropic", reason: "We value your privacy. Fable isn’t available because it doesn’t support the zero data retention we require." });
  assert.deepEqual(retiredModelsFor([])[1], { id: "claude-opus-5.6", name: "Opus 5.6", logo: "anthropic", reason: "We value your privacy. Opus 5.6 isn’t available because it doesn’t support the zero data retention we require." });
  assert.equal(describeRetiredModel({ id: "glm-5.3-flash", privacy: true }).reason, "We value your privacy. GLM 5.3 Flash isn’t available because it doesn’t support the zero data retention we require.");
});

test("an entry is hidden while it would contradict the picker", () => {
  const all = THIRD_PARTY_MODELS.map((model) => model.id);
  assert.equal(retiredModelsFor(all).some((m) => m.id === "glm-5.3-flash" || m.id === "glm-5.3"), false, "GLM listed: no privacy entry");
  assert.ok(retiredModelsFor(all).some((m) => m.id === "glm-5v-turbo"), "GLM 5.3 listed: its 'replaced by' entry shows");
  const noGlm = all.filter((id) => !id.startsWith("glm-"));
  const shown = retiredModelsFor(noGlm).map((m) => m.id);
  assert.deepEqual(shown, ["claude-fable-5.2", "claude-opus-5.6", "gpt-6-sol", "gpt-6.1-sol", "gpt-6-astra", "gpt-6.2-astra", "gemini-4-argon", "gemini-4-hydrogen", "claude-sonnet-5.5", "glm-5.3-flash", "glm-5.3"], "no replacement listed: no 'replaced by' entry");
  assert.deepEqual(retiredModelsFor([]).map((m) => m.id), ["claude-fable-5.2", "claude-opus-5.6", "glm-5.3-flash", "glm-5.3"]);
});
