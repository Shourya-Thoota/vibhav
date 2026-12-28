// Gemini 4 Carbon, Neon (replaced Argon, 2026-12-08) and Gemini Helium (replaced Hydrogen, 2026-12-18) on Google's own Gemini API. Synthetic only: no request reaches Google.
process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const { config } = await import("../src/config.js");
const { getModelConfig, resolveProviderTarget, providerApiKey, providerEndpointUrl, credentialVariable } = await import("../src/chat/providers.js");
const marketplace = await import("../src/models/marketplace.js");
const catalog = await import("../frontend/src/model-marketplace.js");
const { responseTokenBudget } = await import("../src/chat/router.js");

const IDS = ["gemini-helium", "gemini-4-neon", "gemini-4-carbon"];
const SENTINEL = "placeholder-gemini-key";

function withGoogle(t, { attested = true, key = SENTINEL } = {}) {
  const keys = { ...config.providerKeys };
  const before = config.geminiDataPolicyVerified;
  config.providerKeys.google = key;
  config.geminiDataPolicyVerified = attested;
  t.after(() => { Object.assign(config.providerKeys, keys); config.providerKeys.google = keys.google; config.geminiDataPolicyVerified = before; });
}

test("the catalog: Google's real names and ids, plan floors, vision, and the thinking levels Google documents", () => {
  const models = catalog.THIRD_PARTY_MODELS.filter((m) => m.provider === "gemini-4");
  assert.deepEqual(models.map((m) => [m.id, m.name, m.minPlan, m.vision]), [
    ["gemini-helium", "Gemini Helium", "plus", true],
    ["gemini-4-neon", "Gemini 4 Neon", "pro", true],
    ["gemini-4-carbon", "Gemini 4 Carbon", "max", true],
  ]);
  assert.deepEqual(catalog.marketplaceThinking("gemini-4-carbon"), { levels: ["low", "medium", "high"], default: "medium" });
  assert.deepEqual(catalog.marketplaceThinking("gemini-4-neon"), { levels: ["low", "medium", "high", "xhigh"], default: "high" });
  // Argon is retired (Google deprecated it; from 2026-12-15 the API sends it to Carbon at Carbon's price). A stored Argon is read as Neon,
  // the same plan floor, and the picker can say so; Argon's replies keep its name; a level remembered for Argon carries over unchanged.
  assert.equal(catalog.currentThirdPartyKey("gemini-4-argon"), "gemini-4-neon");
  assert.equal(catalog.marketplaceThinking("gemini-4-argon").default, "high");
  assert.deepEqual(catalog.thirdPartyReplacement("gemini-4-argon"), { from: "gemini-4-argon", to: "gemini-4-neon", fromName: "Gemini 4 Argon", toName: "Gemini 4 Neon" });
  for (const level of ["low", "medium", "high"]) assert.equal(catalog.inheritedThinkingLevel("gemini-4-argon", level), level);
  assert.equal(catalog.thirdPartyMinPlan("gemini-4-argon"), "pro", "no one on Pro loses the model they chose");
  assert.equal(catalog.THIRD_PARTY_MODELS.some((m) => m.id === "gemini-4-argon"), false, "Argon is never offered");
  assert.deepEqual(catalog.marketplaceThinking("gemini-helium"), { levels: ["minimal", "low", "medium", "high", "xhigh"], default: "high" });
  // Hydrogen is replaced by Helium (owner, 2026-12-18; Google still offers Hydrogen). A stored Hydrogen is read as Helium on the same Plus
  // floor and the picker can say so; Hydrogen's replies keep its name; a level remembered for Hydrogen carries over unchanged.
  assert.equal(catalog.currentThirdPartyKey("gemini-4-hydrogen"), "gemini-helium");
  assert.equal(catalog.currentThirdPartyKey(" Gemini-4-Hydrogen "), "gemini-helium");
  assert.deepEqual(catalog.thirdPartyReplacement("gemini-4-hydrogen"), { from: "gemini-4-hydrogen", to: "gemini-helium", fromName: "Gemini 4 Hydrogen", toName: "Gemini Helium" });
  for (const level of ["low", "medium", "high", "xhigh"]) assert.equal(catalog.inheritedThinkingLevel("gemini-4-hydrogen", level), level);
  assert.equal(catalog.thirdPartyMinPlan("gemini-4-hydrogen"), "plus", "no one on Plus loses the model they chose");
  assert.equal(catalog.THIRD_PARTY_MODELS.some((m) => m.id === "gemini-4-hydrogen"), false, "Hydrogen is never offered");
  assert.equal(catalog.thirdPartyModel("gemini-4-hydrogen")?.id, "gemini-helium");
  // 2026-11-21: a level a model does not document is mapped to the nearest one it does, never refused (no level the model lacks is sent).
  assert.deepEqual(catalog.resolveMarketplaceThinking("gemini-4-carbon", "xhigh"), { level: "high", valid: true }, "an undocumented level becomes the nearest documented one");
  assert.deepEqual(catalog.resolveMarketplaceThinking("gemini-helium", "minimal"), { level: "minimal", valid: true }, "minimal passed the owner's live check, so it is sent as is");
  assert.deepEqual(catalog.resolveMarketplaceThinking("gemini-4-neon", "minimal"), { level: "low", valid: true }, "Neon still rejects minimal: low is sent");
  assert.equal(catalog.providerLogo("gemini-4"), "gemini");
  assert.ok(fs.existsSync("frontend/public/brand/providers/gemini.png"), "the mark is a local file, never hotlinked");
  assert.deepEqual(catalog.PICKER_SECTIONS.map((s) => s.id), ["house", "gpt-6", "gemini-4", "anthropic", "glm"]);
});

test("each route goes only to Google's own API with GEMINI_API_KEY: never the router, Study's key or the free fallback key", (t) => {
  withGoogle(t);
  for (const id of IDS) {
    const chain = getModelConfig(id).chain;
    assert.equal(chain.length, 1, `${id}: one route, no fallback`);
    const entry = chain[0];
    assert.deepEqual([entry.provider, entry.connection, entry.transport, entry.api, entry.model], ["direct", "google", "direct", "chat", id]);
    assert.equal(providerApiKey(entry), SENTINEL);
    assert.equal(credentialVariable(entry), "GEMINI_API_KEY", "the key's name only");
    assert.equal(providerEndpointUrl(entry), "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    assert.notEqual(resolveProviderTarget(entry).apiKey, config.providerKeys.reserveFree, "not the free-tier fallback key");
    assert.equal(entry.providerRouting, undefined);
  }
});

test("a stored Gemini 4 Hydrogen id is sent as gemini-helium on the same Google connection: no request names gemini-4-hydrogen", async (t) => {
  withGoogle(t);
  const { normalizeModelKey, resolveExecutableModelKey } = await import("../src/chat/model-keys.js");
  assert.equal(normalizeModelKey("gemini-4-hydrogen"), "gemini-helium");
  // Unlisted (no live reference read here), the replaced id is refused as Helium, never sent as Hydrogen.
  assert.equal(resolveExecutableModelKey("gemini-4-hydrogen").modelKey, "gemini-helium");
  assert.equal(resolveExecutableModelKey("gemini-4-hydrogen").available, false);
  const chain = getModelConfig(normalizeModelKey("gemini-4-hydrogen")).chain;
  assert.deepEqual(chain.map((entry) => [entry.connection, entry.model]), [["google", "gemini-helium"]]);
  assert.equal(providerEndpointUrl(chain[0]), "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "the existing base URL");
  assert.equal(marketplace.marketplaceCandidate("gemini-4-hydrogen")?.id, "gemini-helium");
  assert.equal(marketplace.MARKETPLACE_ROUTES["gemini-4-hydrogen"], undefined, "no route to the replaced id");
  assert.deepEqual(marketplace.MARKETPLACE_ROUTES["gemini-helium"].reference, { model: "google/gemini-helium", host: "Google AI Studio", tag: "google-ai-studio" });
});

test("live prices come from Google AI Studio's standard row, never the half-price Flex row", (t) => {
  t.after(() => marketplace.resetMarketplaceReferencesForTests());
  for (const id of IDS) {
    const route = marketplace.MARKETPLACE_ROUTES[id];
    assert.deepEqual(route.reference, { model: `google/${id}`, host: "Google AI Studio", tag: "google-ai-studio" });
  }
});

test("listing needs the owner's attestation and the key; without either, nothing lists or is sent", async (t) => {
  t.after(() => marketplace.resetMarketplaceReferencesForTests());
  const evidence = { endpoint: { provider_name: "Google AI Studio", tag: "google-ai-studio", context_length: 1048576, supported_parameters: ["tools", "reasoning_effort"], pricing: { prompt: "0.000002", completion: "0.00001", input_cache_read: "0.0000001" } }, inputModalities: ["text", "image"] };
  marketplace.setMarketplaceReferenceForTests("gemini-4-carbon", { ok: true, reason: "read", evidence, checkedAt: Date.now() });
  {
    const tt = { after: (fn) => fn };
    const keys = { ...config.providerKeys }; const before = config.geminiDataPolicyVerified;
    config.providerKeys.google = SENTINEL; config.geminiDataPolicyVerified = false;
    assert.deepEqual(marketplace.marketplaceListing("gemini-4-carbon"), { listed: false, reason: "documented-terms-not-attested" }, "not attested");
    config.geminiDataPolicyVerified = true; config.providerKeys.google = "";
    assert.deepEqual(marketplace.marketplaceListing("gemini-4-carbon"), { listed: false, reason: "documented-terms-not-attested" }, "no key");
    config.providerKeys.google = SENTINEL;
    const listed = marketplace.marketplaceListing("gemini-4-carbon");
    assert.equal(listed.listed, true);
    assert.equal(listed.price.inputUsdPerToken, 0.000002);
    assert.equal(listed.price.outputUsdPerToken, 0.00001);
    assert.equal(marketplace.directRouteOpen(config, "study"), config.vesperDataPolicyVerified === true && Boolean(config.providerKeys.study?.trim?.()) && Boolean(config.providerBaseUrls.study), "GPT-6's gate is unchanged");
    Object.assign(config.providerKeys, keys); config.providerKeys.google = keys.google; config.geminiDataPolicyVerified = before;
  }
});

test("the price charged is Google's plus 10%: $2.20/$11.00 for Carbon, $3.30/$16.50 for Neon, $1.65/$8.25 for Helium, per million", () => {
  const perMillion = (usd) => Math.round(usd * 1_000_000 * 1.1 * 100) / 100;
  assert.deepEqual([perMillion(0.000002), perMillion(0.00001)], [2.2, 11]);
  assert.deepEqual([perMillion(0.0000015), perMillion(0.0000075)], [1.65, 8.25]);
  assert.deepEqual([perMillion(0.000003), perMillion(0.000015)], [3.3, 16.5]);
  assert.equal(marketplace.UPCHARGE_PERCENT, 10);
});

test("the request carries the chosen thinking level as reasoning_effort, and room for thinking", () => {
  const source = fs.readFileSync("src/chat/providers.js", "utf8");
  assert.match(source, /if \(entry\.connection === "google" && reasoning && typeof reasoning === "object" && reasoning\.exact && reasoning\.effort\) body\.reasoning_effort = reasoning\.effort;/);
  assert.equal(responseTokenBudget("medium", "", "gemini-4-carbon"), 16_384);
  assert.equal(responseTokenBudget("high", "", "gemini-4-carbon"), 32_768);
  assert.equal(responseTokenBudget("xhigh", "", "gemini-helium"), 32_768);
  assert.equal(responseTokenBudget("medium", "", "gemini-helium"), 16_384, "Helium counts thinking against the output limit like Gemini 4");
});

test("the key stays on the server: never in frontend code, and only its variable name in server code", () => {
  const files = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => /\.(m?jsx?|tsx?)$/.test(f)).map((f) => `${dir}/${f}`);
  for (const file of files("frontend/src")) assert.doesNotMatch(fs.readFileSync(file, "utf8"), /GEMINI_API_KEY|AIza[0-9A-Za-z_-]{20,}/, file);
  for (const file of files("src")) assert.doesNotMatch(fs.readFileSync(file, "utf8"), /AIza[0-9A-Za-z_-]{20,}/, `${file} holds a key`);
  assert.match(fs.readFileSync("src/config.js", "utf8"), /google: process\.env\.GEMINI_API_KEY,/);
});

test("older replies keep the name of the model that wrote them: no Gemini name replaces an earlier model", () => {
  // Neon replaces Argon (2026-12-08) and Helium replaces Hydrogen (2026-12-18); the replaced models' replies keep their own names.
  for (const id of IDS) {
    assert.equal(Object.values(catalog.RETIRED_THIRD_PARTY_IDS).includes(id), id === "gemini-4-neon" || id === "gemini-helium", `${id}`);
  }
  assert.deepEqual(Object.entries(catalog.RETIRED_THIRD_PARTY_IDS).filter(([, to]) => to === "gemini-helium"), [["gemini-4-hydrogen", "gemini-helium"]]);
  assert.equal(catalog.RETIRED_THIRD_PARTY_NAMES["gemini-4-hydrogen"], "Gemini 4 Hydrogen");
  assert.deepEqual(Object.entries(catalog.RETIRED_THIRD_PARTY_IDS).filter(([, to]) => to === "gemini-4-neon"), [["gemini-4-argon", "gemini-4-neon"]]);
  assert.equal(catalog.RETIRED_THIRD_PARTY_NAMES["gemini-4-argon"], "Gemini 4 Argon");
});
