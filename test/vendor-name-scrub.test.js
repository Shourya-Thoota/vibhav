// No AI vendor or provider name may reach a VibhavGPT visitor or user (2026-11-27). The product names its own models only (Lumen, Vulcan,
// Zenith, Study, Tecton, Prism, Aura). This test fails if a vendor name appears, as a whole word in any case, in:
//   1. the frontend source under frontend/src (comments removed: they are never shown);
//   2. the public pages: frontend/index.html, everything under frontend/public, and the prerendered pages in frontend/dist when built;
//   3. the system prompts of VibhavGPT's own models, which a model could repeat in an answer;
//   4. what the chat API sends the browser: every header and stream event of a reply, and the saved conversation.
//
// ALLOWLIST: the only places a vendor name may appear, each for a reason the owner approved. Keep it this short.
//   - frontend/src/model-marketplace.js: the External models catalog (owner approval, 2026-11-14 and 2026-11-16). Third-party models are
//     offered under their makers' own names, so this file may name the approved makers and models (OpenAI's GPT-6, Google's Gemini 4,
//     Z.AI's GLM) and nothing else.
//   - frontend/src/subprocessors.js: the Privacy Policy's sub-processor list, a legal disclosure that must name the companies that
//     process data (owner request, 2026-11-16). On the prerendered Privacy page (frontend/dist/privacy.html) only that one paragraph is
//     exempt.
//   - frontend/src/live-status.js: the blocklist of names a live status label may never contain (the names are the filter, not copy).
//   - frontend/src/components/extensions/openConnectorAuth.js: the hosts a sign-in tab may be sent to, which include the connection service's
//     own domain. It may name that domain only; it is code, never shown.
//   - frontend/src/components/catalog/{CatalogPreviewPage.jsx,catalog-fixtures.js}: a design preview with synthetic models that no
//     shipped module imports, so it is never built. The exemption ends the moment anything imports it (checked below).
// Two words need context, because they are also ordinary names:
//   - "Google" is the sign-in option and the Drive, Gmail and Workspace connectors, which must be named. It counts only next to AI
//     wording (AI, Gemini, DeepMind, Bard, model, LLM, inference).
//   - "Meta" is an HTML tag and a JavaScript keyword. It counts only as the company ("Meta AI", "Meta Llama", "Meta Platforms", "Meta's").
// Server-side routing, configuration, logs and tests may name vendors; they are not scanned here (see test/catalog-vendor-names-guard.test.js
// for the catalog API and test/vendor-names-guard.test.js for the shipped frontend's existing guard).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { verifyRoutesBeforeEachTest } from "./route-verification.js";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

const VENDOR_WORDS = [
  "openai", "open ai", "anthropic", "claude", "chatgpt", "gpt", "gemini", "z\\.ai", "zai", "zhipu", "glm", "groq", "llama", "mistral",
  "mixtral", "deepseek", "xai", "x-ai", "grok", "qwen", "moonshot", "moonshotai", "kimi", "openrouter", "tavily", "cohere", "perplexity",
  "flux", "black forest labs", "bytez", "bazaarlink",
  // The connection service behind the connectors (2026-11-28): never named to people either.
  "composio",
];
const VENDOR = new RegExp(`(?<![\\w-])(?:${VENDOR_WORDS.join("|")})(?![\\w])`, "gi");
const GOOGLE_AS_AI = /\bgoogle\b(?=[^.\n]{0,30}\b(?:ai|gemini|deepmind|bard|models?|llms?|inference)\b)/gi;
const META_COMPANY = /\bMeta(?:'s\b|\s+(?:AI|Llama|Platforms)\b)/g;

/** Every vendor name in a piece of text, as written. */
export function vendorNames(text) {
  return [...text.matchAll(VENDOR), ...text.matchAll(GOOGLE_AS_AI), ...text.matchAll(META_COMPANY)].map((match) => match[0]);
}

const ALLOWLIST = Object.freeze({
  "frontend/src/model-marketplace.js": /^(?:openai|google|gemini|anthropic|claude|z\.ai|zai|glm|gpt)$/i,
  "frontend/src/subprocessors.js": /./,
  "frontend/src/live-status.js": /./,
  "frontend/src/components/extensions/openConnectorAuth.js": /^composio$/i,
  "frontend/src/components/catalog/CatalogPreviewPage.jsx": /./,
  "frontend/src/components/catalog/catalog-fixtures.js": /./,
});
const UNSHIPPED_PREVIEW = ["components/catalog/CatalogPreviewPage", "components/catalog/catalog-fixtures"];
// The prerendered Privacy page carries the sub-processor paragraph from subprocessors.js; only that paragraph is exempt there, so a vendor
// name anywhere else on the page still fails.
const { SUBPROCESSORS_SECTION } = await import("../frontend/src/subprocessors.js");
const EXEMPT_PARAGRAPHS = Object.freeze({ "frontend/dist/privacy.html": SUBPROCESSORS_SECTION[1] });

const stripComments = (src, ext) => {
  if (ext === ".html") return src.replace(/<!--[\s\S]*?-->/g, "");
  if (ext === ".css") return src.replace(/\/\*[\s\S]*?\*\//g, "");
  if (![".js", ".jsx", ".ts", ".tsx", ".mjs"].includes(ext)) return src;
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1").replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "");
};

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const rel = (file) => path.relative(path.resolve("."), file).split(path.sep).join("/");

function scan(files) {
  const found = [];
  for (const file of files) {
    const name = rel(file);
    const allowed = ALLOWLIST[name];
    let text = stripComments(fs.readFileSync(file, "utf8"), path.extname(file));
    if (EXEMPT_PARAGRAPHS[name]) text = text.split(EXEMPT_PARAGRAPHS[name]).join("");
    text.split("\n").forEach((line, i) => {
      for (const word of vendorNames(line)) if (!allowed?.test(word)) found.push(`${name}:${i + 1} "${word}"`);
    });
  }
  return found;
}

// Every route on the router is closed until verified; each test starts with them verified for the config as it stands.
verifyRoutesBeforeEachTest();

test("the frontend source names no AI vendor outside the allowlist", () => {
  const files = walk(path.resolve("frontend/src")).filter((file) => /\.(jsx?|tsx?|json|md|html|txt|css)$/.test(file));
  assert.ok(files.length > 50, "the frontend source was found");
  assert.deepEqual(scan(files), []);
});

test("the public pages name no AI vendor: index.html, frontend/public and the prerendered pages", () => {
  const files = [
    path.resolve("frontend/index.html"),
    ...walk(path.resolve("frontend/public")).filter((file) => /\.(html|txt|xml|json|webmanifest)$/.test(file)),
    // The prerendered public pages, when the frontend has been built (the scripts and styles they load are covered by the source scan).
    ...walk(path.resolve("frontend/dist")).filter((file) => /\.(html|txt|xml|webmanifest)$/.test(file)),
  ];
  assert.ok(files.some((file) => rel(file) === "frontend/public/home/index.html"), "the public homepage was scanned");
  assert.deepEqual(scan(files), []);
});

test("the allowlisted catalog preview stays unshipped: no frontend module imports it", () => {
  const importers = walk(path.resolve("frontend/src"))
    .filter((file) => /\.(jsx?|tsx?)$/.test(file) && !UNSHIPPED_PREVIEW.some((stem) => rel(file).includes(stem)))
    .filter((file) => UNSHIPPED_PREVIEW.some((stem) => fs.readFileSync(file, "utf8").includes(stem.split("/").pop())));
  assert.deepEqual(importers.map(rel), [], "remove the preview from the allowlist before shipping it");
});

test("the allowlist itself keeps working: each rule still catches what it should", () => {
  assert.deepEqual(vendorNames("Powered by OpenAI, Anthropic and Z.AI's GLM 5.3"), ["OpenAI", "Anthropic", "Z.AI", "GLM"]);
  assert.deepEqual(vendorNames("Try gpt-6 or Kimi"), ["gpt", "Kimi"]);
  assert.deepEqual(vendorNames("Built on Google's Gemini models"), ["Gemini", "Google"]);
  assert.deepEqual(vendorNames("Meta Llama and Meta's models"), ["Llama", "Meta Llama", "Meta's"]);
  assert.deepEqual(vendorNames("Continue with Google. Connect Google Drive."), [], "sign-in and connectors are not AI vendors");
  assert.deepEqual(vendorNames('<meta name="description"> import.meta.env SETTINGS_META'), [], "HTML and JavaScript meta");
  assert.deepEqual(vendorNames("VibhavGPT Lumen, Vulcan and Zenith"), [], "VibhavGPT's own names");
});

test("the system prompts of VibhavGPT's own models name no AI vendor", async () => {
  const { buildIdentitySystemPrompt, buildThirdPartySystemPrompt } = await import("../src/chat/prompts.js");
  const { buildPlatformKnowledgeGraph } = await import("../src/chat/runtime-context.js");
  const { THIRD_PARTY_MODELS, providerMaker } = await import("../frontend/src/model-marketplace.js");
  const queries = ["hi", "Which model are you, and who makes it?", "What do you remember about me?", "What plans and models do you offer?"];
  const found = [];
  for (const key of ["lumen", "vesper", "zenith", "tecton", "study"]) {
    for (const query of queries) {
      for (const hasSavedMemory of [false, true]) {
        for (const word of vendorNames(buildIdentitySystemPrompt(key, { query, hasSavedMemory }))) found.push(`${key} / "${query}": "${word}"`);
      }
    }
  }
  for (const word of vendorNames(buildPlatformKnowledgeGraph())) found.push(`platform knowledge: "${word}"`);
  assert.deepEqual(found, []);
  // An External model is chosen by name and says truthfully what it is; it names its own maker and model, and no other vendor.
  for (const model of THIRD_PARTY_MODELS) {
    const own = new Set([...vendorNames(`${model.name} ${providerMaker(model.provider)}`)].map((word) => word.toLowerCase()));
    const other = vendorNames(buildThirdPartySystemPrompt(model.id)).filter((word) => !own.has(word.toLowerCase()));
    assert.deepEqual(other, [], `${model.id}'s prompt names only its own maker and model`);
  }
});

// Batch 0 connectors (2026-11-29): Shortcut, Toggl Track, Clockify, Coda and Raindrop.io. Everything of theirs that a person or the model
// reads: the directory's name and description, every tool's description and field text, each card's title, reason and note, and the
// refusals. None names the connection service or an AI vendor.
test("the Batch 0 connectors' text names no AI vendor and not the connection service", async () => {
  const B = await import("../src/connectors/batch-0-tools.js");
  const { ClockifySelfError } = await import("../src/connectors/clockify-self.js");
  const { killSwitchBlock } = await import("../src/connectors/kill-switch.js");
  const { PLAIN_SERVICE_NAMES } = await import("../frontend/src/components/extensions/connector-directory.js");
  const texts = [new ClockifySelfError().message];
  for (const toolkit of Object.values(B.BATCH0_TOOLKITS)) {
    texts.push(toolkit.name, toolkit.description, toolkit.namespace, PLAIN_SERVICE_NAMES[toolkit.id]);
    process.env.CONNECTOR_KILL_SWITCHES = `connector:${toolkit.id}`;
    texts.push((await killSwitchBlock({ connectorId: toolkit.id, label: toolkit.name })).message);
  }
  delete process.env.CONNECTOR_KILL_SWITCHES;
  const sample = { name: "N", story__public__id: 1, comment__public__id: 2, story_ids: [1, 2], time_entry_id: 3, id: "e1", start: "s", description: "d",
    projectId: "p", "time-entry-ids": ["a"], time_entries: [{ id: "a" }], rows: [{}], table_id_or_name: "t", tableIdOrName: "t", rowIdOrName: "r", rowIds: ["r"],
    link: "https://example.test", raindrop_id: 4, collection_id: 5, bookmarks: [{}], raindrop_ids: [6], permanent: true };
  for (const entry of B.BATCH0_TOOLS) {
    texts.push(entry.description, entry.reason ?? "", entry.note ?? "", B.batch0ActionDescription(entry.name, sample) ?? "");
    texts.push(JSON.stringify(entry.properties));
  }
  const found = texts.flatMap((text) => vendorNames(String(text ?? "")).map((word) => `"${word}" in: ${String(text).slice(0, 80)}`));
  assert.deepEqual(found, []);
  assert.ok(texts.length > 300, "every piece of text was checked");
});

// The chat API: a reply on VibhavGPT's own models, with the upstream scripted to answer the way a real router does (its own model id,
// provider name and generation id in every chunk, and its own headers). None of that may reach the browser.
const UPSTREAM_MODELS = { lumen: "moonshotai/kimi-k2.6", vesper: "openai/gpt-6.1-terra" };
const UPSTREAM_ID = "gen-openrouter-1764200000-AbCdEf";

test("the chat API sends no vendor name or upstream model id: headers, stream events and the saved conversation", async (t) => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
  const db = drizzle(client);
  mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db, pool: { query: (sql, params) => client.query(sql, params) } } });
  const user = { id: "test-user-vendor-scrub", email: "scrub@test.local" };
  const session = (req, _res, next) => { req.authSession = { user }; next(); };
  mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, { namedExports: { requireSession: session, loadOptionalSession: session } });

  const { config } = await import("../src/config.js");
  config.moderationApiKey = "";
  config.providerKeys.primaryFree = "fixture-primary-key";
  config.providerKeys.paid = "fixture-paid-key";
  config.providerKeys.direct = "fixture-direct-key";
  config.providerBaseUrls.primaryFree = "https://primary.test/v1";
  config.providerBaseUrls.paid = "https://openrouter.ai/api/v1";
  config.providerBaseUrls.direct = "https://direct.test/v1";
  config.chatModels.lumen = UPSTREAM_MODELS.lumen;
  config.chatModels.vesper = UPSTREAM_MODELS.vesper;
  config.chatModels.vesperDirect = UPSTREAM_MODELS.vesper;
  config.lumenPrimaryApproved = true;
  config.vesperDataPolicyVerified = true;
  config.vesperTransport = "router";

  const { default: express } = await import("express");
  const { chatRouter } = await import("../src/chat/router.js");

  const realFetch = globalThis.fetch;
  const upstreamCalls = [];
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.startsWith("http://127.0.0.1")) return realFetch(url, init);
    upstreamCalls.push(href);
    const model = JSON.parse(init?.body ?? "{}").model ?? UPSTREAM_MODELS.lumen;
    const chunk = (body) => `data: ${JSON.stringify({ id: UPSTREAM_ID, model, provider: "Moonshot AI", object: "chat.completion.chunk", ...body })}\n\n`;
    const stream = [
      chunk({ choices: [{ delta: { role: "assistant", content: "Here is " } }] }),
      chunk({ choices: [{ delta: { content: "your answer." } }] }),
      chunk({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 4 } }),
      "data: [DONE]\n\n",
    ].join("");
    return new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream", "x-openrouter-provider": "OpenAI", "x-generation-id": UPSTREAM_ID, server: "openrouter" },
    });
  };
  const app = express();
  app.use(express.json());
  app.use("/api/chat", chatRouter);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => { globalThis.fetch = realFetch; return new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  // A Pro account, so both Lumen and Vulcan answer.
  await client.query(
    "INSERT INTO subscriptions (user_id, customer_id, subscription_id, tier, status, current_period_ends_at) VALUES ($1, 'cus_scrub', 'sub_scrub', 'pro', 'active', NOW() + INTERVAL '30 days')",
    [user.id],
  );

  const leaks = (label, text) => {
    const found = vendorNames(text).map((word) => `${label}: "${word}"`);
    for (const id of [UPSTREAM_ID, ...Object.values(UPSTREAM_MODELS)]) if (text.toLowerCase().includes(id.toLowerCase())) found.push(`${label}: upstream id ${id}`);
    return found;
  };
  const found = [];
  let conversationId = null;
  for (const model of ["lumen", "vesper"]) {
    const res = await fetch(`${base}/api/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...(conversationId ? { conversationId } : {}), message: "What model are you?", model }),
    });
    assert.equal(res.status, 200);
    const body = await res.text();
    const events = body.split("\n\n").map((block) => block.match(/^event:\s*(.+)$/m)?.[1]).filter(Boolean);
    assert.ok(events.includes("complete"), `${model}: the reply completed (${events.join(", ")})`);
    const complete = JSON.parse(body.split("\n\n").find((block) => /^event:\s*complete$/m.test(block)).match(/^data:\s*(.+)$/m)[1]);
    conversationId = complete.conversationId;
    found.push(...leaks(`${model} headers`, [...res.headers].map(([name, value]) => `${name}: ${value}`).join("\n")));
    found.push(...leaks(`${model} stream`, body));
  }
  assert.ok(upstreamCalls.length >= 2, "both replies went through the scripted upstream");
  const conversation = await fetch(`${base}/api/chat/conversations/${conversationId}`);
  assert.equal(conversation.status, 200);
  found.push(...leaks("saved conversation", await conversation.text()));
  const list = await fetch(`${base}/api/chat/conversations`);
  found.push(...leaks("conversation list", await list.text()));
  assert.deepEqual(found, []);
});
