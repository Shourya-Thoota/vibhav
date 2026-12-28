process.env.COMPOSIO_API_KEY = "ck_test_fixture_only";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createUserSkill, updateUserSkill, setSkillsDbForTest } from "../src/skills/service.js";
import { skillView } from "../src/skills/format.js";

test("0065 preserves previous skill content only for the owner, with bounded history", async t => {
  const client = new PGlite();
  t.after(() => client.close());
  await client.exec('CREATE TABLE "user" (id text PRIMARY KEY, email text NOT NULL);');
  const journal = JSON.parse(await readFile("drizzle/meta/_journal.json", "utf8"));
  for (const { tag } of journal.entries) await client.exec(await readFile("drizzle/" + tag + ".sql", "utf8"));
  await client.exec("INSERT INTO \"user\" VALUES ('owner', 'a@example.org');");
  setSkillsDbForTest(drizzle(client));
  const item = await createUserSkill("owner", {name:"Style", instructions:"Use headings.", triggers:["Reports"], resources:[{ path:"notes.md", content:"text" }]});
  const edit = data => updateUserSkill("owner", item.id, data);
  await assert.rejects(edit({resources:[{path:"../x.js",content:"x"}]}), /unique text/);
  await assert.rejects(updateUserSkill("other", item.id, { name:"Mine" }), /unauthorized/);
  assert.deepEqual((await edit({ enabled:false })).revisions, []);
  for (let i=0; i<7; i++) await edit({version:String(i),source:"github"});
  const result = await edit({version:"7"});
  assert.equal(result.source, "manual");
  assert.equal(skillView(result).revisions, undefined);
  assert.equal(skillView(result).resources[0].content, undefined);
  assert.deepEqual(skillView(result,{withResourceText:true}).revisions.map(r=>r.version), ["6","5","4","3","2"]);
  assert.equal(result.revisions[0].resources[0].content, "text");
});

test("every listed account integration isolates permissions across users, aliases and disablement", async t => {
  const service = await import("../src/connectors/service.js");
  const { toolsForConnector } = await import("../src/connectors/tool-directory.js");
  const { TOOLKIT_METADATA } = await import("../src/connectors/composio-adapter.js");
  const client = new PGlite();
  t.after(() => client.close());
  await client.exec('CREATE TABLE "user" (id text PRIMARY KEY, email text NOT NULL);');
  const journal = JSON.parse(await readFile("drizzle/meta/_journal.json", "utf8"));
  for (const { tag } of journal.entries) await client.exec(await readFile("drizzle/" + tag + ".sql", "utf8"));
  service.setConnectorsDbForTest(drizzle(client));
  const all = Object.values(TOOLKIT_METADATA).filter(toolkit => toolkit.catalogVisible !== false);
  assert.ok(all.length >= 32);
  for (const {id, authType} of all) {
    const tools = toolsForConnector(id);
    assert.ok(tools.length, id);
    const owner = "test_" + id;
    if (authType === "system") {
      assert.equal(await service.setToolAccess(owner,id,tools[0].name,false), false);
      continue;
    }
    const accountId = "account_" + id;
    await service.connectUserConnector(owner,id,{accessToken:"fixture", metadata:{accountId}});
    assert.equal(await service.getConnectorAccountId(owner,id),accountId);
    assert.equal(await service.getConnectorAccountId("other",id),null);
    for (const tool of tools) {
      assert.ok(await service.setToolAccess(owner,id,tool.name,false),tool.name);
      assert.equal(await service.toolBlocked(owner,tool.name),true,tool.name);
      if (service.restrictedWrite(tool.name)) {
        assert.equal(await service.toolBlocked("other",tool.name),true);
        assert.equal(await service.setToolAccess(owner,id,tool.name,true),false);
        assert.equal(await service.toolBlocked(owner,tool.name),true);
        continue;
      }
      assert.equal(await service.toolBlocked("other",tool.name),false);
      await service.setToolAccess(owner,id,tool.name,true);
      assert.equal(await service.toolBlocked(owner,tool.name),false);
    }
    await service.setUserConnectorEnabled(owner,id,false);
    assert.equal(await service.getConnectorAccountId(owner,id),null);
    assert.equal(await service.isConnectorEnabled(owner,id),false);
  }
});
