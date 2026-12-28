process.env.COMPOSIO_API_KEY = "ck_test_fixture_only";
import { accountReference } from "../src/connectors/account-reference.js";
/**
 * Batch 0 connector tools (2026-11-29): Shortcut, Toggl Track, Clockify, Coda and Raindrop.io. 69 tools: 41 read, 16 write, 12 destructive.
 *
 * The agreed tool table, each tool's risk level as an explicit decision in the registry, strict schemas, the arguments that reach the
 * provider, the approval card's content and hash, Clockify's own-user rule, and the chat flow: a read runs at once for the person's own
 * account; a write or destructive tool only prepares a card, and runs exactly that card's payload once it is approved (a destructive one only
 * with its own confirmation). Doubles only: an in-memory database and a provider double. No network, no real account.
 */
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

// Synthetic mappings exercise dormant payload handling only. Real restrictions
// are tested independently for every schema in connector-restricted-writes.
const policyUrl = new URL("../src/connectors/write-policy.js", import.meta.url).href;
const realPolicy = await import(policyUrl);
mock.module(policyUrl, { namedExports: {
  mappedWrite: (id, name) => realPolicy.mappedWrite(id, name) || ["shortcut", "toggl_track", "clockify", "coda", "raindrop"].includes(id),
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
const provider = { respond: async () => ({ data: { ok: true } }), calls: [] };
mock.module(adapterHref, {
  namedExports: {
    ...Object.fromEntries(Object.entries(adapter).filter(([name]) => name !== "executeComposioTool")),
    executeComposioTool: async (args) => {
      provider.calls.push({ toolSlug: args.toolSlug, userId: args.userId, parameters: args.parameters, account: args.connectedAccountId });
      return provider.respond(args);
    },
  },
});

const B = await import("../src/connectors/batch-0-tools.js");
const risk = await import("../src/connectors/tool-risk.js");
const service = await import("../src/connectors/service.js");
const router = await import("../src/chat/router.js");
const { CHAT_TOOLS } = await import("../src/chat/tool-calls.js");
const S = await import("../src/chat/connector-selection.js");
const { computePayloadHash } = await import("../src/connectors/payload-hash.js");
const { withClockifySelf, ClockifySelfError, CLOCKIFY_WHO_AM_I } = await import("../src/connectors/clockify-self.js");
const preview = await import("../frontend/src/components/action-preview.js");
const { TOOLKIT_METADATA, TOOL_SLUG_MAP, TOOL_ARGUMENT_ALLOWLIST, pickToolArguments, connectorForTool } = adapter;
test.after(() => client.close());

// ---- The agreed table (scratchpad batch-0-final.md, decided 2026-11-28) -----------------------------------------------------------------

const TABLE = {
  shortcut: {
    read: ["SHORTCUT_LIST_PROJECTS", "SHORTCUT_LIST_WORKFLOWS", "SHORTCUT_LIST_STORIES", "SHORTCUT_SEARCH_STORIES", "SHORTCUT_SEARCH", "SHORTCUT_GET_STORY",
      "SHORTCUT_LIST_STORY_COMMENT", "SHORTCUT_LIST_EPICS", "SHORTCUT_LIST_EPICS_PAGINATED", "SHORTCUT_LIST_MEMBERS", "SHORTCUT_LIST_MEMBERS_SLIM", "SHORTCUT_GET_MEMBER"],
    write: ["SHORTCUT_CREATE_STORY", "SHORTCUT_UPDATE_STORY", "SHORTCUT_CREATE_STORY_COMMENT", "SHORTCUT_UPDATE_STORY_COMMENT"],
    destructive: ["SHORTCUT_DELETE_STORY", "SHORTCUT_DELETE_MULTIPLE_STORIES", "SHORTCUT_UPDATE_MULTIPLE_STORIES"],
  },
  toggl_track: {
    read: ["TOGGL_TRACK_LIST_WORKSPACES", "TOGGL_TRACK_LIST_WORKSPACE_RESOURCES", "TOGGL_TRACK_LIST_TIME_ENTRIES", "TOGGL_TRACK_GET_TIME_ENTRY", "TOGGL_TRACK_GET_CURRENT_TIME_ENTRY"],
    write: ["TOGGL_TRACK_CREATE_TIME_ENTRY", "TOGGL_TRACK_STOP_TIME_ENTRY", "TOGGL_TRACK_UPDATE_TIME_ENTRY", "TOGGL_TRACK_CREATE_PROJECT"],
    destructive: ["TOGGL_TRACK_DELETE_TIME_ENTRY"],
  },
  clockify: {
    read: ["CLOCKIFY_GET_CURRENTLY_LOGGED_IN_USER_INFO", "CLOCKIFY_GET_ALL_MY_WORKSPACES", "CLOCKIFY_GET_WORKSPACE_INFO", "CLOCKIFY_GET_TIME_ENTRIES", "CLOCKIFY_GET_TIME_ENTRY",
      "CLOCKIFY_GET_PROJECTS", "CLOCKIFY_GET_PROJECT", "CLOCKIFY_GET_TASKS", "CLOCKIFY_GET_TAGS", "CLOCKIFY_GET_CLIENTS", "CLOCKIFY_FILTER_WORKSPACE_USERS"],
    write: ["CLOCKIFY_CREATE_TIME_ENTRY", "CLOCKIFY_UPDATE_TIME_ENTRY", "CLOCKIFY_CREATE_NEW_PROJECT", "CLOCKIFY_CREATE_TASK"],
    destructive: ["CLOCKIFY_DELETE_TIME_ENTRY", "CLOCKIFY_DELETE_USER_TIME_ENTRIES", "CLOCKIFY_UPDATE_TIME_ENTRIES"],
  },
  coda: {
    read: ["CODA_LIST_AVAILABLE_DOCS", "CODA_GET_INFO_ABOUT_A_DOC", "CODA_LIST_TABLES", "CODA_GET_A_TABLE", "CODA_LIST_COLUMNS", "CODA_LIST_TABLE_ROWS", "CODA_GET_A_ROW", "CODA_GET_MUTATION_STATUS"],
    write: ["CODA_UPSERT_ROWS"],
    destructive: ["CODA_DELETE_ROW", "CODA_DELETE_MULTIPLE_ROWS"],
  },
  raindrop: {
    read: ["RAINDROP_LIST_COLLECTIONS", "RAINDROP_GET_COLLECTION", "RAINDROP_LIST_BOOKMARKS", "RAINDROP_GET_BOOKMARK", "RAINDROP_PARSE_URL_METADATA"],
    write: ["RAINDROP_CREATE_BOOKMARK", "RAINDROP_UPDATE_BOOKMARK", "RAINDROP_UPDATE_COLLECTION"],
    destructive: ["RAINDROP_DELETE_BOOKMARK", "RAINDROP_CREATE_BOOKMARKS", "RAINDROP_UPDATE_BOOKMARKS"],
  },
};
const lower = (slugs) => slugs.map((slug) => slug.toLowerCase());
const BULK = ["shortcut_delete_multiple_stories", "shortcut_update_multiple_stories", "clockify_delete_user_time_entries", "clockify_update_time_entries",
  "coda_delete_multiple_rows", "raindrop_create_bookmarks", "raindrop_update_bookmarks"];

test("exactly the agreed table ships: 69 tools, 41 read, 16 write, 12 destructive, per connector as agreed, and nothing else", () => {
  assert.equal(B.BATCH0_TOOLS.length, 69);
  const levels = { read: 0, write: 0, destructive: 0 };
  for (const entry of B.BATCH0_TOOLS) levels[entry.risk] += 1;
  assert.deepEqual(levels, { read: 41, write: 16, destructive: 12 });
  for (const [connector, rows] of Object.entries(TABLE)) {
    for (const level of ["read", "write", "destructive"]) {
      const shipped = B.BATCH0_TOOLS.filter((entry) => entry.connector === connector && entry.risk === level).map((entry) => entry.slug);
      assert.deepEqual(shipped.sort(), [...rows[level]].sort(), `${connector} ${level}`);
    }
  }
  assert.deepEqual(Object.keys(B.BATCH0_TOOLKITS).sort(), ["clockify", "coda", "raindrop", "shortcut", "toggl_track"]);
  assert.equal(TOOLKIT_METADATA.toggl, undefined, "Toggl ships as toggl_track only; the toggl toolkit is not used");
  assert.ok(!B.BATCH0_TOOLS.some((entry) => entry.slug.startsWith("TOGGL_") && !entry.slug.startsWith("TOGGL_TRACK_")));
});

test("every tool's level is an explicit decision in the registry: read, write and destructive are each listed by name, and they agree", () => {
  for (const [connector, rows] of Object.entries(TABLE)) {
    for (const name of lower(rows.read)) assert.ok(risk.READ_TOOLS.has(name), `${connector}: ${name} is listed as read`);
    for (const name of lower(rows.write)) assert.ok(risk.WRITE_TOOLS.has(name), `${connector}: ${name} is listed as write`);
    for (const name of lower(rows.destructive)) assert.ok(risk.DESTRUCTIVE_TOOLS.has(name), `${connector}: ${name} is listed as destructive`);
  }
  for (const entry of B.BATCH0_TOOLS) {
    assert.equal(risk.toolRisk(entry.name), entry.risk, `${entry.name}: the tool and the registry agree`);
    const lists = [risk.READ_TOOLS.has(entry.name), risk.WRITE_TOOLS.has(entry.name), risk.DESTRUCTIVE_TOOLS.has(entry.name)].filter(Boolean).length;
    assert.equal(lists, 1, `${entry.name} is in exactly one list`);
  }
  for (const name of BULK) assert.equal(risk.toolRisk(name), "destructive", `${name}: a bulk operation is destructive`);
  // Fails closed: a provider action of these toolkits that is not in the table needs approval, whatever its name says.
  for (const unlisted of ["shortcut_list_iterations", "clockify_get_user_groups", "coda_list_pages", "raindrop_get_tags", "toggl_track_list_clients"]) {
    assert.equal(risk.toolRisk(unlisted), "write", `${unlisted}: not listed, so not a read`);
    assert.equal(risk.requiresApproval(unlisted), true);
  }
});

test("each destructive tool says what it does, and Shortcut comments say the story's followers are notified", () => {
  for (const entry of B.BATCH0_TOOLS.filter((item) => item.risk === "destructive")) {
    const reason = risk.destructiveReason(entry.name);
    assert.ok(reason && reason.length > 30, `${entry.name}: ${reason}`);
    assert.equal(entry.reason, reason);
  }
  for (const name of ["shortcut_create_story_comment", "shortcut_update_story_comment"]) {
    assert.equal(risk.toolRisk(name), "write");
    assert.match(risk.previewNote(name), /notifies everyone following this story/);
    assert.deepEqual(service.actionRisk(name), { risk: "write", previewNote: risk.previewNote(name) });
  }
  assert.match(risk.previewNote("toggl_track_create_time_entry"), /starts a running timer/);
  assert.match(risk.destructiveReason("raindrop_delete_bookmark"), /Trash/);
  assert.equal(risk.previewNote("shortcut_get_story"), null, "a read has no card, so no note");
});

test("every tool is wired: a provider action, its own connector, offered to chat, approval-gated unless read, with a strict schema", () => {
  const offered = new Map(CHAT_TOOLS.map((tool) => [tool.function.name, tool]));
  for (const entry of B.BATCH0_TOOLS) {
    assert.equal(TOOL_SLUG_MAP[entry.name], entry.slug, `${entry.name}: provider action`);
    assert.equal(service.TOOL_TO_CONNECTOR_MAP[entry.name], entry.connector, `${entry.name}: routed to ${entry.connector}`);
    assert.equal(connectorForTool(entry.name), entry.connector);
    assert.equal(connectorForTool(entry.slug), entry.connector, `${entry.slug}: the provider slug maps back to its connector`);
    const tool = offered.get(entry.name);
    assert.ok(tool, `${entry.name}: offered to chat`);
    assert.equal(tool.function.parameters.additionalProperties, false);
    for (const key of entry.required) assert.ok(key in entry.properties, `${entry.name}: required ${key} is in the schema`);
    assert.equal(service.isApprovalGatedTool(entry.name), entry.risk !== "read", `${entry.name}: gated iff not read`);
    if (entry.risk === "read") assert.doesNotMatch(entry.name, /create|post|send|insert|upload|delete|update|commit|append|draft/);
    else assert.match(entry.description, /Asks the user (?:to confirm )?first\.$/);
    const toolkit = TOOLKIT_METADATA[entry.connector];
    assert.ok((entry.risk === "read" ? toolkit.readActions : toolkit.writeActions).includes(entry.name), `${entry.name}: published by its toolkit`);
  }
});

test("fields that would share, impersonate or add other people are not offered", () => {
  const schema = (name) => B.batch0Tool(name).properties;
  assert.ok(!("public" in schema("raindrop_update_collection")), "Raindrop: making a collection public is a permission change");
  assert.ok(!("public" in schema("clockify_create_new_project")), "Clockify: a public project is a permission change");
  assert.ok(!("author_id" in schema("shortcut_create_story_comment")), "Shortcut: a comment is never written as someone else");
  assert.ok(!("follower_ids" in schema("shortcut_create_story")), "Shortcut: followers are not added from chat");
  assert.ok(!("assigneeIds" in schema("clockify_create_task")), "Clockify: tasks are not assigned to others from chat");
  for (const name of B.CLOCKIFY_SELF_TOOLS) assert.ok(!("userId" in schema(name)), `${name}: the model is never given a user id field`);
});

// ---- Arguments: what reaches the provider is exactly what the card shows ------------------------------------------------------------------

test("only the schema's keys reach the provider, in the provider's spelling, with page sizes capped; injected keys are dropped", () => {
  const SECRET = "tok_FIXTURE_SECRET_0123456789";
  for (const entry of B.BATCH0_TOOLS) {
    const args = Object.fromEntries(Object.keys(entry.properties).map((key) => [key, entry.properties[key].type === "integer" ? 7 : "v"]));
    const sent = B.batch0Arguments(entry.name, { ...args, access_token: SECRET, injected: "x", userId: "someone-else" });
    const expected = Object.keys(entry.properties).map((key) => entry.rename[key] ?? key).sort();
    assert.deepEqual(Object.keys(sent).sort(), expected, `${entry.name}: schema keys only`);
    assert.ok(!JSON.stringify(sent).includes(SECRET));
    // The adapter's own filter agrees: the batch's spelling passes, nothing else does.
    const picked = pickToolArguments(entry.name, { ...sent, access_token: SECRET });
    assert.deepEqual(Object.keys(picked).sort(), expected, `${entry.name}: the adapter allowlist matches`);
    assert.deepEqual(TOOL_ARGUMENT_ALLOWLIST[entry.name].filter((key) => key !== "userId").sort(), expected);
  }
  assert.deepEqual(B.batch0Arguments("clockify_get_projects", { workspaceId: "w1", page_size: 9000, archived: false }), { workspaceId: "w1", "page-size": 50, archived: false });
  assert.deepEqual(B.batch0Arguments("clockify_get_time_entries", { workspaceId: "w1", in_progress: true }), { workspaceId: "w1", "in-progress": true });
  assert.deepEqual(B.batch0Arguments("clockify_delete_user_time_entries", { workspaceId: "w1", time_entry_ids: ["a", "b"] }), { workspaceId: "w1", "time-entry-ids": ["a", "b"] });
  assert.deepEqual(B.batch0Arguments("shortcut_search_stories", { query: "bug", page_size: 400 }), { query: "bug", page_size: 25 }, "Shortcut search allows 25 at most");
  assert.deepEqual(B.batch0Arguments("raindrop_list_bookmarks", { per_page: "0" }), { per_page: 50 });
  assert.deepEqual(B.batch0Arguments("coda_list_tables", { docId: "d1", limit: 3, pageToken: "" }), { docId: "d1", limit: 3 }, "empty values are dropped");
});

test("the approval hash covers nested content: one changed Coda cell or bulk entry changes it, key order does not", () => {
  const rows = (value) => B.batch0Arguments("coda_upsert_rows", { doc_id: "d1", table_id_or_name: "grid-1", rows: [{ cells: [{ column: "Name", value: "Ada" }, { column: "Score", value: value }] }] });
  assert.notEqual(computePayloadHash(rows("10")), computePayloadHash(rows("11")), "a nested cell is hashed");
  const entries = (start) => ({ workspaceId: "w1", userId: "u1", time_entries: [{ id: "e1", start }, { id: "e2", start: "2026-11-02T09:00:00Z" }] });
  assert.notEqual(computePayloadHash(entries("2026-11-01T09:00:00Z")), computePayloadHash(entries("2026-11-01T10:00:00Z")));
  assert.equal(computePayloadHash({ a: 1, b: { c: [1, { d: 2, e: 3 }] } }), computePayloadHash({ b: { c: [1, { e: 3, d: 2 }] }, a: 1 }));
});

test("cards show the full target and content, with a plain title and a button that says what it does", () => {
  const upsert = { toolName: "coda_upsert_rows", risk: "write", payload: rowsPayload() };
  const shown = preview.actionPreviewRows(upsert);
  const rowsField = shown.find((row) => row.label === "Rows");
  assert.equal(rowsField.kind, "code");
  assert.match(rowsField.value, /"Ada"/);
  assert.match(rowsField.value, /"Grace"/, "every row is shown, not the first one only");
  assert.ok(shown.some((row) => row.label === "Doc id" && row.value === "d1"));
  assert.ok(shown.some((row) => row.label === "Table id or name" && row.value === "grid-1"));
  assert.equal(B.batch0ActionDescription("coda_upsert_rows", upsert.payload), "Add or update 2 rows in Coda table grid-1");

  const bulk = { toolName: "shortcut_delete_multiple_stories", risk: "destructive", payload: { story_ids: [11, 12, 13, 14, 15, 16, 17, 18] } };
  assert.equal(B.batch0ActionDescription(bulk.toolName, bulk.payload), "Delete 8 Shortcut stories: 11, 12, 13, 14, 15, 16 and 2 more");
  assert.match(preview.actionPreviewRows(bulk)[0].value, /18/, "the card itself lists every id");
  assert.equal(preview.approveLabel(bulk), "Approve & Delete");
  assert.equal(preview.approveLabel({ toolName: "raindrop_update_bookmarks", risk: "destructive" }), "Approve all changes");
  assert.equal(preview.approveLabel({ toolName: "raindrop_create_bookmark", risk: "write" }), "Approve & Execute");
  assert.deepEqual(JSON.parse(preview.approvalRequestBody({ ...bulk, payloadHash: "h1" })), { payloadHash: "h1", confirmDestructive: true });
  assert.equal(B.batch0ActionDescription("raindrop_update_bookmarks", { all_bookmarks: true, collection_id: 42 }), "Change every Raindrop.io bookmark in collection 42");
  assert.equal(B.batch0ActionDescription("raindrop_delete_bookmark", { raindrop_id: 5, permanent: true }), "Permanently erase Raindrop.io bookmark 5");
  assert.equal(B.batch0ActionDescription("raindrop_delete_bookmark", { raindrop_id: 5, permanent: false }), "Move to Trash Raindrop.io bookmark 5");
});

function rowsPayload() {
  return B.batch0Arguments("coda_upsert_rows", {
    doc_id: "d1", table_id_or_name: "grid-1", key_columns: ["Name"],
    rows: [{ cells: [{ column: "Name", value: "Ada" }] }, { cells: [{ column: "Name", value: "Grace" }] }],
  });
}

// ---- Clockify: the connected user's own id, read first --------------------------------------------------------------------------------

test("Clockify: the user id is read from the connected account first, and any id the model sent is replaced", async () => {
  const calls = [];
  const execute = async (name, params) => {
    calls.push([name, params]);
    return { data: { id: "64aUSER0001", email: "fixture@example.test", activeWorkspace: "64aWORK0001", defaultWorkspace: "64aWORK0002" } };
  };
  assert.deepEqual(await withClockifySelf(execute, { workspaceId: "w9", userId: "someone-else" }), { workspaceId: "w9", userId: "64aUSER0001" });
  assert.deepEqual(await withClockifySelf(execute, {}), { workspaceId: "64aWORK0001", userId: "64aUSER0001" }, "the active workspace when none is named");
  assert.deepEqual(calls.map(([name]) => name), [CLOCKIFY_WHO_AM_I, CLOCKIFY_WHO_AM_I]);
  // Envelopes the gateway may use: a JSON string, nested data.
  assert.equal((await withClockifySelf(async () => ({ data: JSON.stringify({ id: "u2", name: "N" }) }), { workspaceId: "w" })).userId, "u2");
  assert.equal((await withClockifySelf(async () => ({ data: { response_data: { id: "u3", name: "N" } } }), { workspaceId: "w" })).userId, "u3");
  for (const bad of [{ data: {} }, { data: { id: "../x", name: "N" } }, null, { data: "not json" }]) {
    await assert.rejects(withClockifySelf(async () => bad, { workspaceId: "w" }), ClockifySelfError);
  }
});

// ---- Through executeToolCall and the approval ------------------------------------------------------------------------------------------

let n = 0;
async function proUser(connectors = []) {
  const userId = `batch0-user-${++n}`;
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled) VALUES ($1, false) ON CONFLICT DO NOTHING", [userId]);
  await client.query("INSERT INTO subscriptions (user_id, tier, status) VALUES ($1, 'pro', 'active') ON CONFLICT DO NOTHING", [userId]);
  for (const id of connectors) await service.connectUserConnector(userId, id, { accessToken: `tok_${id}_test`, scopes: [], metadata: { accountId: `acct_${id}_${userId}` } });
  return userId;
}

test("a read runs at once for the person's own account, with exactly the allowed, capped arguments", async () => {
  const userId = await proUser(["shortcut", "coda", "raindrop", "toggl_track"]);
  provider.calls.length = 0;
  provider.respond = async () => ({ data: { stories: [{ id: 1, name: "Fix login" }] } });
  const result = await router.executeToolCall({ name: "shortcut_search_stories", arguments: { query: "login", page_size: 999, token: "x", detail: "full" } }, "find login stories", { userId });
  assert.equal(result.kind, "shortcut");
  assert.deepEqual(provider.calls.map((call) => [call.toolSlug, call.parameters, call.userId, call.account]), [
    ["shortcut_search_stories", { query: "login", page_size: 25 }, userId, `acct_shortcut_${userId}`],
  ]);
  for (const name of ["coda_list_available_docs", "raindrop_list_collections", "toggl_track_list_workspaces"]) {
    provider.calls.length = 0;
    const read = await router.executeToolCall({ name, arguments: {} }, "list", { userId });
    assert.equal(read.kind, B.BATCH0_CONNECTOR_IDS[name], name);
    assert.equal(provider.calls.length, 1, `${name}: one call, no card`);
  }
});

test("Clockify time entries: the account's own user id is read first, then the list runs for that user only", async () => {
  const userId = await proUser(["clockify"]);
  provider.calls.length = 0;
  provider.respond = async (args) => args.toolSlug === CLOCKIFY_WHO_AM_I
    ? { data: { id: "64aUSERself", name: "Fixture", activeWorkspace: "64aWS" } }
    : { data: [{ id: "e1", description: "Writing" }] };
  const result = await router.executeToolCall({ name: "clockify_get_time_entries", arguments: { workspaceId: "64aWS", userId: "64aSOMEONEELSE", page_size: 500 } }, "my time", { userId });
  assert.equal(result.kind, "clockify");
  assert.deepEqual(provider.calls.map((call) => [call.toolSlug, call.parameters]), [
    [CLOCKIFY_WHO_AM_I, {}],
    ["clockify_get_time_entries", { workspaceId: "64aWS", "page-size": 50, userId: "64aUSERself" }],
  ]);
  provider.calls.length = 0;
  provider.respond = async () => ({ data: {} });
  const unknown = await router.executeToolCall({ name: "clockify_get_time_entries", arguments: { workspaceId: "64aWS" } }, "my time", { userId });
  assert.equal(unknown.kind, "connector_notice");
  assert.match(unknown.content, /didn't say which account is connected, so nothing was run/);
  assert.deepEqual(provider.calls.map((call) => call.toolSlug), [CLOCKIFY_WHO_AM_I], "the list itself never ran");
});

test("a write prepares a card holding exactly what will be sent, runs nothing, and on approval sends that payload once", async () => {
  const userId = await proUser(["shortcut"]);
  provider.calls.length = 0;
  provider.respond = async () => ({ data: { id: 991, text: "Looks good" } });
  const pending = await router.executeToolCall({ name: "shortcut_create_story_comment", arguments: { story__public__id: 42, text: "Looks good", author_id: "someone-else" } }, "comment", { userId });
  assert.equal(pending.kind, "pending_approval");
  assert.deepEqual(provider.calls, [], "nothing is sent before approval");
  const card = pending.pendingAction;
  assert.deepEqual(card.payload, { accountRef: accountReference(`acct_shortcut_${userId}`), story__public__id: 42, text: "Looks good" }, "the author field the model invented is not on the card");
  assert.equal(card.actionDescription, "Comment on Shortcut story 42");
  assert.equal(card.risk, "write");
  assert.match(card.previewNote, /notifies everyone following this story/);
  await assert.rejects(service.approveAndExecuteAction(userId, card.id, null), (error) => error.code === "payload_hash_required");
  assert.deepEqual(provider.calls, []);
  await service.approveAndExecuteAction(userId, card.id, card.payloadHash);
  assert.deepEqual(provider.calls.map((call) => [call.toolSlug, call.parameters, call.account]), [["shortcut_create_story_comment", { story__public__id: 42, text: "Looks good" }, `acct_shortcut_${userId}`]]);
  provider.calls.length = 0;
  await service.approveAndExecuteAction(userId, card.id, card.payloadHash);
  assert.deepEqual(provider.calls, [], "approving the same card again sends nothing more");
});

test("a destructive tool runs only on its own card's explicit confirmation", async () => {
  const userId = await proUser(["coda"]);
  provider.calls.length = 0;
  provider.respond = async () => ({ data: { requestId: "mut-1", rowIds: ["i-1", "i-2"] } });
  const pending = await router.executeToolCall({ name: "coda_delete_multiple_rows", arguments: { docId: "d1", tableIdOrName: "grid-1", rowIds: ["i-1", "i-2"] } }, "delete rows", { userId });
  const card = pending.pendingAction;
  assert.equal(card.risk, "destructive");
  assert.match(card.riskReason, /deletes every row listed here/);
  assert.equal(card.actionDescription, "Delete 2 rows from Coda table grid-1: i-1, i-2");
  await assert.rejects(service.approveAndExecuteAction(userId, card.id, card.payloadHash), (error) => error.code === "destructive_confirmation_required");
  assert.deepEqual(provider.calls, [], "an approval without confirmation runs nothing");
  await service.approveAndExecuteAction(userId, card.id, card.payloadHash, { confirmDestructive: true });
  assert.deepEqual(provider.calls.map((call) => call.parameters), [{ docId: "d1", tableIdOrName: "grid-1", rowIds: ["i-1", "i-2"] }]);
});

test("Clockify bulk tools: the card names the connected user's own id, read before the card is made", async () => {
  const userId = await proUser(["clockify"]);
  provider.calls.length = 0;
  provider.respond = async (args) => args.toolSlug === CLOCKIFY_WHO_AM_I ? { data: { id: "64aSELF", name: "Fixture" } } : { data: { ok: true } };
  const pending = await router.executeToolCall({ name: "clockify_delete_user_time_entries", arguments: { workspaceId: "w1", time_entry_ids: ["e1", "e2"], userId: "64aOTHER" } }, "delete", { userId });
  assert.equal(pending.kind, "pending_approval");
  assert.deepEqual(pending.pendingAction.payload, { accountRef: accountReference(`acct_clockify_${userId}`), workspaceId: "w1", "time-entry-ids": ["e1", "e2"], userId: "64aSELF" });
  assert.equal(pending.pendingAction.actionDescription, "Delete 2 Clockify time entries: e1, e2");
  assert.deepEqual(provider.calls.map((call) => call.toolSlug), [CLOCKIFY_WHO_AM_I], "only the who-am-I read ran; nothing was deleted");
});

test("a connector the person hasn't connected runs nothing, and its card is never made", async () => {
  const userId = await proUser([]);
  provider.calls.length = 0;
  const read = await router.executeToolCall({ name: "raindrop_list_bookmarks", arguments: {} }, "my bookmarks", { userId });
  assert.notEqual(read.kind, "raindrop");
  const write = await router.executeToolCall({ name: "raindrop_create_bookmark", arguments: { link: "https://example.test" } }, "save", { userId });
  assert.equal(write.kind, "connector_disabled");
  assert.deepEqual(provider.calls, []);
});

// ---- Which turns carry these tools ----------------------------------------------------------------------------------------------------

test("a turn names a Batch 0 connector only when it means the service: a keyboard shortcut is not Shortcut", () => {
  const all = ["shortcut", "toggl_track", "clockify", "coda", "raindrop"];
  const named = (message) => S.connectorsNamedIn(message, all);
  assert.deepEqual(named("what's the keyboard shortcut to copy?"), []);
  assert.deepEqual(named("is there a shortcut for this in Excel"), []);
  assert.deepEqual(named("the coda of the song is great"), []);
  assert.deepEqual(named("a raindrop hit the window"), []);
  assert.deepEqual(named("list my Shortcut stories for the login epic"), ["shortcut"]);
  assert.deepEqual(named("add this to Shortcut"), ["shortcut"]);
  assert.deepEqual(named("how long did I track in Toggl this week"), ["toggl_track"]);
  assert.deepEqual(named("start a Clockify timer"), ["clockify"]);
  assert.deepEqual(named("update the rows in my Coda doc"), ["coda"]);
  assert.deepEqual(named("save this to Raindrop.io"), ["raindrop"]);
  const tools = router.filterToolsForEnabledConnectors(CHAT_TOOLS, { connectorEnabled: Object.fromEntries(all.map((id) => [id, true])), memoryEnabled: true, loadedConnectors: ["coda"] });
  const names = tools.map((tool) => tool.function.name);
  assert.ok(names.includes("coda_list_tables"));
  assert.ok(!names.some((name) => /^(shortcut|toggl_track|clockify|raindrop)_/.test(name)), "only the loaded connector's tools are sent");
});
