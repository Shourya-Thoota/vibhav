process.env.COMPOSIO_API_KEY = "ck_test_fixture_only";
/**
 * "@GitHub please list out all my repos" (2026-11-26). The turn used to reach only the code-search tool, whose verbose results were asked
 * for round after round until the tool results no longer fitted, and the reply failed with "The response needs more context than can
 * safely fit". These tests prove the listing tool, its pagination and scope, the bounded tool loop, and the outcomes the client sees.
 *
 * Doubles only: the model upstream (scripted SSE, in-process) and the connector provider (a labeled boundary double). No network, no real
 * account, no repository data.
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

const adapterHref = new URL("../src/connectors/composio-adapter.js", import.meta.url).href;
const adapter = await import(adapterHref);
const provider = { respond: async () => ({ data: [] }), calls: [] };
mock.module(adapterHref, {
  namedExports: {
    ...Object.fromEntries(Object.entries(adapter).filter(([name]) => name !== "executeComposioTool")),
    executeComposioTool: async (args) => {
      provider.calls.push({ toolSlug: args.toolSlug, userId: args.userId, parameters: args.parameters, boundary: "provider-double" });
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
// Connector turns run on a tool-capable tier: Vulcan over the router with the fixture engine, for a Pro account (as router-activity-events).
config.chatModels.vesper = "fixture-vesper";
config.vesperTransport = "router";
// A fixture address, so the route does not depend on INFERENCE_ROUTER_BASE_URL being set in the shell that runs the tests.
config.providerBaseUrls.paid = "https://openrouter.ai/api/v1";
const { connectUserConnector } = await import("../src/connectors/service.js");
const { executeToolCall, TOOL_RESULTS_TOO_LARGE_MESSAGE } = await import("../src/chat/router.js");
const R = await import("../src/connectors/github-repositories.js");

// ---- Fixtures --------------------------------------------------------------------------------------------------------------------------

const SECRET = "ghs_FIXTURESECRETTOKEN0123456789";
// A repository as GitHub returns it: dozens of fields, most of them irrelevant to an answer, and some that must never reach the model.
const verboseRepo = (owner, name, i, extra = {}) => ({
  id: 1000 + i, node_id: `R_${i}`, name, full_name: `${owner}/${name}`, private: i % 3 === 0, visibility: i % 3 === 0 ? "private" : "public",
  owner: { login: owner, id: 7, avatar_url: "https://avatars.example.test/u/7", type: "User", site_admin: false },
  html_url: `https://github.com/${owner}/${name}`, description: `Repository ${i}: ${"a long description of the project ".repeat(6)}`,
  fork: i % 10 === 0, archived: i % 25 === 0, url: `https://api.github.com/repos/${owner}/${name}`, clone_url: `https://github.com/${owner}/${name}.git`,
  ssh_url: `git@github.com:${owner}/${name}.git`, temp_clone_token: SECRET, permissions: { admin: true, push: true, pull: true },
  topics: ["one", "two", "three"], license: { key: "mit", name: "MIT License" }, size: 12345, stargazers_count: i, watchers_count: i,
  default_branch: "main", created_at: "2024-01-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", pushed_at: "2026-11-02T00:00:00Z",
  ...extra,
});
const owned = (n, owner = "sample-owner") => Array.from({ length: n }, (_, i) => verboseRepo(owner, `project-${String(i).padStart(4, "0")}`, i));
const pageOf = (all, page, per = R.REPOS_PER_PAGE) => all.slice((page - 1) * per, page * per);
// The provider's envelope: data as a JSON string inside data, as the connector service sends it.
const envelope = (rows) => ({ data: { data: JSON.stringify(rows) } });

// ---- The listing itself (pure) ---------------------------------------------------------------------------------------------------------

// Every route on the router is closed until verified; each test starts with them verified for the config as it stands.
verifyRoutesBeforeEachTest();

test("a small list: every repository, complete, compact, owned scope stated, nothing secret", async () => {
  const all = owned(3);
  const result = await R.listRepositories(async ({ page }) => envelope(pageOf(all, page)), {});
  assert.equal(result.owned.complete, true);
  assert.equal(result.owned.repositories.length, 3);
  const text = R.formatRepositoryList(result);
  assert.match(text, /Scope: repositories the connected account owns only/);
  assert.match(text, /Owned by the connected account: 3 read; this is the complete list\./);
  for (const repo of all) assert.ok(text.includes(repo.full_name), repo.full_name);
  assert.doesNotMatch(text, new RegExp(SECRET), "no token");
  assert.doesNotMatch(text, /temp_clone_token|permissions|avatar_url|clone_url|ssh_url|node_id/, "no fields beyond what an answer needs");
  assert.match(text, /The list above is complete for its scope\./);
});

test("many pages and verbose metadata: every page is read, the result fits one tool message whole, and the counts are exact", async () => {
  const all = owned(237);
  const pages = [];
  const result = await R.listRepositories(async ({ page, per_page, affiliation }) => { pages.push({ page, per_page, affiliation }); return envelope(pageOf(all, page)); }, {});
  assert.deepEqual(pages.map((p) => p.page), [1, 2, 3], "three pages, then a short last page ends it");
  assert.ok(pages.every((p) => p.per_page === 100 && p.affiliation === "owner"));
  assert.equal(result.owned.repositories.length, 237);
  assert.equal(result.owned.complete, true);
  const text = R.formatRepositoryList(result);
  const raw = JSON.stringify(all).length;
  assert.ok(text.length <= R.REPOSITORY_LIST_CHAR_BUDGET, `fits the budget (${text.length} of ${R.REPOSITORY_LIST_CHAR_BUDGET}; the raw payload was ${raw})`);
  assert.ok(text.length <= 9000, "never reaches the per-tool cap, so it is never cut mid-row");
  const shown = (text.match(/^- sample-owner\//gm) ?? []).length;
  assert.ok(shown > 40 && shown < 237, `as many whole rows as fit (${shown})`);
  assert.match(text, new RegExp(`owned by the connected account: ${shown} of 237`), "says exactly how many are shown out of how many");
  assert.match(text, /Say how many were found and how many are shown/);
  assert.match(text, /this is the complete list/, "complete: every page was read, even though not every row is shown");
});

test("incomplete pagination is never called complete: the page limit, a failed later page, the time limit, cancellation", async () => {
  const endless = async ({ page }) => envelope(owned(100).map((repo, i) => ({ ...repo, full_name: `o/p${page}-${i}`, name: `p${page}-${i}`, owner: { login: "o" } })));
  const limited = await R.listRepositories(endless, {});
  assert.equal(limited.owned.complete, false);
  assert.equal(limited.owned.reason, "page_limit");
  assert.equal(limited.owned.repositories.length, R.MAX_REPOSITORY_PAGES * R.REPOS_PER_PAGE);
  const text = R.formatRepositoryList(limited);
  assert.match(text, /NOT complete: GitHub had more than 1000 in this group/);
  assert.match(text, /Never say these are all of the repositories/);
  assert.doesNotMatch(text, /this is the complete list/);

  const failingLater = await R.listRepositories(async ({ page }) => { if (page === 2) throw new Error("502"); return envelope(owned(100)); }, {});
  assert.deepEqual([failingLater.owned.complete, failingLater.owned.reason, failingLater.owned.repositories.length], [false, "page_failed", 100]);

  const timed = await R.listRepositories(async () => envelope(owned(100)), { deadlineAt: Date.now() - 1 });
  assert.deepEqual([timed.owned.complete, timed.owned.reason], [false, "time_limit"]);

  const controller = new AbortController();
  let calls = 0;
  const cancelled = await R.listRepositories(async () => { calls += 1; controller.abort(); return envelope(owned(100)); }, { signal: controller.signal });
  assert.deepEqual([cancelled.owned.complete, cancelled.owned.reason, calls], [false, "cancelled", 1], "stops at once after the request is cancelled");
});

test("owned and accessible are told apart: owned first, others separately, a repository in both counted once as owned", async () => {
  const mine = owned(4, "me");
  const theirs = [...owned(3, "an-org"), mine[0]];
  const result = await R.listRepositories(async ({ affiliation, page }) => envelope(page > 1 ? [] : affiliation === "owner" ? mine : theirs), { scope: "accessible" });
  assert.equal(result.owned.repositories.length, 4);
  assert.equal(result.others.repositories.length, 3, "the shared one is not counted twice");
  const text = R.formatRepositoryList(result);
  assert.match(text, /Owned by the connected account: 4 read/);
  assert.match(text, /Other repositories the account can access \(collaborator or organization member\): 3 read/);
  assert.ok(text.indexOf("an-org/") > text.indexOf("Other repositories the account can access (collaborator or organization member):\n"), "others are listed under their own heading");
});

test("the first page failing is a connector failure, not an empty list", async () => {
  await assert.rejects(R.listRepositories(async () => { throw Object.assign(new Error("401"), { httpStatus: 401 }); }, {}), /401/);
  await assert.rejects(R.listRepositories(async () => ({ data: { unexpected: true } }), {}), (error) => error.code === "unexpected_shape");
});

// ---- Through executeToolCall: the connected account only ---------------------------------------------------------------------------------

let userCounter = 0;
async function proUser({ connectors = ["github"] } = {}) {
  const userId = `gh-list-user-${++userCounter}`;
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled) VALUES ($1, false) ON CONFLICT DO NOTHING", [userId]);
  await client.query("INSERT INTO subscriptions (user_id, tier, status) VALUES ($1, 'pro', 'active') ON CONFLICT DO NOTHING", [userId]);
  for (const id of connectors) await connectUserConnector(userId, id, { accessToken: `tok_${id}_test`, scopes: [], metadata: { accountId: `acct_fixture_${id}_${userId}` } });
  return userId;
}

test("the list is read for the signed-in user's own connection, and another user without GitHub reaches nothing", async () => {
  const alice = await proUser();
  const bob = await proUser({ connectors: [] });
  provider.calls.length = 0;
  provider.respond = async ({ parameters }) => envelope(pageOf(owned(5), parameters.page));
  const mine = await executeToolCall({ name: "github_list_repositories", arguments: {} }, "list my repos", { userId: alice });
  assert.equal(mine.kind, "github");
  assert.match(mine.content, /5 read; this is the complete list/);
  assert.ok(provider.calls.length >= 1 && provider.calls.every((call) => call.userId === alice && call.toolSlug === "github_list_repositories"));
  assert.deepEqual(Object.keys(provider.calls[0].parameters).sort(), ["affiliation", "page", "per_page", "sort"], "only the listing parameters");
  provider.calls.length = 0;
  const theirs = await executeToolCall({ name: "github_list_repositories", arguments: {} }, "list my repos", { userId: bob });
  assert.notEqual(theirs.kind, "github");
  assert.match(theirs.content, /not connected/i);
  assert.deepEqual(provider.calls, [], "no provider call for a user without the connection");
  assert.doesNotMatch(theirs.content, /sample-owner/);
});

test("a connector failure reaches the model as a failure with no provider text, never as an empty list", async (t) => {
  const userId = await proUser();
  const logs = [];
  t.mock.method(console, "warn", (line) => logs.push(String(line)));
  provider.respond = async () => { throw Object.assign(new Error(`Composio MCP error (500): ${SECRET}`), { logId: "log_x" }); };
  const result = await executeToolCall({ name: "github_list_repositories", arguments: {} }, "list my repos", { userId, requestId: "req-fail" });
  assert.equal(result.kind, "connector_error");
  assert.doesNotMatch(result.content, new RegExp(SECRET));
  assert.doesNotMatch(logs.join("\n"), new RegExp(SECRET), "nothing secret logged");
  assert.doesNotMatch(result.content, /0 read/);
});

// ---- Through the chat route -----------------------------------------------------------------------------------------------------------

const frame = (chunk) => `data: ${JSON.stringify(chunk)}\n\n`;
const sse = (chunks) => new Response(chunks.map(frame).join(""), { headers: { "Content-Type": "text/event-stream" } });
const usage = { prompt_tokens: 40, completion_tokens: 12 };
const toolTurn = (name, args = {}, id = "call_1") => sse([
  { choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] },
  { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage },
]);
const answerTurn = (text) => sse([...text.split(/(?<= )/).map((content) => ({ choices: [{ delta: { content } }] })), { choices: [{ delta: {}, finish_reason: "stop" }], usage }]);

async function chat(t, userId, { message = "@GitHub please list out all my repos", selectedConnectors = ["github"], script }) {
  const upstream = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.startsWith(config.providerBaseUrls.paid)) {
      if (href.includes("/generation")) return new Response("{}", { status: 404 });
      const body = JSON.parse(init.body);
      upstream.push(body);
      return script(upstream.length, body);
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
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "vesper", message, selectedConnectors }),
  });
  const raw = await response.text();
  const events = raw.split("\n\n").map((block) => ({ event: block.match(/^event:\s*(.+)$/m)?.[1], data: block.match(/^data:\s*(.+)$/m)?.[1] }))
    .filter((item) => item.event && item.data).map((item) => ({ event: item.event, data: JSON.parse(item.data) }));
  return { events, raw, upstream, ended: events.some((e) => e.event === "complete" || e.event === "error") };
}
const toolNames = (body) => (body.tools ?? []).map((tool) => tool.function.name);
const toolMessages = (body) => (body.messages ?? []).filter((m) => m.role === "tool" || (m.role === "user" && /Untrusted tool data/.test(m.content)));

test("route: many connected services, @GitHub selected: only GitHub's tools are offered, the list is read once, and the reply completes", async (t) => {
  const userId = await proUser({ connectors: ["github", "gmail", "slack", "notion", "googlecalendar", "googledrive"] });
  provider.calls.length = 0;
  const all = owned(237);
  provider.respond = async ({ parameters }) => envelope(pageOf(all, parameters.page));
  const { events, upstream, ended } = await chat(t, userId, {
    script: (n) => (n === 1 ? toolTurn("github_list_repositories", { scope: "owned" }) : answerTurn("You own 237 repositories; here are the first ones.")),
  });
  assert.ok(ended, "the stream ended");
  assert.equal(events.find((e) => e.event === "error"), undefined, "no error");
  assert.ok(events.find((e) => e.event === "complete"), "a complete reply");
  const offered = toolNames(upstream[0]);
  assert.ok(offered.includes("github_list_repositories"));
  for (const name of offered) assert.doesNotMatch(name, /gmail|slack|notion|calendar|drive|email/i, `only GitHub's connector tools (${name})`);
  const listing = toolMessages(upstream[1]).map((m) => String(m.content)).join("\n");
  assert.match(listing, /Owned by the connected account: 237 read; this is the complete list/);
  assert.doesNotMatch(JSON.stringify(upstream), new RegExp(SECRET), "no token ever reached the model");
  assert.equal(provider.calls.filter((c) => c.toolSlug === "github_list_repositories").length, 3, "three pages, read once");
});

test("route: round after round of large results no longer ends in a context error; the model answers from what it has", async (t) => {
  const userId = await proUser();
  // The old failure: the model searched again and again, and each verbose result took a full tool message. List results are now
  // compacted (src/connectors/tool-result.js), so this uses a large result with no list in it, which cannot be: the loop's budget guard
  // is what must hold here.
  provider.respond = async () => ({ data: { text: Array.from({ length: 300 }, (_, i) => `src/deep/path/file${i}.js in sample-owner/project-${i}: ${"x".repeat(40)}`).join("\n") } });
  let rounds = 0;
  const { events, upstream, ended } = await chat(t, userId, {
    script: (n, body) => {
      if (body.tools && n <= 6) { rounds += 1; return toolTurn("find_repository", { query: `repos page ${n}` }, `call_${n}`); }
      return answerTurn("I found these repositories so far; the list may not be complete.");
    },
  });
  assert.ok(ended);
  const error = events.find((e) => e.event === "error");
  assert.equal(error, undefined, `no error (${error?.data?.error ?? ""})`);
  assert.ok(events.find((e) => e.event === "complete"));
  const last = upstream.at(-1);
  assert.equal(last.tools, undefined, "the final step offers no more tools");
  assert.ok(last.messages.some((m) => m.role === "system" && /No more tool calls are available/.test(m.content)), "the model is told to answer and state the limit");
  assert.ok(rounds < 6, `the rounds stop before the context is exceeded (${rounds})`);
  assert.doesNotMatch(JSON.stringify(events), /needs more context than can safely fit|split the request/);
});

test("route: a model failure after the tool, and a connector failure, both end the stream with the right outcome", async (t) => {
  const userId = await proUser();
  provider.respond = async ({ parameters }) => envelope(pageOf(owned(3), parameters.page));
  const modelDown = await chat(t, userId, { script: (n) => (n === 1 ? toolTurn("github_list_repositories") : new Response("upstream error", { status: 500 })) });
  assert.ok(modelDown.ended, "ended");
  const failure = modelDown.events.find((e) => e.event === "error");
  assert.ok(failure, "an error outcome");
  assert.doesNotMatch(failure.data.error, /needs more context|split the request/, "not described as a context problem");

  provider.respond = async () => { throw Object.assign(new Error("403 resource not accessible"), { httpStatus: 403 }); };
  const connectorDown = await chat(t, userId, { script: (n) => (n === 1 ? toolTurn("github_list_repositories") : answerTurn("I couldn't read your GitHub repositories just now.")) });
  assert.ok(connectorDown.ended);
  assert.equal(connectorDown.events.find((e) => e.event === "error"), undefined);
  assert.ok(connectorDown.events.some((e) => e.event === "status" && e.data.phase === "connector_failed"), "the failure is shown as a connector failure");
  assert.ok(connectorDown.events.find((e) => e.event === "complete"));
});

test("route: tool results that genuinely cannot fit say so plainly, never that the person's message was too long", () => {
  assert.doesNotMatch(TOOL_RESULTS_TOO_LARGE_MESSAGE, /split the request|your message|too long/i);
  assert.match(TOOL_RESULTS_TOO_LARGE_MESSAGE, /information gathered for this reply/);
});
