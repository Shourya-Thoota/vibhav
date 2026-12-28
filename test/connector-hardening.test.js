// Connector hardening (2026-11-28): the approval hash covers the whole payload; which tools need approval comes from a registry that fails
// closed; destructive actions need their own confirmation; connector errors are logged without their text; the REST fallback times out and
// words its own failures; per-person rate limits and operator kill switches hold at the one place every provider call passes. Synthetic users,
// a stand-in gateway, an in-memory database: nothing real is called or sent.
import assert from "node:assert/strict";
import http from "node:http";
import test, { mock } from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real-at-least-32-chars";

const gateway = { calls: [], tool: () => ({ successful: true, data: { results: [{ response: { successful: true, data: { id: "ok_1" } } }] } }) };
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    const tool = rpc.params?.arguments?.tools?.[0];
    gateway.calls.push({ name: rpc.params?.name, slug: tool?.tool_slug, account: tool?.account });
    const envelope = rpc.params?.name === "COMPOSIO_MULTI_EXECUTE_TOOL" ? gateway.tool(tool) : { successful: true, data: { results: {} } };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: JSON.stringify(envelope) }] } }));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
process.env.COMPOSIO_MCP_URL = `http://127.0.0.1:${server.address().port}/mcp`;
process.env.COMPOSIO_API_KEY = "ck_test_gateway_key_not_a_real_key";
process.env.COMPOSIO_CONSUMER_ACCOUNT_GRANTS = JSON.stringify({ "hard-user": ["acct_hard"], "rate-user": ["acct_rate"], "kill-user": ["acct_kill"] });

const client = new PGlite();
await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
const db = drizzle(client);
mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db, pool: { query: (text, params) => client.query(text, params) } } });
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: { requireSession: (_req, _res, next) => next(), loadOptionalSession: (_req, _res, next) => next() },
});

const { computePayloadHash, stableStringify } = await import("../src/connectors/payload-hash.js");
const risk = await import("../src/connectors/tool-risk.js");
const service = await import("../src/connectors/service.js");
const adapter = await import("../src/connectors/composio-adapter.js");
const { mapConnectorError } = await import("../src/connectors/error-mapper.js");
const { classifyToolFailure, toolFailureContent } = await import("../src/connectors/tool-failure.js");
const rate = await import("../src/connectors/rate-limit.js");
const kill = await import("../src/connectors/kill-switch.js");
const { CONNECTOR_CATALOG } = await import("../src/connectors/connector-catalog.js");
const preview = await import("../frontend/src/components/action-preview.js");
const { sanitizeActionForUser } = await import("../src/connectors/router.js");
test.after(async () => { server.closeAllConnections?.(); server.close(); await client.close(); });

const executed = () => gateway.calls.filter((call) => call.name === "COMPOSIO_MULTI_EXECUTE_TOOL");
const reset = () => { gateway.calls.length = 0; rate.resetConnectorRateLimitsForTest(); kill.clearKillSwitchCacheForTest(); };

/** Captures console.warn and console.info lines while fn runs. */
async function captureLogs(fn) {
  const lines = [];
  const warn = mock.method(console, "warn", (line) => { lines.push(String(line)); });
  const info = mock.method(console, "info", (line) => { lines.push(String(line)); });
  try { await fn(); } finally { warn.mock.restore(); info.mock.restore(); }
  return lines;
}

// --- 1. The approval hash covers the whole payload --------------------------------------------------------------------------------------------

test("the approval hash changes when any nested field changes, and not when only key order does", () => {
  const event = { summary: "Sync", attendees: [{ email: "a@example.org" }], start: { dateTime: "2026-12-01T10:00:00Z" } };
  assert.notEqual(computePayloadHash(event), computePayloadHash({ ...event, attendees: [{ email: "evil@example.org" }] }), "a nested attendee");
  assert.notEqual(computePayloadHash({ rows: [{ cells: [{ column: "A", value: 1 }] }] }), computePayloadHash({ rows: [{ cells: [{ column: "A", value: 2 }] }] }), "a nested cell");
  assert.notEqual(computePayloadHash({ properties: { Status: "Done" } }), computePayloadHash({ properties: { Status: "Deleted" } }), "a nested property");
  assert.notEqual(computePayloadHash({ list: [1, 2] }), computePayloadHash({ list: [2, 1] }), "array order matters");
  assert.equal(computePayloadHash({ b: 1, a: { d: 2, c: [3] } }), computePayloadHash({ a: { c: [3], d: 2 }, b: 1 }), "key order at any depth does not");
  assert.equal(stableStringify({ b: 1, a: { d: undefined, c: 2 } }), '{"a":{"c":2},"b":1}');
  assert.equal(service.computePayloadHash(event), computePayloadHash(event), "the service uses the same hash");
  assert.equal(adapter.computePayloadHash(event), computePayloadHash(event), "and so does the adapter");
});

test("a stored payload changed in a nested field no longer matches its card, so nothing runs", async () => {
  reset();
  const pending = await service.createPendingAction({ userId: "hard-user", toolName: "google_docs_create_document", actionDescription: "Create a page", payload: { parent_id: "p1", title: "T", properties: { Status: "Draft" } } });
  await client.query(`UPDATE pending_tool_actions SET payload = jsonb_set(payload, '{properties,Status}', '"Deleted"') WHERE id = $1`, [pending.id]);
  await assert.rejects(service.approveAndExecuteAction("hard-user", pending.id, pending.payloadHash), /mismatch|tampered/i);
  assert.equal(executed().length, 0);
});

test("an approval that does not name its card's hash is refused, and nothing runs", async () => {
  reset();
  const pending = await service.createPendingAction({ userId: "hard-user", toolName: "google_docs_create_document", actionDescription: "Open an issue", payload: { owner: "o", repo: "r", title: "Bug" } });
  for (const missing of [undefined, null, ""]) {
    await assert.rejects(service.approveAndExecuteAction("hard-user", pending.id, missing), (error) => error.code === "payload_hash_required");
  }
  assert.equal(executed().length, 0);
  const still = await service.getActionForUser("hard-user", pending.id);
  assert.equal(still.status, "pending", "the card is unchanged and can still be approved properly");
  const mapped = mapConnectorError(Object.assign(new Error("x"), { code: "payload_hash_required" }));
  assert.equal(mapped.code, "payload_hash_required");
});

// --- 2. The registry fails closed -------------------------------------------------------------------------------------------------------------

test("every known connector tool has a risk level, and a tool nobody classified needs approval", () => {
  for (const name of service.CONNECTOR_TOOL_NAMES) assert.ok(risk.RISK_LEVELS.includes(risk.toolRisk(name)), name);
  assert.equal(risk.toolRisk("brand_new_unlisted_tool"), "write", "unknown: approval required");
  assert.equal(risk.requiresApproval("brand_new_unlisted_tool"), true);
  for (const name of risk.READ_TOOLS) assert.doesNotMatch(name, /create|post|send|insert|upload|delete|update|commit|append|draft/, `${name}: a read's name does not suggest a change`);
  for (const toolkit of Object.values(adapter.TOOLKIT_METADATA)) {
    for (const name of toolkit.writeActions ?? []) assert.notEqual(risk.toolRisk(name), "read", `${toolkit.id}: ${name} is published as a write`);
  }
  for (const entry of CONNECTOR_CATALOG) assert.equal(risk.toolRisk(entry.name) === "read", entry.access === "read", `${entry.name}: the catalog and the registry agree`);
});

test("the gated set is derived from the registry: exactly today's writes, and any newly routed tool is gated", () => {
  assert.deepEqual([...service.WRITE_MUTATION_TOOLS].sort(), [
    "append_to_google_doc", "create_calendar_event", "draft_email", "github_commit_files", "github_create_issue", "github_create_pull_request",
    "gmail_send_email", "google_calendar_create_event", "google_docs_create_document", "google_drive_upload_file", "googleslides_create_presentation",
    "googletasks_insert_task", "notion_append_block_children", "notion_create_page", "onedrive_upload_file", "outlook_send_mail", "slack_post_message",
    "slack_send_dm", "stage_commit_edit", "todoist_create_task",
    // Batch 0 (2026-11-29): its 16 writes and 12 destructive tools, each listed by name in tool-risk.js.
    ...risk.WRITE_TOOLS,
    "shortcut_delete_story", "shortcut_delete_multiple_stories", "shortcut_update_multiple_stories", "toggl_track_delete_time_entry",
    "clockify_delete_time_entry", "clockify_delete_user_time_entries", "clockify_update_time_entries", "coda_delete_row", "coda_delete_multiple_rows",
    "raindrop_delete_bookmark", "raindrop_create_bookmarks", "raindrop_update_bookmarks",
  ].sort());
  for (const name of service.WRITE_MUTATION_TOOLS) assert.equal(service.isApprovalGatedTool(name), true, name);
  for (const name of risk.READ_TOOLS) assert.equal(service.isApprovalGatedTool(name), false, name);
});

test("destructive tools are the sends and the post, each with a reason; Gmail send and Slack post are among them", () => {
  assert.deepEqual([...risk.DESTRUCTIVE_TOOLS.keys()].sort(), [
    "gmail_send_email", "outlook_send_mail", "slack_post_message",
    // Batch 0 (2026-11-29): deletes and bulk changes.
    "clockify_delete_time_entry", "clockify_delete_user_time_entries", "clockify_update_time_entries", "coda_delete_multiple_rows", "coda_delete_row",
    "raindrop_create_bookmarks", "raindrop_delete_bookmark", "raindrop_update_bookmarks", "shortcut_delete_multiple_stories", "shortcut_delete_story",
    "shortcut_update_multiple_stories", "toggl_track_delete_time_entry",
  ].sort());
  for (const [name, reason] of risk.DESTRUCTIVE_TOOLS) {
    assert.equal(risk.toolRisk(name), "destructive");
    assert.ok(reason.length > 20, `${name} says what it does`);
  }
  assert.equal(risk.toolRisk("draft_email"), "write", "a draft goes to no one");
  assert.deepEqual(service.actionRisk("gmail_send_email"), { risk: "destructive", riskReason: risk.destructiveReason("gmail_send_email") });
  assert.deepEqual(service.actionRisk("draft_email"), { risk: "write" });
  assert.equal(sanitizeActionForUser({ toolName: "slack_post_message", payload: {} }).risk, "destructive", "the card is told its level by the server");
});

// --- 3. Destructive actions need their own confirmation, every time ---------------------------------------------------------------------------

test("a destructive card runs only with its explicit confirmation", async () => {
  reset();
  const pending = await service.createPendingAction({ userId: "hard-user", toolName: "gmail_send_email", actionDescription: "Post to #general", payload: { channel: "C1", text: "Hello team" } });
  assert.equal(pending.risk, "destructive");
  await assert.rejects(service.approveAndExecuteAction("hard-user", pending.id, pending.payloadHash), (error) => error.code === "destructive_confirmation_required");
  await assert.rejects(service.approveAndExecuteAction("hard-user", pending.id, pending.payloadHash, { confirmDestructive: "yes" }), (error) => error.code === "destructive_confirmation_required", "only a literal true counts");
  assert.equal(executed().length, 0, "nothing was posted");
  assert.equal((await service.getActionForUser("hard-user", pending.id)).status, "pending");
});

test("the card shows the exact target and the full content, never a raw dump, and asks for the confirmation it needs", () => {
  const long = "line\n".repeat(400);
  const slack = { toolName: "slack_post_message", risk: "destructive", payloadHash: "h1", payload: { channel: "C1", text: long } };
  assert.deepEqual(preview.actionPreviewRows(slack), [{ label: "Channel", value: "C1", kind: "text" }, { label: "Message", value: long, kind: "text" }]);
  assert.equal(preview.approveLabel(slack), "Approve & Post");
  assert.deepEqual(JSON.parse(preview.approvalRequestBody(slack)), { payloadHash: "h1", confirmDestructive: true });
  assert.deepEqual(JSON.parse(preview.approvalRequestBody({ risk: "write", payloadHash: "h2" })), { payloadHash: "h2" }, "a write sends no destructive confirmation");
  const drive = { toolName: "google_drive_upload_file", payload: { fileName: "notes.md", content: "x".repeat(5000), accountRef: "ref", sha256: "abc" } };
  const driveRows = preview.actionPreviewRows(drive);
  assert.equal(driveRows.find((row) => row.label === "Content").value.length, 5000, "the whole file, not the first 500 characters");
  assert.ok(!driveRows.some((row) => /ref|abc/.test(row.value)), "internal fields are not shown");
  const generic = preview.actionPreviewRows({ toolName: "notion_create_page", payload: { parent_id: "p1", title: "Plan", properties: { Status: "Draft" }, accountRef: "x" } });
  assert.deepEqual(generic.map((row) => row.label), ["Parent id", "Title", "Properties"]);
  assert.equal(generic[2].kind, "code");
  const card = readFileSyncText("frontend/src/components/ActionApprovalCard.jsx");
  assert.doesNotMatch(card, /JSON\.stringify\(action\.payload/, "no raw payload dump");
  assert.doesNotMatch(card, /\.slice\(0, 500\)/, "no truncated preview");
  assert.match(card, /approvalRequestBody\(action\)/);
  assert.match(card, /action-approval-card--destructive/);
});

import { readFileSync } from "node:fs";
function readFileSyncText(path) { return readFileSync(new URL(`../${path}`, import.meta.url), "utf8"); }

// --- 4. Logs carry no provider text; the REST fallback times out and words its own failures --------------------------------------------------

test("a connector error is logged by kind only: no message text, email address, file name or snippet", async () => {
  const secret = "Mail to bob@example.org about 'Q3 salaries.xlsx' failed: \"please wire $500 today\"";
  const lines = await captureLogs(async () => {
    mapConnectorError(Object.assign(new Error(secret), { code: "provider_rejected", httpStatus: 400, reason: "badRequest" }), { toolName: "gmail_send_email" });
  });
  const joined = lines.join("\n");
  for (const fragment of ["bob@example.org", "salaries", "wire", "$500", "Mail to"]) assert.ok(!joined.includes(fragment), `log leaks "${fragment}"`);
  const logged = JSON.parse(lines.find((line) => line.includes("connector_error")));
  assert.equal(logged.code, "provider_rejected");
  assert.equal(logged.httpStatus, 400);
  assert.equal(logged.reason, "badRequest");
  assert.equal(logged.messageLength, secret.length);
});

test("the REST fallback times out like the MCP path and never repeats the provider's response", async () => {
  reset();
  const saved = process.env.COMPOSIO_API_KEY;
  process.env.COMPOSIO_API_KEY = "ak_test_project_key_not_real";
  try {
    const withAccount = transport => (url, init) => url.endsWith("/connected_accounts/acct_hard")
      ? Response.json({ id: "acct_hard", user_id: "hard-user", toolkit: { slug: "notion" }, status: "ACTIVE" })
      : transport(url, init);
    const hanging = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    mock.timers.enable({ apis: ["setTimeout"] });
    const pendingTimeout = adapter.executeComposioTool({ userId: "hard-user", toolSlug: "notion_search", parameters: {}, connectedAccountId: "acct_hard", fetchImpl: withAccount(hanging) });
    await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(15_000);
    await assert.rejects(pendingTimeout, (error) => error.name === "TimeoutError" && error.code === "timeout" && !/composio/i.test(error.message));
    mock.timers.reset();
    const refusing = async () => new Response("Account bob@example.org has no access to doc 'Board minutes'", { status: 500 });
    await assert.rejects(adapter.executeComposioTool({ userId: "hard-user", toolSlug: "notion_search", parameters: {}, connectedAccountId: "acct_hard", fetchImpl: withAccount(refusing) }), (error) => {
      assert.doesNotMatch(error.message, /bob@|Board minutes|composio/i);
      assert.equal(error.code, "upstream_error");
      assert.equal(error.httpStatus, 500);
      return true;
    });
    const keyRefused = async () => new Response("denied", { status: 401 });
    await assert.rejects(adapter.executeComposioTool({ userId: "hard-user", toolSlug: "notion_search", parameters: {}, connectedAccountId: "acct_hard", fetchImpl: withAccount(keyRefused) }), (error) => {
      assert.equal(classifyToolFailure(error), "provider_failure", "the platform's own key, not the person's sign-in: no reconnect advice");
      return true;
    });
  } finally {
    mock.timers.reset();
    process.env.COMPOSIO_API_KEY = saved;
  }
});

// --- 5. Rate limits and kill switches hold where every provider call passes -------------------------------------------------------------------

test("per-connector and per-person budgets refuse a burst before anything is sent", async () => {
  reset();
  const saved = { c: process.env.CONNECTOR_RATE_PER_CONNECTOR_PER_MINUTE, u: process.env.CONNECTOR_RATE_PER_USER_PER_MINUTE };
  process.env.CONNECTOR_RATE_PER_CONNECTOR_PER_MINUTE = "3";
  process.env.CONNECTOR_RATE_PER_USER_PER_MINUTE = "5";
  try {
    const run = (toolSlug) => adapter.executeComposioTool({ userId: "rate-user", toolSlug, parameters: {}, connectedAccountId: "acct_rate" });
    for (let i = 0; i < 3; i += 1) await run("notion_search");
    await assert.rejects(run("notion_search"), (error) => error.code === "connector_rate_limited" && /Notion/.test(error.message) && error.retryAfterSeconds > 0);
    await run("slack_list_channels");
    await run("slack_list_channels");
    await assert.rejects(run("slack_list_channels"), (error) => error.code === "connector_rate_limited" && /connectors requests/.test(error.message), "the person's overall budget");
    assert.equal(executed().length, 5, "refused calls never reached the provider");
    assert.equal(classifyToolFailure({ code: "connector_rate_limited" }), "rate_limited");
    assert.match(toolFailureContent("rate_limited", "Notion"), /try again in about a minute/);
    const t0 = 1_000_000;
    rate.resetConnectorRateLimitsForTest();
    for (let i = 0; i < 3; i += 1) assert.equal(rate.takeConnectorCall({ userId: "w", connectorId: "x", now: t0 }), null);
    assert.ok(rate.takeConnectorCall({ userId: "w", connectorId: "x", now: t0 + 59_000 }), "still inside the minute");
    assert.equal(rate.takeConnectorCall({ userId: "w", connectorId: "x", now: t0 + 60_001 }), null, "the window slides");
  } finally {
    process.env.CONNECTOR_RATE_PER_CONNECTOR_PER_MINUTE = saved.c;
    process.env.CONNECTOR_RATE_PER_USER_PER_MINUTE = saved.u;
    if (saved.c === undefined) delete process.env.CONNECTOR_RATE_PER_CONNECTOR_PER_MINUTE;
    if (saved.u === undefined) delete process.env.CONNECTOR_RATE_PER_USER_PER_MINUTE;
  }
});

test("a kill switch turns a connector or one tool off at once, from the database, with no deploy", async () => {
  reset();
  kill.setKillSwitchDbForTest(db);
  const run = (toolSlug) => adapter.executeComposioTool({ userId: "kill-user", toolSlug, parameters: {}, connectedAccountId: "acct_kill" });
  await kill.setKillSwitch("connector:notion", { disabled: true, reason: "test" });
  await assert.rejects(run("notion_search"), (error) => error.code === "connector_turned_off" && /Notion is turned off/.test(error.message));
  await run("slack_list_channels");
  await kill.setKillSwitch("tool:slack_list_channels", { disabled: true });
  await assert.rejects(run("slack_list_channels"), (error) => error.code === "connector_turned_off");
  await run("slack_search_messages");
  await kill.setKillSwitch("tool:SLACK_SEARCH_MESSAGES", { disabled: true });
  await assert.rejects(run("slack_search_messages"), (error) => error.code === "connector_turned_off", "by the provider's slug too");
  await kill.setKillSwitch("connector:notion", { disabled: false });
  await run("notion_search");
  assert.deepEqual(executed().map((call) => call.slug), ["SLACK_LIST_ALL_CHANNELS", "SLACK_SEARCH_MESSAGES", "NOTION_SEARCH_NOTION_PAGE"]);
  assert.equal(classifyToolFailure({ code: "connector_turned_off" }), "turned_off");
  assert.doesNotMatch(toolFailureContent("turned_off", "Notion"), /Reconnect/);
  await assert.rejects(kill.setKillSwitch("connector:", {}), /Not a kill-switch target/);
  await kill.setKillSwitch("tool:slack_list_channels", { disabled: false });
  await kill.setKillSwitch("tool:slack_search_messages", { disabled: false });
});

test("an approval made before a connector was turned off does not run after it", async () => {
  reset();
  kill.setKillSwitchDbForTest(db);
  const pending = await service.createPendingAction({ userId: "kill-user", toolName: "google_docs_create_document", actionDescription: "Open an issue", payload: { owner: "o", repo: "r", title: "Bug" } });
  await kill.setKillSwitch("connector:googledocs", { disabled: true });
  await assert.rejects(service.approveAndExecuteAction("kill-user", pending.id, pending.payloadHash), (error) => error.code === "connector_turned_off");
  const after = await service.getActionForUser("kill-user", pending.id);
  assert.equal(after.status, "failed");
  assert.equal(after.result.dispatchStatus, "pre_dispatch_failure", "known not to have run");
  assert.equal(executed().length, 0);
  await kill.setKillSwitch("connector:googledocs", { disabled: false });
});

test("the environment fallback turns targets off too, and a database that cannot be read keeps the last known switches", async () => {
  reset();
  process.env.CONNECTOR_KILL_SWITCHES = "connector:zoom, tool:gmail_get_message, not a target";
  try {
    assert.equal(await kill.isTurnedOff({ connectorId: "zoom" }), true);
    assert.equal(await kill.isTurnedOff({ toolNames: ["gmail_get_message"] }), true);
    assert.equal(await kill.isTurnedOff({ connectorId: "gmail", toolNames: ["gmail_list_messages"] }), false);
  } finally {
    delete process.env.CONNECTOR_KILL_SWITCHES;
  }
  kill.setKillSwitchDbForTest(db);
  await kill.setKillSwitch("connector:figma", { disabled: true });
  assert.equal(await kill.isTurnedOff({ connectorId: "figma" }), true);
  kill.setKillSwitchDbForTest({ select: () => { throw new Error("db down"); } });
  // A fresh cache with a failing database: the read fails, nothing is turned on by mistake, and the failure is logged without text.
  const lines = await captureLogs(async () => { await kill.isTurnedOff({ connectorId: "figma" }); });
  assert.ok(lines.some((line) => line.includes("connector_kill_switch_read_failed") && !line.includes("db down")));
  kill.setKillSwitchDbForTest(db);
  await kill.setKillSwitch("connector:figma", { disabled: false });
});

test("every provider call is counted in the log for analysis: connector, tool and outcome, with no user and no content", async () => {
  reset();
  const lines = await captureLogs(async () => {
    await adapter.executeComposioTool({ userId: "hard-user", toolSlug: "notion_search", parameters: { query: "board salaries" }, connectedAccountId: "acct_hard" });
    await adapter.executeComposioTool({ userId: "hard-user", toolSlug: "notion_search", parameters: {}, connectedAccountId: "someone-elses" }).catch(() => {});
  });
  const counts = lines.filter((line) => line.includes('"connector_call"')).map((line) => JSON.parse(line));
  assert.deepEqual(counts.map(({ connector, tool, outcome }) => ({ connector, tool, outcome })), [
    { connector: "notion", tool: "notion_search", outcome: "ok" },
    { connector: "notion", tool: "notion_search", outcome: "blocked" },
  ]);
  assert.ok(!lines.join("\n").includes("hard-user") && !lines.join("\n").includes("salaries"), "no user id, no content");
});
