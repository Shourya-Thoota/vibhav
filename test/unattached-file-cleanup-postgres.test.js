// The unattached-file cleanup (src/uploads/service.js cleanupUnattachedFiles) against a real PostgreSQL server with separate connections.
// The in-process tests run on a single-connection embedded database, which serialises everything; this file shows the row locks hold
// across connections: passes running at once never claim the same row, and a row a reply is linking at that moment is skipped and kept.
// Needs TEST_DATABASE_URL (a loopback database whose name contains "test" or "isolated"), like the other *-postgres files, and fails in CI
// when that is missing.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";

const { drizzle } = await import("drizzle-orm/node-postgres");
const { cleanupUnattachedFiles } = await import("../src/uploads/service.js");

const url = process.env.TEST_DATABASE_URL;
const HOUR = 60 * 60 * 1000;

function assertIsolated(value) {
  const parsed = new URL(value);
  const loopback = ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname);
  const marked = /test|isolated/i.test(parsed.pathname);
  if (!loopback || !marked) throw new Error(`Safety Guard Abort: TEST_DATABASE_URL must be a loopback database with 'test' or 'isolated' in its name (got ${parsed.hostname}${parsed.pathname}).`);
}

test("cleanup passes on separate PostgreSQL connections claim each row once and skip a row a reply is linking", async (t) => {
  if (!url) {
    if (process.env.CI) throw new Error("CI failure: TEST_DATABASE_URL must be set to verify the cleanup against real PostgreSQL.");
    t.skip("TEST_DATABASE_URL is not set; this file only means something against a real PostgreSQL server with several connections.");
    return;
  }
  assertIsolated(url);
  const pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 3000 });
  const db = drizzle(pool);
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  await migrate(db, { migrationsFolder: "./drizzle" });

  const user = `cleanup_user_${Date.now()}`;
  t.after(async () => {
    await pool.query(`DELETE FROM conversations WHERE user_id = $1`, [user]);
    await pool.query(`DELETE FROM attachments WHERE user_id = $1`, [user]);
    await pool.end();
  });
  const { rows: [c] } = await pool.query(`INSERT INTO conversations (user_id, title, model) VALUES ($1, 'Chat', 'lumen') RETURNING id`, [user]);
  const { rows: [m] } = await pool.query(`INSERT INTO messages (conversation_id, role, content) VALUES ($1, 'assistant', 'Here it is') RETURNING id`, [c.id]);
  const insert = async (ageMs) => (await pool.query(
    `INSERT INTO attachments (user_id, conversation_id, original_name, stored_name, mime_type, kind, size_bytes, created_at)
     VALUES ($1, $2, 'packet.docx', $3, 'application/octet-stream', 'generated-file', 10, $4) RETURNING id, stored_name`,
    [user, c.id, `${randomUUID()}.docx`, new Date(Date.now() - ageMs)],
  )).rows[0];
  const stale = []; for (let i = 0; i < 40; i += 1) stale.push(await insert((25 + i) * HOUR));
  const beingLinked = await insert(30 * HOUR);

  // A reply is saving: its transaction holds the row while the passes run, then links it to the message and commits.
  const linker = await pool.connect();
  await linker.query("BEGIN");
  await linker.query(`SELECT id FROM attachments WHERE id = $1 FOR UPDATE`, [beingLinked.id]);

  const removed = [];
  const remove = async (rows) => { removed.push(...rows.map((r) => r.storedName)); return 0; };
  const counts = await Promise.all(Array.from({ length: 6 }, () => cleanupUnattachedFiles({ dbClient: db, remove, batch: 5 })));

  await linker.query(`UPDATE attachments SET message_id = $1 WHERE id = $2`, [m.id, beingLinked.id]);
  await linker.query("COMMIT");
  linker.release();

  assert.equal(counts.reduce((a, b) => a + b, 0), stale.length, "every stale row removed, once");
  assert.equal(new Set(removed).size, removed.length, "no file removed twice");
  assert.deepEqual(new Set(removed), new Set(stale.map((s) => s.stored_name)));
  const { rows: left } = await pool.query(`SELECT id, message_id FROM attachments WHERE user_id = $1`, [user]);
  assert.deepEqual(left, [{ id: beingLinked.id, message_id: m.id }], "the file the reply linked is kept, linked");
  // A later pass leaves it alone: it belongs to a message now.
  assert.equal(await cleanupUnattachedFiles({ dbClient: db, remove }), 0);
});

// The two tests below put the passes in the states that the test above only reaches now and then, so they give the same answer every time.
// Each has its own user, 40 stale files, and files a pass must never take.
async function staged(t) {
  if (!url) {
    if (process.env.CI) throw new Error("CI failure: TEST_DATABASE_URL must be set to verify the cleanup against real PostgreSQL.");
    t.skip("TEST_DATABASE_URL is not set; this file only means something against a real PostgreSQL server with several connections.");
    return null;
  }
  assertIsolated(url);
  const pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 3000 });
  const db = drizzle(pool);
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  await migrate(db, { migrationsFolder: "./drizzle" });
  const user = `cleanup_user_${randomUUID()}`;
  const holder = await pool.connect();
  const undo = []; // what a test adds to the database, undone before the pool closes
  t.after(async () => {
    for (const step of undo) await step();
    await holder.query("ROLLBACK");
    holder.release();
    await pool.query(`DELETE FROM conversations WHERE user_id = $1`, [user]);
    await pool.query(`DELETE FROM attachments WHERE user_id = $1`, [user]);
    await pool.end();
  });
  const { rows: [c] } = await pool.query(`INSERT INTO conversations (user_id, title, model) VALUES ($1, 'Chat', 'lumen') RETURNING id`, [user]);
  const { rows: [m] } = await pool.query(`INSERT INTO messages (conversation_id, role, content) VALUES ($1, 'assistant', 'Here it is') RETURNING id`, [c.id]);
  const insert = async (ageMs, { kind = "generated-file", messageId = null } = {}) => (await pool.query(
    `INSERT INTO attachments (user_id, conversation_id, message_id, original_name, stored_name, mime_type, kind, size_bytes, created_at)
     VALUES ($1, $2, $3, 'packet.docx', $4, 'application/octet-stream', $5, 10, $6) RETURNING id, stored_name`,
    [user, c.id, messageId, `${randomUUID()}.docx`, kind, new Date(Date.now() - ageMs)],
  )).rows[0];
  // Youngest first: stale[0] is 25 hours old.
  const stale = []; for (let i = 0; i < 40; i += 1) stale.push(await insert((25 + i) * HOUR));
  const kept = [await insert(1 * HOUR), await insert(23 * HOUR), await insert(90 * 24 * HOUR, { messageId: m.id }), await insert(90 * 24 * HOUR, { kind: "generated-image" })];
  const hold = async (rows) => {
    await holder.query("BEGIN");
    await holder.query(`SELECT id FROM attachments WHERE id = ANY($1) FOR UPDATE`, [rows.map((row) => row.id)]);
  };
  const batches = [];
  return {
    pool, db, holder, stale, hold, undo,
    record: (rows) => { batches.push(rows.map((row) => row.storedName)); return 0; },
    check: async () => {
      const removed = batches.flat();
      assert.equal(removed.length, stale.length, "every stale file removed");
      assert.equal(new Set(removed).size, removed.length, "no file removed twice");
      assert.deepEqual(new Set(removed), new Set(stale.map((row) => row.stored_name)), "exactly the stale files");
      assert.ok(batches.every((batch) => batch.length <= 5), `no claim takes more than its limit of 5 (${batches.map((batch) => batch.length).join(", ")})`);
      const { rows: left } = await pool.query(`SELECT id FROM attachments WHERE user_id = $1`, [user]);
      assert.deepEqual(new Set(left.map((row) => row.id)), new Set(kept.map((row) => row.id)), "the fresh files, the delivered file and the picture are kept");
    },
  };
}

test("a short batch does not end the pass: six passes meet 38 held rows, the rows come free, and all 40 go exactly once", async (t) => {
  const s = await staged(t);
  if (!s) return;
  await s.hold(s.stale.slice(2));
  // The rows come free only once all six passes have made their first claim, so the two free rows were a short batch for whoever took them.
  let claims = 0; let allClaimed;
  const released = new Promise((resolve) => { allClaimed = resolve; }).then(() => s.holder.query("COMMIT"));
  const dbClient = { execute: async (query) => { const result = await s.db.execute(query); claims += 1; if (claims === 6) allClaimed(); return result; } };
  const remove = async (rows) => { s.record(rows); await released; return 0; };
  const counts = await Promise.all(Array.from({ length: 6 }, () => cleanupUnattachedFiles({ dbClient, remove, batch: 5 })));

  assert.equal(counts.reduce((a, b) => a + b, 0), s.stale.length, "every stale row removed, once");
  await s.check();
  // At most 40 claims that took a row and one empty claim for each pass: nobody polled while the rows were held.
  assert.ok(claims <= s.stale.length + 6, `no busy loop (${claims} claims)`);
});

test("one claim keeps to its limit when held rows come free while it runs, and a pass does not wait for rows that stay held", async (t) => {
  const s = await staged(t);
  if (!s) return;
  // Deleting the first file waits for a lock this test holds, so the other rows come free in the middle of the statement.
  const key = 1_000_000 + Math.floor(Math.random() * 1_000_000);
  const name = `cleanup_pause_${key}`;
  await s.pool.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(${key}); RETURN OLD; END $$`);
  await s.pool.query(`CREATE TRIGGER ${name} BEFORE DELETE ON attachments FOR EACH ROW WHEN (OLD.id = '${s.stale[0].id}') EXECUTE FUNCTION ${name}()`);
  const gate = await s.pool.connect();
  s.undo.push(async () => {
    await gate.query(`SELECT pg_advisory_unlock_all()`);
    gate.release();
    await s.holder.query("ROLLBACK");
    await pass?.catch(() => {});
    await s.pool.query(`DROP TRIGGER ${name} ON attachments`);
    await s.pool.query(`DROP FUNCTION ${name}()`);
  });
  let pass;
  await gate.query(`SELECT pg_advisory_lock(${key})`);
  await s.hold(s.stale.slice(5));

  pass = cleanupUnattachedFiles({ dbClient: s.db, remove: s.record, batch: 5 });
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { rows: [{ waiting }] } = await s.pool.query(`SELECT count(*)::int AS waiting FROM pg_locks WHERE locktype = 'advisory' AND objid = ${key} AND NOT granted`);
    if (waiting) break;
    assert.ok(Date.now() < deadline, "the claim reached the first file");
  }
  // A second pass finds every stale row held. It makes one claim and ends while they still are.
  let claims = 0;
  const counted = { execute: (query) => { claims += 1; return s.db.execute(query); } };
  assert.equal(await cleanupUnattachedFiles({ dbClient: counted, remove: s.record, batch: 5 }), 0);
  assert.equal(claims, 1, "held rows are left alone, not polled");

  await s.holder.query("COMMIT");
  await gate.query(`SELECT pg_advisory_unlock(${key})`);
  assert.equal(await pass, s.stale.length, "the pass goes on to the rows that came free");
  await s.check();
});
