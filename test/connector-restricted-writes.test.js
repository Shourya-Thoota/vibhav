import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as service from "../src/connectors/service.js";
import { executeComposioTool } from "../src/connectors/composio-adapter.js";
import { isTurnedOff, setKillSwitchDbForTest } from "../src/connectors/kill-switch.js";
import { executeToolCall } from "../src/chat/router.js";
import { setOwnershipDbForTest } from "../src/connectors/account-ownership.js";
import { mappedWrite } from "../src/connectors/write-policy.js";

const matrix = (await readFile("docs/security/connector-certification.csv","utf8")).trim().split("\n").slice(1).map(r => r.split(","));
const blocked = matrix.filter(row => row[6] === "unmapped");
const db = new PGlite();
const journal = JSON.parse(await readFile("drizzle/meta/_journal.json", "utf8"));
await db.exec('CREATE TABLE "user" (id text PRIMARY KEY, email text NOT NULL)');
for (const {tag} of journal.entries) await db.exec(await readFile("drizzle/" + tag + ".sql", "utf8"));
service.setConnectorsDbForTest(drizzle(db));
setKillSwitchDbForTest(drizzle(db));
setOwnershipDbForTest(drizzle(db));
delete process.env.COMPOSIO_GRANTS_ALLOW_WILDCARD_FOR_TESTS;
test.after(() => db.close());

test("all unmapped writes reject new requests, confirmed legacy cards, foreign users and replay", async () => {
  assert.equal(blocked.length,36);
  assert.equal(blocked.filter(r => r[8] === "blocked-destructive").length,13);
  assert.equal(mappedWrite("gmail","new_write"), false);
  assert.equal(mappedWrite("github","gmail_send_email"), false);
  const userId = "fixture";
  for (const [id,name] of [...blocked,["github","github_commit_files"]]) {
    assert.equal(service.restrictedWrite(name),true,name);
    assert.equal(await service.toolBlocked(userId,name),true);
    assert.equal(await service.setToolAccess(userId,id,name,true),false);
    const turn = await executeToolCall({name,arguments:{}}, "test", {userId});
    assert.equal(turn.kind,"connector_notice");
    assert.equal(turn.pendingAction,undefined);
    await assert.rejects(service.createPendingAction({userId,toolName:name,payload:{}}),{code:"write_restricted"});
    const hash = service.computePayloadHash({});
    const {rows:[card]} = await db.query(
      "INSERT INTO pending_tool_actions(user_id,tool_name,action_description,payload,payload_hash,idempotency_key,expires_at) VALUES ($1,$2,'old','{}',$3,$2,now()+interval '5 minutes') RETURNING id",
      [userId,name,hash]);
    const approve = owner => service.approveAndExecuteAction(owner,card.id,hash,{confirmDestructive:true});
    await assert.rejects(approve("other"),/unauthorized/);
    assert.equal((await service.getActionForUser(userId,card.id)).status,"pending");
    await assert.rejects(approve(userId),{code:"write_restricted"});
    const saved = await approve(userId);
    assert.equal(saved.status,"failed");
    assert.equal(saved.executedAt,null);
    assert.equal(saved.result.dispatchStatus,"pre_dispatch_failure");
    assert.equal(saved.result.code,"write_restricted");
  }
  assert.equal((await db.query("SELECT count(*)::int AS n FROM pending_tool_actions WHERE status <> 'failed'")).rows[0].n,0);
});

test("consumer grants cannot override local restrictions, including branch creation", async () => {
  process.env.COMPOSIO_API_KEY = "ck_test_fixture_only";
  process.env.COMPOSIO_CONSUMER_ACCOUNT_GRANTS = JSON.stringify({fixture:["acct_fixture"]});
  let calls = 0;
  for (const name of [...blocked.flatMap(row => [row[1],row[2]]),"github_commit_files","GITHUB_CREATE_A_REFERENCE","GITHUB_UNKNOWN"]) {
    await assert.rejects(executeComposioTool({userId:"fixture",connectedAccountId:"acct_fixture",toolSlug:name,
      fetchImpl:async () => { calls++; throw new Error("unexpected dispatch"); }}), {code:"write_restricted"});
  }
  assert.equal(calls,0);
});

test("pre-release containment blocks both spellings, preserves reads, mapped actions and prior switches", async () => {
  const plan = execFileSync(process.execPath,["scripts/connector-containment-plan.mjs"],{encoding:"utf8"}).trim();
  const previous = "tool:existing_hold";
  process.env.CONNECTOR_KILL_SWITCHES = previous + "," + plan;
  const off = name => isTurnedOff({toolNames:[name]});
  for (const row of matrix) {
    for (const name of row.slice(1,3)) assert.equal(await off(name),row[6] === "unmapped",name);
  }
  for (const name of ["github_commit_files","GITHUB_CREATE_A_REFERENCE","existing_hold"]) assert.ok(await off(name));
  process.env.CONNECTOR_KILL_SWITCHES = previous;
  assert.equal(await off("slack_post_message"),false);
  assert.equal(await off("existing_hold"),true);
  assert.equal(service.restrictedWrite("slack_post_message"),true);
});

test("assignment review returns only counts and detects synthetic cross-user and legacy records", async () => {
  await db.exec(`INSERT INTO user_connectors(user_id,provider,status,metadata) VALUES
    ('a','gmail','connected','{"accountId":"shared"}'),
    ('b','gmail','connected','{"accountId":"shared"}'),
    ('c','github','connected','{"webhookVerified":true}'),
    ('d','github','disconnected','{"id":"old"}');
    INSERT INTO connector_account_owners(alias,user_id,toolkit,app,account_id)
    VALUES ('fixture','a','gmail','gmail','shared');`);
  const results = await db.exec(await readFile("docs/security/assignment-review.sql","utf8"));
  const [counts] = results.flatMap(result => result.rows);
  assert.equal(counts.multi_user_ids,1);
  assert.equal(counts.conflicting_owner,1);
  assert.equal(counts.retained_id,1);
  assert.equal(counts.connected_without_id,1);
  assert.equal(counts.legacy_webhook,1);
  assert.ok(Object.values(counts).every(Number.isInteger));
});

test("mapped cards recheck revocation of account grants and individual permissions", async () => {
  const userId = "fixture";
  const toolName = "google_docs_create_document";
  const provider = "googledocs";
  process.env.COMPOSIO_API_KEY = "ck_test_fixture_only";
  process.env.COMPOSIO_CONSUMER_ACCOUNT_GRANTS = JSON.stringify({fixture:["acct_fixture"]});
  await service.connectUserConnector(userId,provider,{accessToken:"fixture",metadata:{accountId:"acct_fixture"}});
  const propose = () => service.createPendingAction({userId,toolName,actionDescription:"Test",payload:{title:"Test"}});
  const approve = card => service.approveAndExecuteAction(userId,card.id,card.payloadHash);
  const first = await propose();
  assert.ok(first.payload.accountRef);
  await service.setToolAccess(userId,provider,toolName,false);
  await assert.rejects(approve(first),{code:"tool_disabled"});
  await service.setToolAccess(userId,provider,toolName,true);
  const second = await propose();
  process.env.COMPOSIO_CONSUMER_ACCOUNT_GRANTS = JSON.stringify({other:["acct_fixture"]});
  await assert.rejects(approve(second),/account changed|permission/i);
  const saved = await service.getActionForUser(userId,second.id);
  assert.equal(saved.result.dispatchStatus,"pre_dispatch_failure");
  assert.equal(saved.executedAt,null);
});
