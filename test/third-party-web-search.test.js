/**
 * Third-party models get web search like VibhavGPT's own models (owner request 2026-12-18). Gemini answered "What's going on in tech
 * today?" with "I don't have access to the internet": a third-party turn is a protected chat, and protected chats skipped the search
 * interpreter, so only the deterministic rules could start a search, and those rules missed "going on ... tech ... today".
 *
 * Through the real /api/chat/stream route with a scripted model, a scripted search service (Brave without storage rights, as in
 * production) and a stand-in interpreter that records what it is given. The protected-chat rules still hold for a third-party turn:
 * the interpreter and the search see only the current message, never the history, the saved place or memory facts.
 */
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { verifyRoutesBeforeEachTest } from "./route-verification.js";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

const client = new PGlite();
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
mock.module(new URL("../src/db/client.js", import.meta.url).href, {
  namedExports: { db: drizzle(client), pool: { query: (sql, params) => client.query(sql, params) } },
});
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: {
    requireSession: (req, res, next) => (req.authSession ? next() : res.status(401).json({ error: "Sign in is required." })),
    loadOptionalSession: (_req, _res, next) => next(),
  },
});
// The interpreter (a small model) is replaced by one that records its input and says a search is needed.
const interpreterCalls = [];
mock.module(new URL("../src/search/intent.js", import.meta.url).href, {
  namedExports: {
    interpretSearchIntent: async (message, history) => {
      interpreterCalls.push({ message, history });
      return { needs_search: true, topic: "Mars rover", query_type: "latest_news", timeframe: "", entities: ["Mars rover"], search_query: "Mars rover latest news" };
    },
  },
});

const { config } = await import("../src/config.js");
config.moderationApiKey = "";
config.moderationDataPolicyApproved = false;
config.providerKeys.primaryFree = "";
config.providerKeys.paid = "fixture-key";
config.providerBaseUrls.paid = "https://openrouter.ai/api/v1";
config.lumenChatRoute = "paid-zdr";
config.lumenPaidZdrProviders = ["fixture-host"];
config.chatModels.lumenFallback1 = "fixture-lumen";
config.modelMarketplaceEnabled = true;
config.providerKeys.google = "fixture-google-key";
config.geminiDataPolicyVerified = true;
Object.assign(config, { searchProvider: "brave", braveSearchEnabled: true, braveSearchStorage: false, braveSearchBudget: 25000000, braveSearchApiKey: "fixture-brave" });

const { setMarketplaceReferenceForTests } = await import("../src/models/marketplace.js");
const { providerEndpointUrl, getModelConfig } = await import("../src/chat/providers.js");
const { requiresFreshWebSearch } = await import("../src/chat/web-search.js");
const THIRD_PARTY = "gemini-helium";
setMarketplaceReferenceForTests(THIRD_PARTY, { ok: true, reason: "read", checkedAt: Date.now(), evidence: { endpoint: { provider_name: "Google AI Studio", pricing: { prompt: "0.000001", completion: "0.000005", input_cache_read: "0.0000001" }, context_length: 1_050_000, supported_parameters: ["tools"] }, inputModalities: ["image", "text"] } });
const GOOGLE_BASE = providerEndpointUrl(getModelConfig(THIRD_PARTY).chain[0]).replace(/\/chat\/completions$/, "");

const frame = (chunk) => `data: ${JSON.stringify(chunk)}\n\n`;
const usage = { prompt_tokens: 40, completion_tokens: 12 };
const answer = (text) => new Response([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }], usage }].map(frame).join(""), { headers: { "Content-Type": "text/event-stream" } });
const NEWS = { grounding: { generic: [{ title: "Tech news today", url: "https://news.example/tech-today", snippets: ["SEARCH_RESULT_CANARY: a chipmaker announced a new processor."] }] } };
const PLACE = "Anchoragetown";
const MEMORY = "MEMORY_FACT_CANARY likes teal";
const HISTORY = "HISTORY_CANARY project Bluebird";

let n = 0;
async function serve(t, { userId = `tp-search-${++n}`, model } = {}) {
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled, memory_save_enabled) VALUES ($1, true, true) ON CONFLICT DO NOTHING", [userId]);
  if (model !== "lumen") await client.query("INSERT INTO subscriptions (user_id, tier, status, current_period_started_at, current_period_ends_at, billing_source) VALUES ($1, 'max', 'active', now() - interval '5 days', now() + interval '25 days', 'stripe')", [userId]);
  await client.query("INSERT INTO account_preferences (user_id, location_mode, location_city, location_country, location_timezone) VALUES ($1, 'city', $2, 'US', 'America/Anchorage') ON CONFLICT (user_id) DO NOTHING", [userId, PLACE]);
  await client.query("INSERT INTO memory_facts (user_id, content, source) VALUES ($1, $2, 'manual')", [userId, MEMORY]);
  const state = { upstream: [], searches: [] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.startsWith(config.providerBaseUrls.paid) || href.startsWith(GOOGLE_BASE)) {
      if (href.includes("/generation")) return new Response("{}", { status: 404 });
      const request = JSON.parse(init.body);
      state.upstream.push(request);
      if (request.stream !== true) return Response.json({ choices: [{ message: { role: "assistant", content: "Here is today's tech news [1]." }, finish_reason: "stop" }], usage });
      return answer("Here is today's tech news [1].");
    }
    if (href === "https://api.search.brave.com/res/v1/llm/context") {
      state.searches.push(JSON.parse(init.body).q);
      return Response.json(NEWS);
    }
    if (href.startsWith("http://127.0.0.1")) return realFetch(url, init);
    throw new Error(`Unexpected outbound request in test: ${new URL(href).host}`);
  };
  const { default: express } = await import("express");
  const { chatRouter } = await import("../src/chat/router.js");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.authSession = { user: { id: userId } }; next(); });
  app.use("/api/chat", chatRouter);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => { globalThis.fetch = realFetch; return new Promise((resolve) => server.close(resolve)); });
  const url = `http://127.0.0.1:${server.address().port}/api/chat/stream`;
  state.send = async (body) => {
    state.upstream = []; state.searches = []; interpreterCalls.length = 0;
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: model ?? THIRD_PARTY, ...body }) });
    const raw = await response.text();
    const events = raw.split("\n\n").map((block) => ({ event: block.match(/^event:\s*(.+)$/m)?.[1], data: block.match(/^data:\s*(.+)$/m)?.[1] }))
      .filter((item) => item.event && item.data).map((item) => ({ event: item.event, data: JSON.parse(item.data) }));
    return { events, done: events.find((e) => e.event === "complete")?.data, upstream: [...state.upstream], searches: [...state.searches], interpreted: [...interpreterCalls] };
  };
  return state;
}
const modelText = (upstream) => JSON.stringify(upstream.map((request) => request.messages ?? request.input ?? request.contents));
const toolNames = (request) => (request.tools ?? []).map((tool) => tool.function?.name ?? tool.name);

verifyRoutesBeforeEachTest();

test("the wording gap: a time word, 'going on' and a daily-changing subject search; the person's own day does not", () => {
  for (const message of ["Whats going on in tech today?", "What is going on in tech this week?", "what is going on in AI right now", "Whats happening in science today?"]) {
    assert.equal(requiresFreshWebSearch(message), true, message);
  }
  for (const message of ["How are you today?", "What should I cook today?", "What is going on with you today?", "Help me write a business plan today",
    "Can you explain how tech works?", "What is going on in my business today?", "I am going on a trip today, any packing tips?"]) {
    assert.equal(requiresFreshWebSearch(message), false, message);
  }
});

for (const model of ["lumen", THIRD_PARTY]) {
  test(`"Whats going on in tech today?" is searched on ${model}, and the results reach the model`, async (t) => {
    const chat = await serve(t, { model });
    const { done, searches, upstream } = await chat.send({ message: "Whats going on in tech today?" });
    assert.equal(searches.length, 1);
    assert.match(searches[0], /tech/i);
    assert.equal(done?.webSearched, true);
    assert.match(modelText(upstream), /SEARCH_RESULT_CANARY/);
  });

  test(`a question only the interpreter recognises is searched on ${model}, planned from the current message alone`, async (t) => {
    const chat = await serve(t, { model });
    const { done, searches, interpreted } = await chat.send({ message: "Anything new with the Mars rover?" });
    assert.equal(interpreted.length, 1);
    assert.equal(interpreted[0].message, "Anything new with the Mars rover?");
    assert.deepEqual(interpreted[0].history, []);
    assert.equal(searches.length, 1);
    assert.match(searches[0], /Mars rover/i);
    assert.equal(done?.webSearched, true);
  });
}

test("on a third-party model, picking web search searches a message that would not search on its own", async (t) => {
  const chat = await serve(t);
  const { done, searches } = await chat.send({ message: "Tell me about the Eiffel Tower", webSearch: true });
  assert.equal(searches.length, 1);
  assert.equal(done?.webSearched, true);
  const picked = await chat.send({ message: "Tell me about the Louvre", selectedConnectors: ["web_search"] });
  assert.equal(picked.searches.length, 1);
});

test("on a third-party model, saying not to search wins over the search toggle", async (t) => {
  const chat = await serve(t);
  const { done, searches, interpreted } = await chat.send({ message: "Don't search the web. Whats going on in tech today?", webSearch: true });
  assert.deepEqual(searches, []);
  assert.deepEqual(interpreted, []);
  assert.equal(done?.webSearched, false);
});

test("on a third-party model, a private request is not searched", async (t) => {
  const chat = await serve(t);
  const { searches } = await chat.send({ message: "Summarise my emails from today" });
  assert.deepEqual(searches, []);
});

test("a third-party search turn sends no history, saved place or memory to the interpreter, the search or the model", async (t) => {
  const chat = await serve(t);
  const first = await chat.send({ message: `Remember this: ${HISTORY}. Say ok.` });
  const conversationId = first.done?.conversationId;
  assert.ok(conversationId);
  const { searches, interpreted, upstream } = await chat.send({ conversationId, message: "Anything new with the Mars rover?" });
  assert.equal(searches.length, 1);
  assert.deepEqual(interpreted[0].history, []);
  for (const canary of [HISTORY, PLACE, MEMORY, "Bluebird"]) {
    assert.doesNotMatch(searches.join(" "), new RegExp(canary));
    assert.doesNotMatch(JSON.stringify(interpreted), new RegExp(canary));
  }
  const sent = modelText(upstream);
  // Saved memory is read in every chat whatever the model (unified memory, test/unified-memory.test.js); it never shapes the search.
  // The saved place never reaches a protected chat's model.
  for (const canary of [PLACE]) {
    const at = sent.indexOf(canary);
    assert.equal(at, -1, `${canary} reached the model: …${sent.slice(Math.max(0, at - 240), at + 80)}…`);
  }
});

test("with no web_search tool on the request (Brave without storage rights), a third-party turn still receives the results", async (t) => {
  const chat = await serve(t);
  const { upstream, done } = await chat.send({ message: "Whats going on in tech today?" });
  assert.ok(upstream.length > 0);
  for (const request of upstream) assert.ok(!toolNames(request).includes("web_search"));
  assert.match(modelText(upstream), /SEARCH_RESULT_CANARY/);
  // The searched answer is not stored: with no storage rights the turn is transient (src/chat/transient-context.js).
  assert.equal(done?.transientSearch, true);
});
