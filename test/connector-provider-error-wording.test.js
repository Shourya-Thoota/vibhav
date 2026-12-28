// A provider's own error text never reaches the person (2026-11-29). When a connector's provider fails in a way the app doesn't recognise,
// the person is shown fixed wording that names the service; the log keeps only the failure's kind. This holds for every connector, for each
// way a provider can fail (a failed tool result, an HTTP error, a JSON-RPC error, an unreadable answer), on a failed approval card and on
// errors saved before this change. The app's own refusals keep their wording. Real adapter, a stand-in gateway, an in-memory database.
import assert from "node:assert/strict";
import http from "node:http";
import test, { mock } from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real-at-least-32-chars";

// What a provider might write in an error: a token, an address, a row of the person's data.
const SECRETS = ["tok_abc123", "jane.doe@example.org", "Salary review 2026"];
const PROVIDER_TEXT = `Request rejected for jane.doe@example.org: row 'Salary review 2026' invalid (auth tok_abc123)`;

let mode = "ok";
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (mode === "http") {
      res.writeHead(500, { "Content-Type": "text/plain" });
      return res.end(PROVIDER_TEXT);
    }
    if (mode === "garbled") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      return res.end(`<html>${PROVIDER_TEXT}</html>`);
    }
    if (mode === "rpc") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, error: { code: -32000, message: PROVIDER_TEXT } }));
    }
    const envelope = mode === "tool"
      ? { successful: false, error: PROVIDER_TEXT, data: { results: [{ response: { successful: false, error: PROVIDER_TEXT } }] } }
      : { successful: true, data: { results: [{ response: { successful: true, data: { id: "ok_1" } } }] } };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: JSON.stringify(envelope) }] } }));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
process.env.COMPOSIO_MCP_URL = `http://127.0.0.1:${server.address().port}/mcp`;
process.env.COMPOSIO_API_KEY = "ck_test_gateway_key_not_a_real_key";
// Synthetic users and accounts: setup-env.js allows the test-only wildcard grant, so ownership is not what these tests are about.

const client = new PGlite();
await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db: drizzle(client), pool: { query: (text, params) => client.query(text, params) } } });
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: { requireSession: (req, _res, next) => next(), loadOptionalSession: (_req, _res, next) => next() },
});

const { executeComposioTool, TOOLKIT_METADATA } = await import("../src/connectors/composio-adapter.js");
const { mapConnectorError, providerFailureMessage, scrubVendorNames, serviceNameForTool } = await import("../src/connectors/error-mapper.js");
const { resetConnectorRateLimitsForTest } = await import("../src/connectors/rate-limit.js");
const service = await import("../src/connectors/service.js");
const { sanitizeActionForUser } = await import("../src/connectors/router.js");
test.after(async () => { server.closeAllConnections?.(); server.close(); await client.close(); });

const leaks = (text) => SECRETS.filter((secret) => String(text ?? "").includes(secret));

/** Runs fn with every console line captured; returns [result, everything logged]. */
async function captured(fn) {
  const lines = [];
  const originals = { info: console.info, warn: console.warn, error: console.error, log: console.log };
  for (const level of Object.keys(originals)) console[level] = (...args) => lines.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
  try {
    return [await fn(), lines.join("\n")];
  } finally {
    Object.assign(console, originals);
  }
}

const connectors = Object.values(TOOLKIT_METADATA).filter((toolkit) => toolkit.authType !== "system");

test("every connector: a provider failure the app doesn't recognise shows fixed wording naming the service, and nothing the provider wrote", async () => {
  assert.ok(connectors.length >= 30, `all connectors are covered (${connectors.length})`);
  for (const toolkit of connectors) {
    const tool = [...(toolkit.readActions ?? []), ...(toolkit.writeActions ?? [])][0];
    resetConnectorRateLimitsForTest();
    mode = "tool";
    const [mapped, logged] = await captured(async () => {
      const error = await executeComposioTool({ userId: `u-${toolkit.id}`, toolSlug: tool, parameters: {}, connectedAccountId: `acct_${toolkit.id}` }).then(() => null, (err) => err);
      assert.ok(error, `${toolkit.id}: the failure is a failure`);
      assert.equal(error.fromProvider, true, `${toolkit.id}: marked as the provider's text`);
      return mapConnectorError(error, { toolName: tool });
    });
    assert.deepEqual(leaks(mapped.message), [], `${toolkit.id}: the person sees none of the provider's text (${mapped.message})`);
    assert.deepEqual(leaks(logged), [], `${toolkit.id}: nor does the log`);
    assert.match(logged, /"event":"connector_error"/, `${toolkit.id}: the failure's kind is logged`);
    // Named for the tool's own service (a legacy bundle's tool is named for its app, e.g. Google Docs).
    assert.equal(mapped.message, providerFailureMessage(serviceNameForTool(tool)), `${toolkit.id}: fixed wording, named`);
  }
  mode = "ok";
});

test("each way the gateway can fail is the provider's text: an HTTP error, a JSON-RPC error, an unreadable answer", async () => {
  for (const failure of ["http", "rpc", "garbled"]) {
    resetConnectorRateLimitsForTest();
    mode = failure;
    const [mapped, logged] = await captured(async () => {
      const error = await executeComposioTool({ userId: "u-transport", toolSlug: "notion_search", parameters: {}, connectedAccountId: "acct_transport" }).then(() => null, (err) => err);
      assert.equal(error?.fromProvider, true, `${failure}: marked`);
      return mapConnectorError(error, { toolName: "notion_search" });
    });
    assert.equal(mapped.message, providerFailureMessage("Notion"), failure);
    assert.deepEqual(leaks(logged), [], `${failure}: the log holds none of it`);
  }
  mode = "ok";
});

test("a failed approval: the card's saved error and what the approve call returns are fixed wording", async () => {
  resetConnectorRateLimitsForTest();
  const userId = "u-approval";
  await service.connectUserConnector(userId, "googledocs", { accessToken: "tok_fixture", scopes: [], metadata: { accountId: "acct_raindrop_approval" } });
  const card = await service.createPendingAction({ userId, toolName: "google_docs_create_document", actionDescription: "Create document", payload: { title: "Example" } });
  mode = "tool";
  const [thrown] = await captured(() => service.approveAndExecuteAction(userId, card.id, card.payloadHash).then(() => null, (err) => err));
  mode = "ok";
  assert.ok(thrown, "the approval reports the failure");
  assert.deepEqual(leaks(thrown.message), []);
  assert.match(thrown.message, /Google Docs couldn't complete this request/);
  const saved = await service.getActionForUser(userId, card.id);
  assert.equal(saved.status, "failed");
  assert.equal(saved.result.error, providerFailureMessage("Google Docs"), "the card keeps the fixed wording, not the provider's");
  assert.deepEqual(leaks(JSON.stringify(sanitizeActionForUser(saved))), [], "what the card shows the person holds none of it");
  assert.deepEqual(leaks(mapConnectorError(thrown, { toolName: "google_docs_create_document" }).message), [], "the approve route's response holds none of it");
});

test("recognised failures keep their own guidance; the app's own refusals keep their wording", async () => {
  const marked = (message) => Object.assign(new Error(message), { fromProvider: true });
  assert.equal(mapConnectorError(marked(`401 unauthorized for jane.doe@example.org`), { toolName: "notion_search" }).code, "authorization_expired");
  assert.equal(mapConnectorError(marked(`rate limit hit, token tok_abc123`), { toolName: "notion_search" }).code, "rate_limit_exceeded");
  for (const mapped of [mapConnectorError(marked("401 unauthorized for jane.doe@example.org"), { toolName: "notion_search" }), mapConnectorError(marked("quota tok_abc123"), { toolName: "slack_search_messages" })]) {
    assert.deepEqual(leaks(mapped.message), []);
  }
  // Refusals worded by the app are shown as written.
  const refusal = Object.assign(new Error("This connection isn't verified for your account, so nothing was run."), { code: "account_not_authorized" });
  assert.equal(mapConnectorError(refusal, { toolName: "notion_search" }).message, refusal.message);
  const turnedOff = Object.assign(new Error("Shortcut is turned off for now, so nothing was run. Try again later."), { code: "connector_turned_off" });
  assert.equal(mapConnectorError(turnedOff).message, turnedOff.message);
  const appWords = "This file is already being uploaded from another approval, so nothing more was sent. Check your Drive in a moment.";
  assert.equal(mapConnectorError(new Error(appWords)).message, appWords, "an unmarked message the app wrote reaches the person as written");
  // The adapter does not mark its own refusals as the provider's.
  resetConnectorRateLimitsForTest();
  const saved = process.env.COMPOSIO_GRANTS_ALLOW_WILDCARD_FOR_TESTS;
  delete process.env.COMPOSIO_GRANTS_ALLOW_WILDCARD_FOR_TESTS;
  try {
    const error = await executeComposioTool({ userId: "u-unowned", toolSlug: "notion_search", parameters: {}, connectedAccountId: "acct_not_theirs" }).then(() => null, (err) => err);
    assert.equal(error.code, "account_not_authorized");
    assert.notEqual(error.fromProvider, true);
    assert.equal(mapConnectorError(error).message, error.message);
  } finally {
    process.env.COMPOSIO_GRANTS_ALLOW_WILDCARD_FOR_TESTS = saved;
  }
});

test("errors saved before this change are shown without addresses or token-shaped strings; the app's own words are untouched", () => {
  const legacy = { id: "a1", toolName: "notion_create_page", status: "failed", result: { error: PROVIDER_TEXT } };
  const shown = sanitizeActionForUser(legacy);
  assert.deepEqual(leaks(shown.result.error).filter((secret) => secret !== "Salary review 2026"), [], "no address or token on an old card");
  assert.match(shown.result.error, /\[address\]/);
  assert.match(shown.result.error, /\[redacted\]/);
  for (const words of ["stage_commit_edit", "google_drive_upload_file", "acct_alias_b", "report_2026.pdf", "page_size"]) {
    assert.equal(scrubVendorNames(`Could not use ${words} now.`), `Could not use ${words} now.`, `${words} is left alone`);
  }
  for (const token of ["tok_abc123", "xoxb_1234567890", "key_9f8e7d6c5b"]) assert.equal(scrubVendorNames(`auth ${token} refused`), "auth [redacted] refused", token);
});
