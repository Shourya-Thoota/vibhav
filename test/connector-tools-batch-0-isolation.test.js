// Batch 0 connectors (2026-11-29) through the real adapter, against a stand-in gateway: person A can never run a Shortcut, Toggl Track,
// Clockify, Coda or Raindrop.io tool on person B's account, by either way an account becomes someone's (B's own Connect press, or an
// operator grant); a kill switch stops a whole connector or one tool before anything is sent; the per-person and per-connector limits stop
// a burst; and a provider's error text is never logged or shown. Every check asserts what reached the gateway. Synthetic users and accounts,
// an in-memory database, no real provider.
import assert from "node:assert/strict";
import http from "node:http";
import test, { mock } from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real-at-least-32-chars";

const PROVIDER_SECRET_TEXT = "Row 'Salary review' for jane.doe@example.org rejected: token tok_LIVE_0123456789abcdef";
const calls = [];
let failNext = false;
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    const tool = rpc.params?.arguments?.tools?.[0];
    calls.push({ name: rpc.params?.name, slug: tool?.tool_slug ?? null, account: tool?.account ?? null });
    const envelope = failNext
      ? { successful: false, error: PROVIDER_SECRET_TEXT, data: { results: [{ response: { successful: false, error: PROVIDER_SECRET_TEXT } }] } }
      : { successful: true, data: { results: [{ response: { successful: true, data: { id: "ok_1" } } }] } };
    failNext = false;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: JSON.stringify(envelope) }] } }));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
process.env.COMPOSIO_MCP_URL = `http://127.0.0.1:${server.address().port}/mcp`;
process.env.COMPOSIO_API_KEY = "ck_test_gateway_key_not_a_real_key";
process.env.COMPOSIO_CONSUMER_ACCOUNT_GRANTS = "{}";
const savedWildcard = process.env.COMPOSIO_GRANTS_ALLOW_WILDCARD_FOR_TESTS;
delete process.env.COMPOSIO_GRANTS_ALLOW_WILDCARD_FOR_TESTS;

const client = new PGlite();
await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
const db = drizzle(client);
mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db, pool: { query: (text, params) => client.query(text, params) } } });

const { executeComposioTool } = await import("../src/connectors/composio-adapter.js");
const ownership = await import("../src/connectors/account-ownership.js");
const { resetConnectorRateLimitsForTest } = await import("../src/connectors/rate-limit.js");
const kill = await import("../src/connectors/kill-switch.js");
const { mapConnectorError } = await import("../src/connectors/error-mapper.js");
const B = await import("../src/connectors/batch-0-tools.js");
test.after(async () => {
  server.closeAllConnections?.();
  server.close();
  await client.close();
  if (savedWildcard !== undefined) process.env.COMPOSIO_GRANTS_ALLOW_WILDCARD_FOR_TESTS = savedWildcard;
});

const executes = () => calls.filter((call) => call.name === "COMPOSIO_MULTI_EXECUTE_TOOL");
const fresh = () => { calls.length = 0; resetConnectorRateLimitsForTest(); };
const run = (userId, accountId, toolSlug) => executeComposioTool({ userId, toolSlug, parameters: {}, connectedAccountId: accountId });
const refused = (error) => error.code === "account_not_authorized";
const grants = (value) => { process.env.COMPOSIO_CONSUMER_ACCOUNT_GRANTS = JSON.stringify(value); };

/** One read, one write and one destructive tool of each connector (by app name), plus its provider slug for a destructive one. */
const SAMPLE = Object.fromEntries(Object.keys(B.BATCH0_TOOLKITS).map((id) => {
  const of = (level) => B.BATCH0_TOOLS.find((entry) => entry.connector === id && entry.risk === level);
  return [id, [of("read").name, of("write").name, of("destructive").name, of("destructive").slug]];
}));

async function connectByAlias(userId, accountId, app) {
  const aliases = await ownership.recordConnectAliases(userId, app, [app]);
  assert.equal(await ownership.claimAccountsByAlias(userId, [{ id: accountId, alias: aliases[app] }]), 1, `${accountId} is ${userId}'s`);
}

for (const connector of Object.keys(B.BATCH0_TOOLKITS)) {
  test(`${connector}, alias path: B's own account runs for B; A is refused for read, write and destructive tools alike`, async () => {
    fresh();
    grants({});
    const [a, b, account] = [`${connector}-alias-a`, `${connector}-alias-b`, `acct_${connector}_alias_b`];
    await connectByAlias(b, account, connector);
    await run(b, account, SAMPLE[connector][0]);
    assert.deepEqual(executes().map((call) => call.account), [account], "B's read reached B's account");
    fresh();
    for (const tool of SAMPLE[connector]) await assert.rejects(run(a, account, tool), refused, `A cannot run ${tool} on B's account`);
    await assert.rejects(run(a, null, SAMPLE[connector][0]), refused, "no account named: never the gateway's default");
    assert.equal(executes().length, 0, "nothing reached the provider");
  });

  test(`${connector}, grant path: an account granted to B is refused for A, and A's own grant does not reach B's account`, async () => {
    fresh();
    const [a, b] = [`${connector}-grant-a`, `${connector}-grant-b`];
    grants({ [a]: [`acct_${connector}_grant_a`], [b]: [`acct_${connector}_grant_b`] });
    await run(a, `acct_${connector}_grant_a`, SAMPLE[connector][0]);
    for (const tool of SAMPLE[connector]) await assert.rejects(run(a, `acct_${connector}_grant_b`, tool), refused, `A on B's granted account: ${tool}`);
    assert.deepEqual(executes().map((call) => call.account), [`acct_${connector}_grant_a`]);
    grants({});
  });
}

test("kill switches: a whole connector, or one tool by name or provider slug, stops before anything is sent; turning it on again restores it", async () => {
  fresh();
  const owner = "kill-owner";
  grants({ [owner]: ["acct_kill_owner"] });
  await kill.setKillSwitch("connector:shortcut", { reason: "test" });
  await assert.rejects(run(owner, "acct_kill_owner", "shortcut_get_story"), (error) => error.code === "connector_turned_off" && /Shortcut is turned off for now/.test(error.message));
  await assert.rejects(run(owner, "acct_kill_owner", "SHORTCUT_DELETE_STORY"), (error) => error.code === "connector_turned_off");
  await kill.setKillSwitch("connector:shortcut", { disabled: false });
  await kill.setKillSwitch("tool:coda_delete_multiple_rows", { reason: "test" });
  await assert.rejects(run(owner, "acct_kill_owner", "coda_delete_multiple_rows"), (error) => error.code === "connector_turned_off");
  await run(owner, "acct_kill_owner", "coda_list_tables");
  await kill.setKillSwitch("tool:coda_delete_multiple_rows", { disabled: false });
  await run(owner, "acct_kill_owner", "shortcut_get_story");
  assert.deepEqual(executes().map((call) => call.account), ["acct_kill_owner", "acct_kill_owner"], "only the two calls that were allowed were sent");
  grants({});
});

test("rate limits: a burst on one Batch 0 connector stops at its per-connector budget, and nothing past it is sent", async () => {
  fresh();
  const owner = "rate-owner";
  grants({ [owner]: ["acct_rate_owner"] });
  const saved = process.env.CONNECTOR_RATE_PER_CONNECTOR_PER_MINUTE;
  process.env.CONNECTOR_RATE_PER_CONNECTOR_PER_MINUTE = "3";
  try {
    for (let i = 0; i < 3; i += 1) await run(owner, "acct_rate_owner", "raindrop_list_collections");
    await assert.rejects(run(owner, "acct_rate_owner", "raindrop_get_bookmark"), (error) => error.code === "connector_rate_limited" && Number.isInteger(error.retryAfterSeconds));
    await run(owner, "acct_rate_owner", "toggl_track_list_workspaces");
    assert.equal(executes().length, 4, "three Raindrop.io calls and one Toggl Track call; the fourth Raindrop.io call was not sent");
  } finally {
    if (saved === undefined) delete process.env.CONNECTOR_RATE_PER_CONNECTOR_PER_MINUTE;
    else process.env.CONNECTOR_RATE_PER_CONNECTOR_PER_MINUTE = saved;
    grants({});
  }
});

// What the person is shown on a general provider failure is the existing mapper's wording for every connector (error-mapper.js, its last
// branch), which this batch does not change; this test is about the logs.
test("a provider's error text is never logged: only its kind", async () => {
  fresh();
  const owner = "log-owner";
  grants({ [owner]: ["acct_log_owner"] });
  const lines = [];
  const originals = { info: console.info, warn: console.warn, error: console.error, log: console.log };
  for (const level of Object.keys(originals)) console[level] = (...args) => lines.push(args.map(String).join(" "));
  try {
    failNext = true;
    const error = await run(owner, "acct_log_owner", "coda_list_tables").then(() => null, (err) => err);
    assert.ok(error, "the failure is reported as a failure");
    mapConnectorError(error, { service: "Coda", toolName: "coda_list_tables" });
  } finally {
    Object.assign(console, originals);
    grants({});
  }
  const logged = lines.join("\n");
  assert.match(logged, /"event":"connector_call"/);
  assert.match(logged, /"connector":"coda"/);
  assert.match(logged, /"event":"connector_error"/);
  for (const secret of ["jane.doe@example.org", "Salary review", "tok_LIVE_0123456789abcdef"]) assert.ok(!logged.includes(secret), `the log never holds "${secret}"`);
});
