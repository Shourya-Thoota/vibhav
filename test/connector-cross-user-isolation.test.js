// Person A can never run a connector tool against person B's account (2026-11-28), by either way an account becomes someone's:
//   - the alias path: B's own Connect press records an alias, and the account carrying it is claimed as B's (account-ownership.js);
//   - the operator-grant path: COMPOSIO_CONSUMER_ACCOUNT_GRANTS names B's account for B.
// The production gateway shows every caller the same accounts, so these records are the only thing that says whose an account is. Every
// check below asserts that nothing reached the provider. Synthetic users and accounts, a stand-in gateway, an in-memory database.
import assert from "node:assert/strict";
import http from "node:http";
import test, { mock } from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real-at-least-32-chars";

const calls = [];
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    const tool = rpc.params?.arguments?.tools?.[0];
    calls.push({ name: rpc.params?.name, account: tool?.account ?? null });
    const envelope = { successful: true, data: { results: [{ response: { successful: true, data: { id: "msg_1" } } }] } };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: JSON.stringify(envelope) }] } }));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
process.env.COMPOSIO_MCP_URL = `http://127.0.0.1:${server.address().port}/mcp`;
process.env.COMPOSIO_API_KEY = "ck_test_gateway_key_not_a_real_key";
process.env.COMPOSIO_CONSUMER_ACCOUNT_GRANTS = "{}";

const client = new PGlite();
await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
const db = drizzle(client);
mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db, pool: { query: (text, params) => client.query(text, params) } } });

const { executeComposioTool } = await import("../src/connectors/composio-adapter.js");
const ownership = await import("../src/connectors/account-ownership.js");
const service = await import("../src/connectors/service.js");
const { resetConnectorRateLimitsForTest } = await import("../src/connectors/rate-limit.js");
test.after(async () => { server.closeAllConnections?.(); server.close(); await client.close(); });

const executes = () => calls.filter((call) => call.name === "COMPOSIO_MULTI_EXECUTE_TOOL");
const fresh = () => { calls.length = 0; resetConnectorRateLimitsForTest(); };
const run = (userId, accountId, toolSlug = "gmail_list_messages") => executeComposioTool({ userId, toolSlug, parameters: {}, connectedAccountId: accountId });
const refused = (error) => error.code === "account_not_authorized";
const grants = (value) => { process.env.COMPOSIO_CONSUMER_ACCOUNT_GRANTS = JSON.stringify(value); };

/** B presses Connect (an alias is stored for B), then the gateway lists an account carrying that alias, and it is claimed as B's. */
async function connectByAlias(userId, accountId, app = "gmail") {
  const aliases = await ownership.recordConnectAliases(userId, app, [app]);
  const claimed = await ownership.claimAccountsByAlias(userId, [{ id: accountId, alias: aliases[app] }]);
  assert.equal(claimed, 1, `${accountId} is recorded as ${userId}'s`);
  return aliases[app];
}

// --- the alias path ---------------------------------------------------------------------------------------------------------------------------

test("alias path: B's account, claimed from B's own Connect press, runs for B and never for A", async () => {
  fresh();
  grants({});
  await connectByAlias("alias-b", "acct_alias_b");
  await run("alias-b", "acct_alias_b");
  assert.deepEqual(executes().map((call) => call.account), ["acct_alias_b"]);
  fresh();
  for (const tool of ["gmail_list_messages", "gmail_send_email", "slack_post_message", "GMAIL_SEND_EMAIL"]) {
    await assert.rejects(run("alias-a", "acct_alias_b", tool), refused, `A cannot run ${tool} on B's account`);
  }
  assert.equal(executes().length, 0, "nothing reached the provider");
});

test("alias path: A cannot claim B's account by presenting B's alias, nor take over an account already claimed", async () => {
  fresh();
  grants({});
  const aliasB = await connectByAlias("alias-b2", "acct_alias_b2");
  assert.equal(await ownership.claimAccountsByAlias("alias-a2", [{ id: "acct_alias_b2", alias: aliasB }]), 0, "B's alias is not A's to claim");
  const aliasA = (await ownership.recordConnectAliases("alias-a2", "gmail", ["gmail"])).gmail;
  assert.equal(await ownership.claimAccountsByAlias("alias-a2", [{ id: "acct_alias_b2", alias: aliasA }]), 0, "an account already B's cannot become A's");
  assert.ok(!(await ownership.ownedAccountIds("alias-a2")).has("acct_alias_b2"));
  await assert.rejects(run("alias-a2", "acct_alias_b2"), refused);
  assert.equal(executes().length, 0);
});

test("alias path: A's own account works for A and is refused for B; after B disconnects, B's old account is no one's", async () => {
  fresh();
  grants({});
  await connectByAlias("alias-a3", "acct_alias_a3");
  await connectByAlias("alias-b3", "acct_alias_b3");
  await run("alias-a3", "acct_alias_a3");
  await assert.rejects(run("alias-b3", "acct_alias_a3"), refused, "B cannot use A's account either");
  await ownership.releaseOwnedAccount("alias-b3", "acct_alias_b3");
  await assert.rejects(run("alias-b3", "acct_alias_b3"), refused, "released: not B's any more");
  await assert.rejects(run("alias-a3", "acct_alias_b3"), refused, "and not A's");
  assert.deepEqual(executes().map((call) => call.account), ["acct_alias_a3"]);
});

test("alias path: nobody runs anything with no account named, because the gateway would pick its own default", async () => {
  fresh();
  grants({});
  await connectByAlias("alias-a4", "acct_alias_a4");
  await assert.rejects(run("alias-a4", null), refused);
  await assert.rejects(run("alias-a4", ""), refused);
  assert.equal(executes().length, 0);
});

test("alias path: A cannot approve, read or discard B's approval card", async () => {
  fresh();
  grants({});
  const card = await service.createPendingAction({ userId: "alias-b5", toolName: "gmail_send_email", actionDescription: "Send", payload: { to: "x@example.org", subject: "s", body: "b" } });
  await assert.rejects(service.approveAndExecuteAction("alias-a5", card.id, card.payloadHash, { confirmDestructive: true }), /not found or unauthorized/i);
  assert.equal(await service.getActionForUser("alias-a5", card.id), null);
  await assert.rejects(service.discardAction("alias-a5", card.id), /not found|unauthorized/i);
  assert.equal((await service.getActionForUser("alias-b5", card.id)).status, "pending", "B's card is untouched");
  assert.equal(executes().length, 0);
});

// --- the operator-grant path ------------------------------------------------------------------------------------------------------------------

test("grant path: an account granted to B runs for B and is refused for A, for reads, writes and destructive tools alike", async () => {
  fresh();
  grants({ "grant-b": ["acct_grant_b"], "grant-a": ["acct_grant_a"] });
  await run("grant-b", "acct_grant_b");
  await run("grant-a", "acct_grant_a");
  for (const tool of ["gmail_list_messages", "notion_create_page", "gmail_send_email"]) {
    await assert.rejects(run("grant-a", "acct_grant_b", tool), refused, `A on B's granted account: ${tool}`);
    await assert.rejects(run("grant-b", "acct_grant_a", tool), refused, `B on A's granted account: ${tool}`);
  }
  assert.deepEqual(executes().map((call) => call.account), ["acct_grant_b", "acct_grant_a"]);
});

test("grant path: a malformed, empty or other person's grant gives A nothing", async () => {
  fresh();
  for (const value of ["not json", "[]", "{}", JSON.stringify({ "grant-b": ["acct_grant_b"] }), JSON.stringify({ "grant-a": "acct_grant_b" })]) {
    process.env.COMPOSIO_CONSUMER_ACCOUNT_GRANTS = value;
    await assert.rejects(run("grant-a", "acct_grant_b"), refused, value);
  }
  assert.equal(executes().length, 0);
});

test("grant path: the wildcard grant is for tests only and is never honoured in production", async () => {
  fresh();
  grants({ "*": ["*"] });
  const saved = { env: process.env.NODE_ENV, flag: process.env.COMPOSIO_GRANTS_ALLOW_WILDCARD_FOR_TESTS };
  try {
    delete process.env.COMPOSIO_GRANTS_ALLOW_WILDCARD_FOR_TESTS;
    await assert.rejects(run("grant-a", "acct_grant_b"), refused, "without the test flag");
    process.env.COMPOSIO_GRANTS_ALLOW_WILDCARD_FOR_TESTS = "true";
    process.env.NODE_ENV = "production";
    await assert.rejects(run("grant-a", "acct_grant_b"), refused, "with the flag, in production");
    assert.equal(executes().length, 0);
  } finally {
    process.env.NODE_ENV = saved.env;
    if (saved.flag === undefined) delete process.env.COMPOSIO_GRANTS_ALLOW_WILDCARD_FOR_TESTS;
    else process.env.COMPOSIO_GRANTS_ALLOW_WILDCARD_FOR_TESTS = saved.flag;
    grants({});
  }
});

test("both paths together: an account B owns by alias does not run for A, whom the grant list names but grants nothing", async () => {
  // A has an (empty) entry in the grant list and B owns the account by alias. Being in the list gives A nothing: A is refused, B runs.
  fresh();
  grants({ "mix-a": [] });
  await connectByAlias("mix-b", "acct_mix_b");
  await assert.rejects(run("mix-a", "acct_mix_b"), refused);
  await run("mix-b", "acct_mix_b");
  assert.deepEqual(executes().map((call) => call.account), ["acct_mix_b"]);
});
