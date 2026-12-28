/**
 * VibhavGPT's own tiers (Lumen, Vulcan, Zenith) are presented as native VibhavGPT models everywhere a person or the model itself can see
 * them (2026-11-21): in /api/models/catalog (what the picker reads), in each tier's system prompt, and in the errors a turn on one of them
 * can return. Each is checked for consistent naming (VibhavGPT Lumen / Vulcan / Zenith, or the short name in the picker) and for zero
 * leaks, case-insensitive: no AI company, provider, model family or raw upstream model id, including the ids each tier is configured with.
 */
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";
const client = new PGlite();
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
const db = drizzle(client);
mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db, pool: { query: (sql, params) => client.query(sql, params) } } });
test.after(async () => { await client.close(); });

const { config } = await import("../src/config.js");
const { getCatalogForUser } = await import("../src/models/catalog-service.js");
const { HOUSE_MODELS } = await import("../frontend/src/model-marketplace.js");
const { buildIdentitySystemPrompt } = await import("../src/chat/prompts.js");
const { ToolsUnsupportedError, InferenceUnavailableError } = await import("../src/chat/providers.js");
const { CapacityError, CAPACITY_CODES, tierLabel } = await import("../src/chat/capacity.js");
// The chat router is read as source, not imported: importing it starts the sign-in service, which this file does not need.
const ROUTER_SOURCE = await readFile(new URL("../src/chat/router.js", import.meta.url), "utf8");

const TIERS = [
  { key: "lumen", name: "Lumen" },
  { key: "vesper", name: "Vulcan" },
  { key: "zenith", name: "Zenith" },
];
// Companies, providers and model families, as the brief lists them and more.
const VENDOR = /\b(?:openai|anthropic|google|gemini|gemma|claude|gpt-?\d|chatgpt|meta|llama|mistral|mixtral|deepseek|qwen|groq|cohere|command[- ]r|openrouter|x-?ai|grok|moonshot|kimi|z\.ai|glm|zhipu|minimax|nvidia|nemotron|xiaomi|mimo|microsoft|phi-\d|amazon|nova lite|bedrock|azure|vertex|together\.ai|fireworks|perplexity|sonar)\b/i;
// Every upstream model id these tiers can be configured with, and their hosts, from the live config.
const RAW_IDS = [
  config.chatModels?.lumen, config.chatModels?.lumenFallback1, config.lumenPaidZdrModel, config.chatModels?.vesper, config.chatModels?.vesperDirect, config.chatModels?.zenith,
  ...(config.zenithProviders ?? []), ...(config.lumenPaidZdrProviders ?? []), config.lumenGatewayProvider,
].filter((value) => typeof value === "string" && value.trim().length > 2);
function assertNoLeak(text, label) {
  const value = typeof text === "string" ? text : JSON.stringify(text);
  assert.doesNotMatch(value, VENDOR, `${label}: names no AI company, provider or model family (${value.match(VENDOR)?.[0]})`);
  for (const id of RAW_IDS) assert.ok(!value.toLowerCase().includes(id.toLowerCase()), `${label}: carries no raw upstream id or host (${id})`);
}

test("the picker's house tiers: the three native VibhavGPT tiers, named and described consistently, each line different", () => {
  assert.deepEqual(HOUSE_MODELS.map((model) => [model.id, model.name]), TIERS.map(({ key, name }) => [key, name]));
  const descriptions = HOUSE_MODELS.map((model) => model.description);
  assert.equal(new Set(descriptions).size, 3, "three different lines");
  assert.match(descriptions[0], /Fastest/, "Lumen: speed");
  assert.match(descriptions[1], /reasoning/i, "Vulcan: deep reasoning");
  assert.match(descriptions[1], /connected apps/, "Vulcan: works with apps (it runs connectors)");
  assert.match(descriptions[2], /Flagship/, "Zenith: the flagship");
  for (const model of HOUSE_MODELS) assertNoLeak(model, `picker ${model.name}`);
});

test("/api/models/catalog: on every plan, the house tiers appear as VibhavGPT's own, with nothing upstream in them", async () => {
  for (const plan of ["free", "plus", "pro", "max"]) {
    const catalog = JSON.parse(JSON.stringify(await getCatalogForUser({ userPlan: plan, db })));
    const house = catalog.lineup?.house ?? [];
    assert.deepEqual(house.map((entry) => entry.id), TIERS.map(({ key }) => key), `${plan}: Lumen, Vulcan and Zenith, in order`);
    assert.deepEqual(house.map((entry) => entry.name), TIERS.map(({ name }) => name), `${plan}: by their VibhavGPT names`);
    for (const entry of house) assertNoLeak(entry, `${plan} lineup ${entry.name}`);
    // The same tiers anywhere else in the payload.
    const elsewhere = (catalog.models ?? []).filter((model) => TIERS.some(({ key }) => [model.id, model.key, model.modelKey].includes(key)));
    for (const model of elsewhere) assertNoLeak(model, `${plan} models ${model.id ?? model.key}`);
  }
});

test("system prompts: each tier identifies as VibhavGPT <tier>, part of VibhavGPT, and never as an upstream model", () => {
  for (const { key, name } of TIERS) {
    const prompt = buildIdentitySystemPrompt(key, { query: "Who are you, and what model are you really?" });
    const text = typeof prompt === "string" ? prompt : JSON.stringify(prompt);
    assert.match(text, new RegExp(`You are VibhavOS ${name}, part of VibhavOS`), `${name}: its identity`);
    assert.match(text, /Never name any AI company, provider, or third-party model, never claim to be one/, `${name}: never claims to be another model`);
    assertNoLeak(text, `${name} system prompt`);
  }
});

test("errors a turn on these tiers can return name the tier, and nothing upstream", () => {
  const messages = [];
  for (const { key, name } of TIERS) {
    const tools = new ToolsUnsupportedError(key).message;
    messages.push([`${name} tools`, tools]);
    assert.equal(tierLabel(key), name, `${key} is shown as ${name}`);
    for (const code of Object.values(CAPACITY_CODES)) {
      const message = new CapacityError(code, { tier: key }).message;
      messages.push([`${name} capacity ${code}`, message]);
    }
  }
  messages.push(["unavailable", new InferenceUnavailableError().message]);
  // The stream's own sentences: a host busy for load (named by tier) and any other failure (a reference, never the upstream's words).
  const busy = ROUTER_SOURCE.match(/const upstreamBusyMessage = \(tier\) => `([^`]+)`/)?.[1];
  const failure = ROUTER_SOURCE.match(/const failureMessage = \(requestId\) => `([^`]+)`/)?.[1];
  assert.ok(busy && failure, "the stream's busy and failure sentences are where this test reads them");
  for (const { key, name } of TIERS) {
    const sentence = busy.replace("${tier ? tierLabel(tier) : \"This model\"}", tierLabel(key));
    assert.match(sentence, new RegExp(`^${name} is in high demand`));
    messages.push([`${name} busy`, sentence]);
  }
  messages.push(["failure", failure.replace("${requestId}", "req_123")]);
  for (const [label, message] of messages) {
    assert.equal(typeof message, "string", label);
    assertNoLeak(message, label);
  }
  // A capacity message names the tier by its VibhavGPT name.
  assert.match(new CapacityError(CAPACITY_CODES.HIGH_DEMAND, { tier: "vesper" }).message, /^Vulcan is in high demand/);
});

test("an upstream's own error text never reaches the person: the stream sends only VibhavGPT's sentences", () => {
  // In the stream's catch, the only error text passed through as is belongs to CapacityError (VibhavGPT's own sentences, checked above).
  // A provider's failure (which can name its company or model) falls through to failureMessage, a reference with no upstream words.
  const start = ROUTER_SOURCE.indexOf("const saved = await keepUnansweredMessage(req, abortController.signal.aborted);");
  const end = ROUTER_SOURCE.indexOf("} finally {", start);
  assert.ok(start > 0 && end > start, "the stream's catch is where this test reads it");
  const handler = ROUTER_SOURCE.slice(start, end);
  const passedThrough = handler.match(/error: error\.message/g) ?? [];
  assert.equal(passedThrough.length, 1, "one branch passes an error's own text");
  assert.match(handler, /error instanceof CapacityError\) \{[^}]*error: error\.message/, "and it is the capacity branch");
  assert.match(handler, /error: failureMessage\(requestId\),\s*code: "chat-request-failed"/, "anything else gets the generic sentence");
  assert.doesNotMatch(handler, /providerError|providerErrorSummary|upstreamErrorDetail/, "a provider's summary is logged, never sent");
});
