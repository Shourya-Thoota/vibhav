process.env.COMPOSIO_API_KEY = "ck_test_fixture_only";
/**
 * Full connector tool coverage with on-demand loading (2026-11-26). Catalog integrity, read vs write classification, the turn's tool set
 * (only the connectors a turn needs), compact and bounded list results, account isolation, and the discovery flow through the real
 * /api/chat/stream route. Doubles only: an in-memory database, a scripted model upstream and a labeled provider double. No network, no
 * real account, no paid call.
 */
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { verifyRoutesBeforeEachTest } from "./route-verification.js";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

// Synthetic mappings exercise dormant payload handling only. Real restrictions
// are tested independently for every schema in connector-restricted-writes.
const policyUrl = new URL("../src/connectors/write-policy.js", import.meta.url).href;
const realPolicy = await import(policyUrl);
mock.module(policyUrl, { namedExports: {
  mappedWrite: (id, name) => realPolicy.mappedWrite(id, name) || ["notion_append_block_children", "slack_post_message"].includes(name),
} });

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
    ...Object.fromEntries(Object.entries(adapter).filter(([name]) => !["executeComposioTool", "uploadComposioFile"].includes(name))),
    uploadComposioFile: async ({ buffer }) => {
      provider.calls.push({ handoff:buffer.toString() });
      return { s3key:"synthetic" };
    },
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
config.chatModels.vesper = "fixture-vesper";
config.vesperTransport = "router";
// The router's address, set here so the route does not depend on the shell's INFERENCE_ROUTER_BASE_URL. The fetch mock answers it;
// nothing leaves the process.
config.providerBaseUrls.paid = "https://openrouter.ai/api/v1";
const { connectUserConnector, TOOL_TO_CONNECTOR_MAP, WRITE_MUTATION_TOOLS } = await import("../src/connectors/service.js");
const { CHAT_TOOLS } = await import("../src/chat/tool-calls.js");
const router = await import("../src/chat/router.js");
const { requestTokenEstimate } = await import("../src/chat/context-window.js");
const C = await import("../src/connectors/connector-catalog.js");
const S = await import("../src/chat/connector-selection.js");
const T = await import("../src/connectors/tool-result.js");
const { TOOLKIT_METADATA, TOOL_SLUG_MAP, TOOL_ARGUMENT_ALLOWLIST, pickToolArguments } = adapter;

const SECRET = "xoxb-" + "FIXTURE-SECRET-TOKEN-0123456789";
const connectorIds = Object.values(TOOLKIT_METADATA).filter((t) => t.authType !== "system").map((t) => t.id);
const toolsOf = (tools, id) => tools.filter((tool) => TOOL_TO_CONNECTOR_MAP[tool.function.name] === id);
// A third-party connector tool (weather and web search are built in, mapped to system connectors, and always offered).
const isThirdParty = (name) => connectorIds.includes(TOOL_TO_CONNECTOR_MAP[name]);

// ---- Catalog integrity --------------------------------------------------------------------------------------------------------------

// Published actions covered by an existing chat tool under another name (the same provider action).
const COVERED_BY = {
  google_docs_get_document: "read_google_doc", gmail_list_messages: "search_emails", google_calendar_list_events: "list_calendar_events",
  google_calendar_create_event: "create_calendar_event", github_search_code: "find_repository", github_commit_files: "stage_commit_edit",
};

// Every route on the router is closed until verified; each test starts with them verified for the config as it stands.
verifyRoutesBeforeEachTest();

test("every action a connector publishes is a chat tool or an alias of one", () => {
  const exposed = new Set(CHAT_TOOLS.map((tool) => tool.function.name));
  const missing = [];
  for (const toolkit of Object.values(TOOLKIT_METADATA)) {
    if (toolkit.authType === "system") continue;
    for (const name of [...(toolkit.readActions ?? []), ...(toolkit.writeActions ?? [])]) {
      if (exposed.has(name) || (COVERED_BY[name] && exposed.has(COVERED_BY[name]))) continue;
      missing.push(`${toolkit.id}:${name}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("each catalog tool: a mapped provider action, its own connector, a strict short schema, and arguments limited to the schema", () => {
  assert.equal(C.CONNECTOR_CATALOG.length, 33);
  for (const entry of C.CONNECTOR_CATALOG) {
    assert.ok(TOOL_SLUG_MAP[entry.name], `${entry.name}: has a provider action`);
    assert.equal(TOOL_TO_CONNECTOR_MAP[entry.name], entry.connector, `${entry.name}: belongs to ${entry.connector}`);
    const tool = CHAT_TOOLS.find((t) => t.function.name === entry.name);
    assert.ok(tool, `${entry.name}: offered to chat`);
    assert.equal(tool.function.parameters.additionalProperties, false);
    // At most 250 tokens per tool (a write carries its approval sentence); what a turn sends in total is checked below.
    assert.ok(requestTokenEstimate([], [tool]) <= 250, `${entry.name}: compact schema (${requestTokenEstimate([], [tool])} tokens)`);
    assert.deepEqual(TOOL_ARGUMENT_ALLOWLIST[entry.name], Object.keys(entry.properties), `${entry.name}: the provider gets the schema's keys only`);
    assert.deepEqual(Object.keys(pickToolArguments(entry.name, { ...Object.fromEntries(Object.keys(entry.properties).map((k) => [k, "v"])), injected: "x", access_token: SECRET })).sort(), entry.name === "outlook_send_mail" ? ["body", "is_html", "save_to_sent_items", "subject", "to"] : Object.keys(entry.properties).sort());
  }
});

test("reads and writes are classified: every write is approval-gated and says so, no read is", () => {
  for (const entry of C.CONNECTOR_CATALOG) {
    if (entry.access === "write") {
      assert.ok(WRITE_MUTATION_TOOLS.has(entry.name), `${entry.name} is gated`);
      assert.match(entry.description, /approval card; nothing changes until the user approves/);
    } else {
      assert.ok(!WRITE_MUTATION_TOOLS.has(entry.name), `${entry.name} is a read`);
      assert.doesNotMatch(entry.name, /create|post|send|insert|upload|delete|update/, `${entry.name}: a read's name does not suggest a change`);
    }
  }
  // CATALOG_WRITE_TOOLS was never read by anything (2026-11-28); which tools need approval comes from the risk registry (tool-risk.js).
  assert.equal(C.CATALOG_WRITE_TOOLS, undefined);
  const writes = C.CONNECTOR_CATALOG.filter((entry) => entry.access === "write").map((entry) => entry.name).sort();
  assert.deepEqual(writes, ["github_create_issue", "github_create_pull_request", "notion_append_block_children", "onedrive_upload_file", "notion_create_page", "outlook_send_mail", "slack_post_message", "slack_send_dm"].sort());
});

test("page sizes the model asks for are capped, and unknown arguments are dropped", () => {
  assert.deepEqual(C.catalogArguments("slack_list_channels", { limit: 1000, cursor: "c1", channel_types: "private", token: SECRET }), { limit: 50, cursor: "c1" });
  assert.deepEqual(C.catalogArguments("github_list_issues", { owner: "o", repo: "r", per_page: "9999", page: 2 }), { owner: "o", repo: "r", per_page: 50, page: 2 });
  assert.deepEqual(C.catalogArguments("jira_search_issues", { jql: "project = X", max_results: 0 }), { jql: "project = X", max_results: 50 });
});

// ---- On-demand loading --------------------------------------------------------------------------------------------------------------

const enabledAll = Object.fromEntries(connectorIds.map((id) => [id, true]));
const turnTools = (message, selected = []) => {
  const plan = S.turnConnectors({ message, selected, enabled: connectorIds });
  const tools = router.filterToolsForEnabledConnectors(CHAT_TOOLS, { connectorEnabled: enabledAll, selectedConnectors: selected, memoryEnabled: true, loadedConnectors: plan.loaded });
  return { plan, tools: plan.discoverable.length ? [...tools, S.loadConnectorToolSchema(plan.discoverable)] : tools };
};

test("a turn carries only its connectors' tools: @-mentioned, else named in the message, plus one discovery tool", () => {
  const github = turnTools("@GitHub please list out all my repos", ["github"]);
  assert.deepEqual(github.plan, { loaded: ["github"], discoverable: [] }, "an explicit @ choice is the whole set: no discovery");
  for (const id of connectorIds.filter((id) => id !== "github")) assert.deepEqual(toolsOf(github.tools, id), [], `no ${id} schema in a GitHub turn`);
  assert.ok(toolsOf(github.tools, "github").length >= 10);

  const named = turnTools("find my Notion page about the launch and post a summary in Slack");
  assert.deepEqual(named.plan.loaded.sort(), ["notion", "slack"]);
  assert.ok(named.tools.some((t) => t.function.name === S.LOAD_CONNECTOR_TOOL));
  for (const id of connectorIds.filter((id) => !["notion", "slack"].includes(id))) assert.deepEqual(toolsOf(named.tools, id), [], `no ${id} schema`);

  const none = turnTools("what did we decide about the launch?");
  assert.deepEqual(none.plan.loaded, []);
  assert.equal(none.tools.filter((t) => isThirdParty(t.function.name)).length, 0, "no connector schema at all");
  const discovery = none.tools.find((t) => t.function.name === S.LOAD_CONNECTOR_TOOL);
  assert.deepEqual(discovery.function.parameters.properties.connector.enum.sort(), [...connectorIds].sort());
});

test("names in a message: services by name, mail by everyday words; ordinary words do not load a service", () => {
  assert.deepEqual(S.connectorsNamedIn("summarize my latest emails", ["gmail", "outlook", "slack"]), ["gmail", "outlook"]);
  assert.deepEqual(S.connectorsNamedIn("is there a linear regression in this data?", ["linear"]), []);
  assert.deepEqual(S.connectorsNamedIn("what's on my calendar tomorrow?", ["googlecalendar", "calendly"]), ["googlecalendar"]);
  assert.deepEqual(S.connectorsNamedIn("zoom in on the chart", ["zoom"]), []);
  assert.deepEqual(S.connectorsNamedIn("open my GitHub and my Dropbox", ["github", "dropbox", "gitlab"]), ["github", "dropbox"]);
  assert.deepEqual(S.turnConnectors({ message: "check GitHub", selected: [], enabled: ["slack"] }).loaded, [], "only enabled connectors load");
});

test("tool definitions per turn stay small: one connector, three connectors, and no connector named", () => {
  const sizes = {
    oneConnector: requestTokenEstimate([], turnTools("@GitHub list my repos", ["github"]).tools),
    threeConnectors: requestTokenEstimate([], turnTools("x", ["github", "notion", "slack"]).tools),
    noneNamed: requestTokenEstimate([], turnTools("what's new?").tools),
    everyToolIfAllWereSent: requestTokenEstimate([], router.filterToolsForEnabledConnectors(CHAT_TOOLS, { connectorEnabled: enabledAll, memoryEnabled: true })),
  };
  assert.ok(sizes.oneConnector <= 3_000, JSON.stringify(sizes));
  assert.ok(sizes.threeConnectors <= 4_500, JSON.stringify(sizes));
  assert.ok(sizes.noneNamed <= 1_800, JSON.stringify(sizes));
  assert.ok(sizes.everyToolIfAllWereSent > 3 * sizes.noneNamed, "the full catalog would be several times larger, which is why it is loaded on demand");
  // Batch 0's two largest connectors (Shortcut 19 tools, Clockify 18) carry their whole agreed tool set; each tool's schema is already cut
  // to the names that need words (src/connectors/batch-0-tools.js). They have a named, higher limit, and every other connector keeps 3,000.
  const LARGER = { shortcut: 3_400, clockify: 3_400 };
  for (const id of connectorIds) {
    const own = requestTokenEstimate([], turnTools("x", [id]).tools);
    assert.ok(own <= (LARGER[id] ?? 3_000), `${id}: ${own} tokens`);
  }
});

// ---- Compact, bounded results -------------------------------------------------------------------------------------------------------

test("list and search results are reduced, bounded, counted, and say when there is more", () => {
  const verbose = Array.from({ length: 200 }, (_, i) => ({
    id: `C${i}`, name: `channel-${i}`, purpose: { value: "x".repeat(500) }, topic: { value: "y".repeat(500) }, is_private: false,
    created: 1700000000 + i, num_members: i, previous_names: ["a", "b"], shared_team_ids: ["T1"], access_token: SECRET, url: `https://example.test/c/${i}`,
  }));
  const text = T.connectorResultContent({ data: { channels: verbose, response_metadata: { next_cursor: "dGVhbTpDMDYx" } } }, "Slack", { toolName: "slack_list_channels" });
  assert.ok(text.length <= T.LIST_RESULT_CHAR_BUDGET + 400, `bounded (${text.length})`);
  assert.match(text, /^Slack returned 200 items; \d+ are shown, reduced to their main fields\./);
  assert.match(text, /There are more results \(next page: pass next_cursor "dGVhbTpDMDYx"\)\. Do not say this is everything\./);
  assert.doesNotMatch(text, new RegExp(SECRET));
  assert.doesNotMatch(text, /purpose|topic|previous_names|shared_team_ids/);
  const complete = T.connectorResultContent({ data: { items: verbose.slice(0, 3) } }, "Notion", { toolName: "notion_search" });
  assert.match(complete, /returned 3 items; all are shown\. This is the complete result for the request\./);
  assert.equal(T.compactListResult({ data: { text: "plain" } }, "X"), null, "no list: the caller uses its plain text");
  for (const name of ["slack_list_channels", "notion_search", "notion_query_database", "google_sheets_values_get", "find_repository", "dropbox_list_folder"]) assert.ok(T.isListTool(name), name);
  for (const name of ["notion_get_page", "jira_get_issue", "github_get_repo", "slack_post_message"]) assert.ok(!T.isListTool(name), name);
});

// ---- Through executeToolCall: approval, isolation, discovery ---------------------------------------------------------------------------

let n = 0;
async function proUser(connectors = []) {
  const userId = `catalog-user-${++n}`;
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled) VALUES ($1, false) ON CONFLICT DO NOTHING", [userId]);
  await client.query("INSERT INTO subscriptions (user_id, tier, status) VALUES ($1, 'pro', 'active') ON CONFLICT DO NOTHING", [userId]);
  for (const id of connectors) await connectUserConnector(userId, id, { accessToken: `tok_${id}_test`, scopes: [], metadata: { accountId: `acct_${id}_${userId}` } });
  return userId;
}

test("a write prepares an approval card and runs nothing; a read runs for the user's own account with capped, allowed arguments", async () => {
  const userId = await proUser(["slack", "notion"]);
  provider.calls.length = 0;
  const post = await router.executeToolCall({ name: "slack_post_message", arguments: { channel: "C1", text: "hello" } }, "post hello", { userId });
  assert.equal(post.kind, "pending_approval");
  assert.deepEqual(provider.calls, [], "nothing was sent before approval");
  provider.respond = async () => ({ data: { results: Array.from({ length: 120 }, (_, i) => ({ id: `p${i}`, title: `Page ${i}`, properties: { secret_token: SECRET }, url: `https://notion.example.test/p${i}` })), has_more: true, next_cursor: "cur2" } });
  const found = await router.executeToolCall({ name: "notion_search", arguments: { query: "launch", page_size: 500, filter: "x" } }, "find launch", { userId });
  assert.equal(found.kind, "notion");
  assert.equal(provider.calls.length, 1);
  assert.equal(provider.calls[0].userId, userId);
  assert.deepEqual(provider.calls[0].parameters, { query: "launch", page_size: 50 }, "allowed keys only, page size capped");
  assert.match(found.content, /Notion returned 120 items/);
  assert.match(found.content, /There are more results/);
  assert.doesNotMatch(found.content, new RegExp(SECRET));
});

test("another user without the connector reaches nothing, and the discovery tool loads only a connector the user really has", async () => {
  const owner = await proUser(["notion"]);
  const other = await proUser([]);
  provider.calls.length = 0;
  const blocked = await router.executeToolCall({ name: "notion_search", arguments: { query: "launch" } }, "find launch", { userId: other });
  assert.notEqual(blocked.kind, "notion");
  assert.deepEqual(provider.calls, [], "no provider call for a user without the connection");
  const refused = await router.executeToolCall({ name: S.LOAD_CONNECTOR_TOOL, arguments: { connector: "notion" } }, "x", { userId: other });
  assert.equal(refused.kind, "connector_tools_unavailable");
  const loaded = await router.executeToolCall({ name: S.LOAD_CONNECTOR_TOOL, arguments: { connector: "notion" } }, "x", { userId: owner });
  assert.deepEqual([loaded.kind, loaded.connector], ["connector_tools", "notion"]);
  const unknown = await router.executeToolCall({ name: S.LOAD_CONNECTOR_TOOL, arguments: { connector: "../etc" } }, "x", { userId: owner });
  assert.equal(unknown.kind, "connector_tools_unavailable");
  assert.deepEqual(provider.calls, [], "discovery itself calls no provider");
});

// ---- Through the chat route -------------------------------------------------------------------------------------------------------------

const frame = (chunk) => `data: ${JSON.stringify(chunk)}\n\n`;
const sse = (chunks) => new Response(chunks.map(frame).join(""), { headers: { "Content-Type": "text/event-stream" } });
const usage = { prompt_tokens: 40, completion_tokens: 12 };
const toolTurn = (name, args = {}, id = "call_1") => sse([
  { choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] },
  { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage },
]);
const answerTurn = (text) => sse([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }], usage }]);

test("route: no service named, so the model loads Notion on demand, then searches it; nothing else's schemas are sent", async (t) => {
  const userId = await proUser(["notion", "slack", "github", "gmail", "googledrive"]);
  provider.calls.length = 0;
  provider.respond = async () => ({ data: { results: [{ id: "p1", title: "Launch plan", url: "https://notion.example.test/p1" }] } });
  const upstream = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.startsWith(config.providerBaseUrls.paid)) {
      if (href.includes("/generation")) return new Response("{}", { status: 404 });
      upstream.push(JSON.parse(init.body));
      if (upstream.length === 1) return toolTurn(S.LOAD_CONNECTOR_TOOL, { connector: "notion" });
      if (upstream.length === 2) return toolTurn("notion_search", { query: "launch" }, "call_2");
      return answerTurn("Your launch plan is in the page Launch plan.");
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
  t.after(() => { globalThis.fetch = realFetch; return new Promise((resolve) => server.close(resolve)); });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/chat/stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "vesper", message: "where is the plan for the launch?" }) });
  const raw = await response.text();
  assert.doesNotMatch(raw, /event: error/, "no error");
  assert.match(raw, /event: complete/);
  assert.match(raw, /Read from Notion/);
  assert.doesNotMatch(raw, /Read from Slack/);
  const names = (body) => (body.tools ?? []).map((tool) => tool.function.name);
  assert.ok(names(upstream[0]).includes(S.LOAD_CONNECTOR_TOOL));
  assert.equal(names(upstream[0]).filter(isThirdParty).length, 0, "the first step carries no connector schema");
  assert.ok(names(upstream[1]).includes("notion_search"), "after loading, Notion's tools are offered");
  for (const name of names(upstream[1])) {
    const conn = TOOL_TO_CONNECTOR_MAP[name];
    assert.ok(!isThirdParty(name) || conn === "notion", `only Notion's connector tools are added (${name})`);
  }
  assert.deepEqual(provider.calls.map((c) => c.toolSlug), ["notion_search"], "one provider call, the search");
});

test("provider-specific names and links survive compaction: Linear identifier, Outlook receivedDateTime and webLink, GitLab path_with_namespace", () => {
  const noise = { internal_blob: "z".repeat(400), access_token: SECRET };
  const linear = T.connectorResultContent({ data: { issues: { nodes: [{ id: "uuid-1", identifier: "ENG-42", title: "Fix login", url: "https://linear.example.test/ENG-42", ...noise }] } } }, "Linear", { toolName: "linear_list_issues" });
  assert.match(linear, /"identifier":"ENG-42"/, "Linear identifier");
  const outlook = T.connectorResultContent({ data: { value: [{ id: "m1", subject: "Hello", receivedDateTime: "2026-11-26T09:00:00Z", webLink: "https://outlook.example.test/m1", ...noise }] } }, "Outlook", { toolName: "outlook_list_messages" });
  assert.match(outlook, /"receivedDateTime":"2026-11-26T09:00:00Z"/, "Outlook receivedDateTime");
  assert.match(outlook, /"webLink":"https:\/\/outlook\.example\.test\/m1"/, "Outlook webLink");
  const gitlab = T.connectorResultContent({ data: [{ id: 7, name: "app", path_with_namespace: "group/app", web_url: "https://gitlab.example.test/group/app", ...noise }] }, "GitLab", { toolName: "gitlab_list_issues" });
  assert.match(gitlab, /"path_with_namespace":"group\/app"/, "GitLab path_with_namespace");
  for (const text of [linear, outlook, gitlab]) {
    assert.doesNotMatch(text, new RegExp(SECRET));
    assert.doesNotMatch(text, /internal_blob/);
  }
});

test("read_email reaches Gmail with the id under the provider's own name, message_id (live check: messageId was dropped, 400)", async () => {
  const userId = await proUser(["gmail"]);
  provider.calls.length = 0;
  provider.respond = async () => ({ data: { messageId: "m-1", subject: "Hello", messageText: "Body" } });
  const read = await router.executeToolCall({ name: "read_email", arguments: { messageId: "m-1" } }, "read that email", { userId });
  assert.equal(read.kind, "gmail");
  assert.equal(provider.calls.length, 1);
  assert.equal(provider.calls[0].toolSlug, "gmail_get_message", "the alias's provider action");
  assert.equal(TOOL_SLUG_MAP.gmail_get_message, "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID");
  assert.deepEqual(pickToolArguments(provider.calls[0].toolSlug, provider.calls[0].parameters), { message_id: "m-1" }, "what the provider receives");
  // The direct tool's own name still works, and wins when both are given; an empty id is not invented into one.
  assert.deepEqual(pickToolArguments("gmail_get_message", { message_id: "m-2" }), { message_id: "m-2" });
  assert.deepEqual(pickToolArguments("gmail_get_message", { message_id: "m-2", messageId: "m-3" }), { message_id: "m-2" });
  assert.deepEqual(pickToolArguments("gmail_get_message", { messageId: "  " }), {});
});

test("YouTube's nested titles survive compaction (live shape: items[].snippet.title, no URL field)", () => {
  const payload = { data: { kind: "youtube#playlistListResponse", etag: "e", pageInfo: { totalResults: 2 }, items: [
    { kind: "youtube#playlist", etag: "e1", id: "PL1", snippet: { title: "Playlist one", description: "d", thumbnails: { default: { url: "https://img.example.test/1" } }, access_token: SECRET } },
    { kind: "youtube#playlist", etag: "e2", id: "PL2", snippet: { title: "Playlist two" } },
  ] } };
  const text = T.connectorResultContent(payload, "YouTube", { toolName: "youtube_list_playlists" });
  assert.match(text, /YouTube returned 2 items; all are shown/);
  assert.match(text, /"id":"PL1","snippet":\{"title":"Playlist one"\}/);
  assert.match(text, /"title":"Playlist two"/);
  assert.doesNotMatch(text, new RegExp(SECRET));
  assert.doesNotMatch(text, /thumbnails|etag/);
});

test("Notion paragraph and OneDrive text upload use only approved content", async () => {
  const { approveAndExecuteAction } = await import("../src/connectors/service.js");
  const userId = await proUser(["notion", "one_drive"]);
  provider.calls.length = 0;
  provider.respond = async () => ({ data: {id:"resource"} });
  const run = (name, args) => router.executeToolCall({ name, arguments: args }, "save", {userId});
  const page = "00000000-1111-4222-8333-444444444444";
  const notion = await run("notion_append_block_children",{parent_block_id:page,content:"Notes",after:"omit"});
  assert.equal((await run("onedrive_upload_file",{fileName:"../bad.txt",content:"no"})).kind,"clarification");
  const drive = await run("onedrive_upload_file",{fileName:"Notes.txt",content:"Notes",source_url:"ignored"});
  assert.deepEqual(provider.calls,[]);
  for (const { pendingAction: a } of [notion,drive]) {
    const done = await approveAndExecuteAction(userId,a.id,a.payloadHash,{confirmDestructive:true});
    assert.equal(done.status,"completed");
  }
  assert.deepEqual(provider.calls[0].parameters,{parent_block_id:page,content_blocks:[{block_property:"paragraph",content:"Notes"}]});
  assert.deepEqual(provider.calls[1],{handoff:"Notes"});
  assert.deepEqual(provider.calls[2].parameters,{file:{name:"Notes.txt",mimetype:"text/plain",s3key:"synthetic"},conflict_behavior:"fail"});
});

test("reopening an approved Outlook card and asking Was it sent uses only the owner conversation record", async t => {
  const { saveUserMessage, saveExchange, loadConversationPage } = await import("../src/chat/repository.js");
  const { approveAndExecuteAction } = await import("../src/connectors/service.js");
  const { default: express } = await import("express");
  const userId = await proUser(["outlook"]);
  const modelKey = "vesper";
  const {conversationId,messageId} = await saveUserMessage({userId,modelKey,content:"email Sam",mode:"chat"});
  const {pendingAction:a} = await router.executeToolCall({name:"outlook_send_mail",arguments:{to_email:"sam@example.org",subject:"Hello",body:"Good morning"}},"send",{userId,conversationId});
  await saveExchange({userId,conversationId,userMessageId:messageId,modelKey,userContent:"email Sam",reply:"Review the message.",mode:"chat",actionId:a.id});
  provider.calls.length = 0;
  provider.respond = async () => ({data:{status:202}});
  await approveAndExecuteAction(userId,a.id,a.payloadHash,{confirmDestructive:true});
  const page = await loadConversationPage(userId,conversationId);
  assert.equal(page.history.at(-1).pendingAction.id,a.id);
  assert.equal(await loadConversationPage(await proUser(),conversationId),null);
  const app = express();
  app.use(express.json());
  app.use((req,_res,next) => { req.authSession={user:{id:userId}}; next(); });
  app.use("/api/chat",router.chatRouter);
  const server = await new Promise(resolve => { const s=app.listen(0,"127.0.0.1",()=>resolve(s)); });
  const original = globalThis.fetch;
  let outbound = 0;
  globalThis.fetch = async () => { outbound++; throw Error("unexpected provider call"); };
  t.after(() => { globalThis.fetch=original; server.close(); });
  const response = await original(`http://127.0.0.1:${server.address().port}/api/chat/stream`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({message:"Was it sent?",model:modelKey,conversationId})});
  const raw = await response.text();
  assert.match(raw,/Outlook accepted the email/);
  assert.doesNotMatch(raw,/waiting for approval|event: error/i);
  assert.equal(outbound,0);
  assert.equal(provider.calls.length,1);
});

test("ordinary turns reject an unoffered read, write and discovery outside manual selection", async t => {
  const userId = await proUser(["notion","slack"]);
  provider.calls.length = 0;
  const realFetch = globalThis.fetch;
  let attempted = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("http://127.0.0.1")) return realFetch(url, init);
    if (!String(url).startsWith(config.providerBaseUrls.paid)) throw new Error("Network disabled");
    if (String(url).includes("/generation")) return new Response("{}", {status:404});
    const tools = JSON.parse(init.body).tools.map(t => t.function.name);
    assert.ok(tools.includes("slack_list_channels"));
    assert.ok(!tools.includes(S.LOAD_CONNECTOR_TOOL) && !tools.includes("notion_search"));
    return [() => toolTurn("notion_search",{query:"private"}), () => toolTurn("notion_create_page",{title:"blocked"}),
      () => toolTurn(S.LOAD_CONNECTOR_TOOL,{connector:"notion"})][attempted++]();
  };
  const { default: express } = await import("express");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.authSession = { user: { id: userId } }; next(); });
  app.use("/api/chat", router.chatRouter);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => { globalThis.fetch = realFetch; return new Promise((resolve) => server.close(resolve)); });
  for (let index=0; index<3; index++) {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/chat/stream", {method:"POST",
      headers:{"Content-Type":"application/json"}, body: JSON.stringify({model:"vesper",message:"List Slack channels",selectedConnectors:["slack"]})});
    const raw = await response.text();
    assert.doesNotMatch(raw,/pending_approval|Read from Notion/);
    assert.equal(attempted,index+1);
    assert.equal(provider.calls.length,0);
  }
});
