import { resetConnectorRateLimitsForTest } from "../src/connectors/rate-limit.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { TOOLKIT_METADATA, TOOL_SLUG_MAP, accountBelongsToUser, initiateComposioConnection,
  checkComposioAccountStatus, revokeComposioConnection, executeComposioTool, interpretComposioExecution } from "../src/connectors/composio-adapter.js";
import { toolsForConnector } from "../src/connectors/tool-directory.js";
import { READ_TOOL_ALIASES, decideConnectorRefresh, isApprovalGatedTool } from "../src/connectors/service.js";
import { toolPermission, extractGrantedScopesFromAccount } from "../src/connectors/permission-coverage.js";
import { turnConnectors } from "../src/chat/connector-selection.js";
import { executionState, writeEvidence } from "../src/connectors/receipts.js";

process.env.COMPOSIO_API_KEY = "project_fixture";
delete process.env.COMPOSIO_GRANTS_ALLOW_WILDCARD_FOR_TESTS;
const catalog = Object.values(TOOLKIT_METADATA).filter(t => t.catalogVisible !== false);
const account = (id, owner) => ({ id: "ca_" + id, user_id: owner, status: "ACTIVE", toolkit: {slug:id} });
const status = (body, code = 200) => checkComposioAccountStatus("alice", "gmail", {
  expectedAccountId:"ca_gmail", fetchImpl: async () => Response.json(body, {status: code}),
});

test("no default owner, conflicting markers, wrong toolkit, or mismatched account ID", async () => {
  const valid = account("gmail", "alice");
  for (const patch of [{user_id:undefined},{user_id:"bob"},{entity_id:"bob"},{metadata:{userId:"bob"}},
    {id:"ca_other"},{toolkit:{slug:"slack"}}]) {
    const result = await status({...valid, ...patch, user_name:"Private"});
    assert.equal(result.status, "verification_required");
    assert.doesNotMatch(JSON.stringify(result), /Private|ca_/);
  }
  assert.equal(accountBelongsToUser({...valid, entity_id:"bob"}, "alice", new Set([valid.id])), false);
  assert.equal((await status({...valid,status:"EXPIRED"})).status, "expired");
  for (const [http, expected] of [[403,"configuration_required"],[429,"rate_limited"],[503,"temporarily_unavailable"]]) {
    const response = await status({},http);
    assert.equal(response.status, expected);
    assert.equal(decideConnectorRefresh({remoteStatus:response.status}), "missing");
  }
});

test("no requested permissions become grants and grant loss blocks the final call", async () => {
  assert.deepEqual(extractGrantedScopesFromAccount({auth_config:{scopes:["Mail.Send"]},scopes:["Mail.Send"],connection_params:{scopes:["Mail.Send"]}}),[]);
  assert.equal(toolPermission("outlook","outlook_send_mail",["Mail.Read"],true),"denied");
  assert.equal(toolPermission("gmail","gmail_send_email",["gmail.readonly"],true),"denied");
  let sent = 0;
  await assert.rejects(executeComposioTool({userId:"alice", connectedAccountId:"ca_gmail", toolSlug:"gmail_send_email",
    fetchImpl: async (url, init) => {
      if (init.method === "POST") sent++;
      return Response.json({...account("gmail","alice"), granted_scopes:["gmail.readonly"]});
    }}), {code:"insufficient_scope"});
  assert.equal(sent,0);
});

test("OAuth requires an operator config, never retries or follows an arbitrary callback", async () => {
  delete process.env.COMPOSIO_AUTH_CONFIG_IDS;
  let requests = 0;
  const link = () => initiateComposioConnection("alice", "gmail", {callbackUrl:"https://example.invalid", fetchImpl: async (url, init) => {
    requests++;
    assert.equal(new URL(JSON.parse(init.body).callback_url).origin,"https://vibhavgpt.com");
    return Response.json({}, {status:429});
  }});
  await assert.rejects(link(), {code:"configuration_required"});
  assert.equal(requests,0);
  process.env.COMPOSIO_AUTH_CONFIG_IDS = '{"gmail":"ac_fixture"}';
  await assert.rejects(link(), {code:"rate_limited"});
  assert.equal(requests,1);
});

test("explicit mail names, multiple services and manual selections constrain discovery", () => {
  const enabled = ["outlook","gmail","notion","googledrive","one_drive"];
  const plan = (message,selected=[]) => turnConnectors({message,selected,enabled});
  assert.deepEqual(plan("Find my email in Outlook").loaded,["outlook"]);
  assert.deepEqual(plan("Find my Gmail emails").loaded,["gmail"]);
  assert.deepEqual(plan("Compare Outlook email and Gmail in Notion").loaded,["outlook","gmail","notion"]);
  assert.deepEqual(plan("Search One Drive").loaded,["one_drive"]);
  assert.deepEqual(plan("Outlook",["gmail"]),{loaded:["gmail"],discoverable:[]});
  assert.deepEqual(plan("Outlook",["disabled"]),{loaded:[],discoverable:[]});
});

test("provider acceptance is distinct from completed work after a receipt reload", () => {
  for (const data of [{}, {successful:true}, {items:[]}, {message:"echo"}, {ok:false,id:"x"}, {status:500,id:"x"}]) {
    assert.equal(writeEvidence(data),false);
  }
  for (const data of [{commit:{sha:"abc"}},{requestId:"request-1"},{status:202},{id:"resource"}]) assert.equal(writeEvidence(data),true);
  assert.equal(executionState({toolName:"notion_create_page",status:"completed",result:{executionState:"provider_accepted"}}),"provider_accepted");
  assert.equal(executionState({toolName:"gmail_send_email",status:"uncertain"}),"unknown");
});

test("ambiguous and mismatched MCP results cannot confirm a write", () => {
  for (const data of [null,{},[],"{}","[]",{successful:true},{error:"failed"},{status:500},{status:"failed"}]) {
    assert.equal(interpretComposioExecution({successful:true,data:{results:[{response:{successful:true,data}}]}}).ok,false);
  }
  assert.equal(interpretComposioExecution({data:{results:[{tool_slug:"OTHER", response:{successful:true,data:{id:"file"}}}]}},{slug:"INTENDED"}).ok,false);
});

test("published matrix reflects per-schema isolation, routing, approval and transport fixtures", async () => {
  const rows = ["connector,tool,operation,auth,ownership,local_permission,grant_mapping,read,write,error,auto_selection,receipt,revoke_relink,live"];
  let writes = 0, restricted = 0, destructive = 0;
  for (const {id, name, authType, apps} of catalog) {
    const system = authType === "system";
    const userId = "owner_" + id;
    const app = apps?.[0] || id;
    const owned = account(app, userId);
    let posts = 0, deletes = 0, links = 0, outcome;
    const fetchImpl = async (url, init) => {
      assert.ok(init.signal);
      if (url.endsWith("/connected_accounts/link")) {
        links++;
        const body = JSON.parse(init.body);
        assert.equal(body.auth_config_id,"ac_" + app);
        assert.equal(body.user_id,userId);
        return Response.json({connected_account_id:owned.id,redirect_url:"https://connect.composio.dev/link/fixture"});
      }
      if (init.method === "DELETE") { deletes++; return Response.json({success:true}); }
      if (init.method === "POST") {
        posts++;
        const body = JSON.parse(init.body);
        assert.equal(body.user_id,userId);
        assert.equal(body.connected_account_id,owned.id);
        return Response.json(outcome);
      }
      assert.ok(url.endsWith("/connected_accounts/" + owned.id));
      return Response.json(owned);
    };
    if (!system) {
      process.env.COMPOSIO_AUTH_CONFIG_IDS = JSON.stringify({[app]:"ac_"+app});
      assert.ok(turnConnectors({message:"Search in " + name,enabled:[id]}).loaded.includes(id),id);
      await initiateComposioConnection(userId,id,{fetchImpl});
      assert.equal((await revokeComposioConnection("other",id,{connectionId:owned.id,fetchImpl})).success,false);
      assert.equal(deletes,0);
      assert.equal((await revokeComposioConnection(userId,id,{connectionId:owned.id,fetchImpl})).success,true);
      await initiateComposioConnection(userId,id,{fetchImpl});
      assert.deepEqual([links,deletes],[2,1]);
    }
    for (const tool of toolsForConnector(id)) {
      const key = READ_TOOL_ALIASES[tool.name] || tool.name;
      assert.equal(isApprovalGatedTool(tool.name),tool.confirmation,tool.name);
      assert.equal(tool.input.type,"object");
      if (system) {
        rows.push([id,key,"builtin","system","NA","NA","NA","schema","none","untested","separate","NA","NA","no"].join(","));
        continue;
      }
      assert.ok(TOOL_SLUG_MAP[key],key);
      const run = owner => executeComposioTool({ userId:owner, connectedAccountId:owned.id, toolSlug:key, fetchImpl });
      resetConnectorRateLimitsForTest();
      const before = posts;
      await assert.rejects(run("other"), {code:"account_not_authorized"});
      assert.equal(posts,before);
      if (tool.confirmation && toolPermission(id,tool.name,["irrelevant"],true) === "unverified") {
        restricted++;
        if (tool.risk === "destructive") destructive++;
        await assert.rejects(run(userId), {code:"write_restricted"});
        await assert.rejects(executeComposioTool({userId,connectedAccountId:owned.id,toolSlug:TOOL_SLUG_MAP[key],fetchImpl}), {code:"write_restricted"});
        assert.equal(posts,before);
        rows.push([id,tool.name,TOOL_SLUG_MAP[key],"link-F","reject-F","policy-deny-F","unmapped","NA","blocked-"+tool.risk,"deny-F","name-F","NA","transport-F","no"].join(","));
        continue;
      }
      outcome = {successful:true,data:{}};
      await assert.rejects(run(userId), {code:"unconfirmed"});
      outcome = {successful:true,log_id:"log_fixture",data:{id:"resource"}};
      const result = await run(userId);
      assert.equal(result.logId,"log_fixture");
      assert.equal(posts,before+2);
      const receipt = tool.confirmation ? executionState({toolName:tool.name,status:"completed"}) : "NA";
      if (tool.confirmation) writes++;
      const mapping = toolPermission(id,tool.name,["irrelevant"],tool.confirmation) === "unverified" ? "provider" : "scope";
      rows.push([id,tool.name,TOOL_SLUG_MAP[key],"link-F","reject-F","toggle-F",mapping,
        tool.confirmation?"NA":"transport-F",tool.confirmation?tool.risk+"-F":"none","empty-F","name-F",receipt,"transport-F","no"].join(","));
    }
  }
  assert.deepEqual([catalog.length,rows.length-1,writes,restricted,destructive],[32,152,10,36,13]);
  const file = new URL("../docs/security/connector-certification.csv",import.meta.url);
  const csv = rows.join("\n") + "\n";
  if (process.env.UPDATE_CONNECTOR_MATRIX === "1") await writeFile(file,csv);
  assert.equal(await readFile(file,"utf8"),csv);
});
