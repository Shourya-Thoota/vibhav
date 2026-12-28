process.env.COMPOSIO_API_KEY = "ck_test_fixture_only";
/**
 * Multi-step tool turns and their time limits (2026-11-21), on the real /api/chat/stream route. Production cut two-step tool turns (a web
 * search, then Google Drive) at 120 s: one deadline covered every model step. These tests drive the route with a scripted upstream and a
 * controllable clock (Date.now is offset; nothing waits for real minutes):
 *   - a first step that "takes" 130 s no longer leaves the second without time: the turn completes, with no provider timeout;
 *   - heartbeats (": ping") keep coming while the turn runs, and every phase is announced across both steps;
 *   - a turn past its 5-minute cap ends with the honest timeout message, not "temporarily unavailable";
 *   - the reply is no longer listed by GET /api/chat/replies once it has completed, failed or timed out;
 *   - two independent reads in one step run together, and the model gets both results.
 * Doubles: the model upstream (scripted SSE, in-process) and the connector provider. No network, no real account.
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
mock.module(new URL("../src/db/client.js", import.meta.url).href, {
  namedExports: { db: drizzle(client), pool: { query: (sql, params) => client.query(sql, params) } },
});
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: {
    requireSession: (req, res, next) => (req.authSession ? next() : res.status(401).json({ error: "Sign in is required." })),
    loadOptionalSession: (_req, _res, next) => next(),
  },
});

const adapterHref = new URL("../src/connectors/composio-adapter.js", import.meta.url).href;
const adapter = await import(adapterHref);
const provider = { respond: async () => ({ data: {} }), calls: [] };
mock.module(adapterHref, {
  namedExports: {
    ...Object.fromEntries(Object.entries(adapter)),
    executeComposioTool: async (args) => {
      provider.calls.push({ toolSlug: args.toolSlug, startedAt: Date.now() });
      return provider.respond(args);
    },
  },
});

const { config } = await import("../src/config.js");
config.moderationApiKey = "";
// The classifier falls back to the router key since moderation moved there (43fa86f); its approval is what keeps it off here.
config.moderationDataPolicyApproved = false;
config.providerKeys.primaryFree = "";
config.providerKeys.paid = "fixture-key";
config.chatModels.vesper = "fixture-vesper";
config.vesperTransport = "router";
const { connectUserConnector } = await import("../src/connectors/service.js");
const router = await import("../src/chat/router.js");
const { CHAT_STEP_MAX_MS, CHAT_TURN_MAX_MS, REPLY_TIMEOUT_MESSAGE, STREAM_TIMING, isReplyTimeout, parallelReadToolCalls, buildStructuredToolExchangeForCalls, stepDeadline, statusTopic } = router;
const { InferenceUnavailableError } = await import("../src/chat/providers.js");
const liveReplies = await import("../src/chat/live-replies.js");

const frame = (chunk) => `data: ${JSON.stringify(chunk)}\n\n`;
const sse = (chunks) => new Response(chunks.map(frame).join(""), { headers: { "Content-Type": "text/event-stream" } });
const usage = { prompt_tokens: 40, completion_tokens: 12 };
const call = (id, name) => ({ index: Number(id.slice(-1)) - 1, id, type: "function", function: { name, arguments: "{}" } });
const toolTurn = (calls) => sse([
  { choices: [{ delta: { content: "I'll check your channel first. " } }] },
  { choices: [{ delta: { tool_calls: calls } }] },
  { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage },
]);
const answerTurn = (text) => sse([...text.split(/(?<= )/).map((content) => ({ choices: [{ delta: { content } }] })), { choices: [{ delta: {}, finish_reason: "stop" }], usage }]);

// The clock: Date.now() runs on real time plus an offset the upstream double moves forward, to stand for a slow step. The in-memory
// database reads the same clock for its own timers, so it is closed when the file is done (or those timers would hold the process).
let offset = 0;
const realNow = Date.now.bind(Date);
mock.method(Date, "now", () => realNow() + offset);
test.after(async () => { offset = 0; await client.close(); });

let userCounter = 0;
async function run(t, { calls = [call("call_1", "youtube_get_my_channel")], stepOneTakesMs = 0, stepOneRealDelayMs = 0, answer = "Your channel is Fixture Channel." } = {}) {
  const userId = `timeout-user-${++userCounter}`;
  offset = 0;
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled) VALUES ($1, false) ON CONFLICT DO NOTHING", [userId]);
  await client.query("INSERT INTO subscriptions (user_id, tier, status) VALUES ($1, 'pro', 'active') ON CONFLICT DO NOTHING", [userId]);
  await connectUserConnector(userId, "youtube", { accessToken: "tok_youtube_test", scopes: [], metadata: { accountId: `acct_fixture_timeout_${userCounter}` } });
  provider.calls.length = 0;
  const upstream = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.startsWith(config.providerBaseUrls.paid)) {
      if (href.includes("/generation")) return new Response("{}", { status: 404 });
      upstream.push({ body: JSON.parse(init.body), at: Date.now() });
      if (upstream.length === 1) {
        if (stepOneRealDelayMs) await new Promise((resolve) => setTimeout(resolve, stepOneRealDelayMs));
        offset += stepOneTakesMs;
        return toolTurn(calls);
      }
      return answerTurn(answer);
    }
    if (href.startsWith("http://127.0.0.1")) return realFetch(url, init);
    throw new Error(`Unexpected outbound request in test: ${new URL(href).host}`);
  };
  const { default: express } = await import("express");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.authSession = { user: { id: userId } }; next(); });
  app.use("/api/chat", router.chatRouter);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => { globalThis.fetch = realFetch; offset = 0; return new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "vesper", message: "what's my YouTube channel called, and what's new on it?", selectedConnectors: ["youtube"] }),
  });
  const raw = await response.text();
  const events = raw.split("\n\n").map((block) => ({ event: block.match(/^event:\s*(.+)$/m)?.[1], data: block.match(/^data:\s*(.+)$/m)?.[1] }))
    .filter((item) => item.event && item.data).map((item) => ({ event: item.event, data: JSON.parse(item.data) }));
  const replies = await (await fetch(`${base}/api/chat/replies`)).json();
  return { events, raw, upstream, replies, userId };
}
const phases = (events) => events.filter((e) => e.event === "status").map((e) => e.data.phase);

test("a 2-step tool turn longer than 120 s in total completes: each step has its own budget, every phase is announced, pings keep coming", async (t) => {
  provider.respond = async () => ({ data: { items: [{ id: "UC_fixture", snippet: { title: "Fixture Channel" } }] } });
  const previous = STREAM_TIMING.heartbeatMs;
  STREAM_TIMING.heartbeatMs = 40;
  t.after(() => { STREAM_TIMING.heartbeatMs = previous; });
  // Step 1 stands for 130 s (more than the old shared 120 s), and takes 250 ms of real time so pings can be seen.
  const { events, raw, upstream, replies } = await run(t, { stepOneTakesMs: 130_000, stepOneRealDelayMs: 250 });
  assert.equal(events.find((e) => e.event === "error"), undefined, `no error (${JSON.stringify(events.find((e) => e.event === "error")?.data)})`);
  assert.equal(events.find((e) => e.event === "complete")?.data.reply, "Your channel is Fixture Channel.");
  assert.equal(upstream.length, 2, "two model steps");
  assert.ok(upstream[1].at - upstream[0].at >= 130_000, "the second step started after the first had used 130 s");
  assert.ok((raw.match(/^: ping$/gm) ?? []).length >= 3, `heartbeat pings while the steps ran (${(raw.match(/^: ping$/gm) ?? []).length})`);
  // Every phase, in order, across both steps.
  const seen = phases(events);
  const order = ["thinking", "plugin_endpoint", "connector_reading", "connector_done", "responding"].map((phase) => seen.indexOf(phase));
  assert.ok(order.every((index) => index >= 0), `all phases were sent (${seen})`);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), `in order (${seen})`);
  // No raw tool name on any status.
  for (const e of events.filter((item) => item.event === "status")) assert.doesNotMatch(JSON.stringify(e.data), /youtube_get_my_channel/);
  assert.deepEqual(replies.replies, [], "the finished reply is not listed as running");
});

test("a turn past its 5-minute cap ends with the honest timeout message (not 'temporarily unavailable'), and is not left listed as running", async (t) => {
  provider.respond = async () => ({ data: { items: [{ id: "UC_fixture", snippet: { title: "Fixture Channel" } }] } });
  const { events, replies } = await run(t, { stepOneTakesMs: CHAT_TURN_MAX_MS + 10_000 });
  const error = events.find((e) => e.event === "error")?.data;
  assert.ok(error, "the turn ends with an error event");
  assert.equal(error.error, REPLY_TIMEOUT_MESSAGE);
  assert.equal(error.code, "reply-timeout");
  assert.equal(error.retryable, true);
  assert.doesNotMatch(error.error, /temporarily unavailable/i);
  assert.equal(events.find((e) => e.event === "complete"), undefined);
  assert.deepEqual(replies.replies, [], "a timed-out reply is not listed as running");
});

test("two independent reads in one step run together, and the model gets one result per call", async (t) => {
  const order = [];
  provider.respond = async (args) => { order.push(`start:${args.toolSlug}`); await new Promise((resolve) => setTimeout(resolve, 60)); order.push(`end:${args.toolSlug}`); return { data: { items: [{ id: "UC_fixture", snippet: { title: "Fixture Channel" } }] } }; };
  const { events, upstream } = await run(t, { calls: [call("call_1", "youtube_get_my_channel"), call("call_2", "youtube_get_my_channel")] });
  assert.equal(events.find((e) => e.event === "error"), undefined);
  assert.equal(provider.calls.length, 2, "both reads ran");
  assert.deepEqual(order.slice(0, 2).map((item) => item.split(":")[0]), ["start", "start"], `both started before either ended (${order})`);
  const sent = upstream[1].body.messages;
  const assistant = sent.find((message) => message.role === "assistant" && Array.isArray(message.tool_calls));
  assert.equal(assistant.tool_calls.length, 2, "one assistant message naming both calls");
  assert.deepEqual(sent.filter((message) => message.role === "tool").map((message) => message.tool_call_id), assistant.tool_calls.map((item) => item.id), "one result per call, in order");
});

test("time limits, timeout classification, parallel-read rule and the status topic, as units", () => {
  assert.equal(CHAT_STEP_MAX_MS, 120_000);
  assert.equal(CHAT_TURN_MAX_MS, 300_000);
  assert.equal(stepDeadline(1_000_000 + 300_000, 1_000_000), 1_000_000 + 120_000, "a step gets its own 120 s");
  assert.equal(stepDeadline(1_000_000 + 300_000, 1_000_000 + 250_000), 1_000_000 + 300_000, "but never past the turn's cap");
  const timedOut = Object.assign(new InferenceUnavailableError(), { stageCode: "provider-timeout" });
  const stalled = Object.assign(new InferenceUnavailableError(), { stageCode: "provider-stalled", exhausted: true });
  const busy = Object.assign(new InferenceUnavailableError(), { stageCode: "provider-stalled", rateLimited: true });
  const outage = Object.assign(new InferenceUnavailableError(), { stageCode: "provider-error", exhausted: true });
  assert.equal(isReplyTimeout(timedOut), true, "a step out of time");
  assert.equal(isReplyTimeout(stalled), true, "a silent stream (idle timeout) is a timeout too");
  assert.equal(isReplyTimeout(busy), false, "a rate limit is not");
  assert.equal(isReplyTimeout(outage), false, "an outage is not");
  assert.equal(isReplyTimeout(new Error("x")), false);
  const structured = (calls) => ({ choices: [{ message: { tool_calls: calls.map(([id, name]) => ({ id, type: "function", function: { name, arguments: '{"query":"q"}' } })) } }] });
  assert.equal(parallelReadToolCalls(structured([["a", "web_search"]]), "q"), null, "one call runs alone");
  assert.deepEqual(parallelReadToolCalls(structured([["a", "web_search"], ["b", "youtube_get_my_channel"]]), "q").map((item) => item.id), ["a", "b"]);
  assert.equal(parallelReadToolCalls(structured([["a", "web_search"], ["b", "save_memory"]]), "q"), null, "a save runs alone");
  assert.equal(parallelReadToolCalls(structured([["a", "web_search"], ["b", "generate_image"]]), "q"), null);
  const exchange = buildStructuredToolExchangeForCalls(parallelReadToolCalls(structured([["a", "web_search"], ["b", "web_search"]]), "q"), "q", ["one", "two"]);
  assert.deepEqual(exchange.map((message) => message.role), ["assistant", "tool", "tool"]);
  assert.deepEqual(exchange.slice(1).map((message) => [message.tool_call_id, message.content]), [["a", "one"], ["b", "two"]]);
  assert.equal(statusTopic("  hotels in   Lisbon and Porto  "), "hotels in Lisbon and Porto");
  assert.ok(statusTopic("x".repeat(100)).length <= 60);
  assert.equal(statusTopic(""), undefined);
});

test("an orphaned run (never finished) is finished and dropped from the running list once past the turn's cap", () => {
  liveReplies.resetLiveRepliesForTest();
  let aborted = false;
  const entry = liveReplies.startLiveReply({ userId: "u-orphan", abort: () => { aborted = true; } });
  assert.equal(liveReplies.runningRepliesFor("u-orphan").length, 1, "running while young");
  assert.ok(liveReplies.MAX_RUN_MS > CHAT_TURN_MAX_MS, "the registry outlives the longest legitimate turn");
  assert.deepEqual(liveReplies.runningRepliesFor("u-orphan", Date.now() + liveReplies.MAX_RUN_MS + 1_000), [], "dropped past the maximum");
  assert.equal(entry.done, true, "and finished");
  assert.equal(aborted, true, "and stopped");
  liveReplies.resetLiveRepliesForTest();
});
