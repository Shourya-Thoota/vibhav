import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { ledgerQuery } from "../scripts/extension-ledger.mjs";

test("0065 preflight detects missing, extra, duplicate, reordered and malformed migrations", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations (id serial primary key, created_at bigint, hash text)");
  const rows = readMigrationFiles({migrationsFolder:"./drizzle"});
  const boundary = rows.findIndex(m => m.folderMillis === 1795996800000);
  assert.ok(boundary > 0);
  const insert = m => db.query("INSERT INTO drizzle.__drizzle_migrations(created_at,hash) VALUES ($1,$2)",[m.folderMillis,m.hash]);
  const check = async stage => (await db.query(ledgerQuery(stage))).rows[0];
  const clean = {missing:0,unexpected:0,duplicated_rows:0,out_of_order:0,columns_ok:true};
  for (const m of rows.slice(0,boundary)) await insert(m);
  assert.deepEqual(await check("before"),clean);
  assert.equal((await check("after")).missing,1);
  await insert(rows[boundary]);
  assert.equal((await check("before")).unexpected,1);
  assert.equal((await check("after")).columns_ok,false);
  await db.exec("CREATE TABLE user_connectors (id int); CREATE TABLE user_skills (id int)");
  for (const sql of rows[boundary].sql) await db.exec(sql);
  assert.deepEqual(await check("after"),clean);
  await db.exec("BEGIN");
  const settings = rows[boundary+1];
  assert.equal(settings.folderMillis,1796083200000);
  await insert(settings);
  assert.equal((await check("current")).columns_ok,false);
  for(const sql of settings.sql) await db.exec(sql);
  // 0068 updates the pricing post's stored text; this partial schema stands in for the blog table it touches.
  await db.exec("CREATE TABLE blog_posts (slug text, content text)");
  // 0071 links saved Study sets and materials to these earlier tables by UUID.
  await db.exec("CREATE TABLE conversations (id uuid PRIMARY KEY); CREATE TABLE attachments (id uuid PRIMARY KEY)");
  // "current" is every migration in the repository, so the ones added after 0066 (0067 onward) are applied too.
  for (const later of rows.slice(boundary+2)) { await insert(later); for (const sql of later.sql) await db.exec(sql); }
  assert.deepEqual(await check("current"),clean);
  assert.equal((await check("after")).columns_ok,false);
  await db.exec("ROLLBACK");
  await db.exec("ALTER TABLE user_skills ALTER COLUMN revisions DROP DEFAULT");
  assert.equal((await check("after")).columns_ok,false);
  await db.query("UPDATE drizzle.__drizzle_migrations SET id=-1 WHERE created_at=$1",[rows[boundary].folderMillis]);
  assert.equal((await check("after")).out_of_order,1);
  await insert(rows[0]);
  assert.equal((await check("after")).duplicated_rows,2);
  await db.exec("UPDATE drizzle.__drizzle_migrations SET hash='changed' WHERE id=2");
  assert.equal((await check("after")).missing,1);
  assert.equal((await check("after")).unexpected,1);
});

// CI runs this immediately after Drizzle in the existing isolated PostgreSQL job.
if (process.env.VERIFY_EXTENSION_LEDGER === "1") {
  test("isolated PostgreSQL ledger and extension defaults match the journal", async t => {
    const target = new URL(process.env.TEST_DATABASE_URL);
    assert.equal(target.protocol,"postgresql:");
    assert.equal(target.hostname,"127.0.0.1");
    assert.equal(target.pathname,"/vibhavgpt_isolated_test");
    assert.equal(target.search,"");
    const { default: pg } = await import("pg");
    const client = new pg.Client({connectionString:target.href,connectionTimeoutMillis:5000});
    await client.connect();
    t.after(() => client.end());
    await client.query("BEGIN READ ONLY");
    const result = (await client.query(ledgerQuery("current"))).rows[0];
    await client.query("ROLLBACK");
    assert.deepEqual(result,{missing:"0",unexpected:"0",duplicated_rows:"0",out_of_order:"0",columns_ok:true});
  });
}

test("0064 data survives 0065 and 0066, failed upgrade and legacy app writes", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const migrations = readMigrationFiles({ migrationsFolder:"drizzle" });
  const boundary = migrations.findIndex(row => row.folderMillis === 1795996800000);
  assert.ok(boundary > 0);
  await db.exec('CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations (id serial primary key,created_at bigint,hash text); CREATE TABLE "user" (id text primary key,email text)');
  const migrate = async m => {
    for (const statement of m.sql) await db.exec(statement);
    await db.query("INSERT INTO drizzle.__drizzle_migrations(created_at,hash) VALUES($1,$2)",[m.folderMillis,m.hash]);
  };
  const clean = async stage => assert.deepEqual((await db.query(ledgerQuery(stage))).rows[0],
    {missing:0,unexpected:0,duplicated_rows:0,out_of_order:0,columns_ok:true});
  for (const m of migrations.slice(0,boundary)) await migrate(m);
  await clean("before");
  await db.exec(`INSERT INTO user_connectors(user_id,provider,status) VALUES ('fixture','notion','connected');
    INSERT INTO user_skills(user_id,name,instructions) VALUES ('fixture','Sample','Original')`);
  await migrate(migrations[boundary]);
  await clean("after");
  // "current" is every migration in the repository: 0066 and anything added after it.
  const throughCurrent = async () => { for (const m of migrations.slice(boundary+1)) await migrate(m); };
  await db.exec("BEGIN");
  await throughCurrent();
  await clean("current");
  await db.exec("ROLLBACK");
  await clean("after");
  await throughCurrent();
  await clean("current");
  const inspect = async () => (await db.query("SELECT instructions,settings,revisions,blocked_tools FROM user_skills CROSS JOIN user_connectors")).rows[0];
  assert.deepEqual(await inspect(),{instructions:"Original",settings:{},revisions:[],blocked_tools:[]});
  await db.exec(`UPDATE user_connectors SET blocked_tools='["notion_search"]';
    UPDATE user_skills SET settings='{"automatic":false,"references":false}', revisions='[{"version":"1"}]';
    UPDATE user_connectors SET status='disconnected';
    UPDATE user_skills SET instructions='Legacy edit'`);
  assert.deepEqual(await inspect(),{instructions:"Legacy edit",settings:{automatic:false,references:false},revisions:[{version:"1"}],blocked_tools:["notion_search"]});
  await clean("current");
});
