// Scheduled cleanup of files no message holds (src/uploads/service.js cleanupUnattachedFiles, started from server.js). On the real
// migrations in PGlite: an upload never sent and a generated document whose reply was never saved go 24 hours after they were made, with
// their stored bytes; anything a message holds, anything younger, anything a reply still running has made, and every generated picture
// (kept in the person's images even when its reply was stopped) stays. A pass is safe to
// repeat and to run beside another: no row is claimed twice and no file is removed twice.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";

const { cleanupUnattachedFiles, startUnattachedFileCleanup, UNATTACHED_FILE_TTL_MS } = await import("../src/uploads/service.js");

const USER = "user-cleanup";
const HOUR = 60 * 60 * 1000;

async function createDatabase(t) {
  const client = new PGlite();
  t.after(() => client.close());
  await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
  return { client, db: drizzle(client) };
}

async function conversationWithReply(client) {
  const { rows: [c] } = await client.query(`INSERT INTO conversations (user_id, title, model) VALUES ($1, 'Chat', 'lumen') RETURNING id`, [USER]);
  const { rows: [m] } = await client.query(`INSERT INTO messages (conversation_id, role, content) VALUES ($1, 'assistant', 'Here it is') RETURNING id`, [c.id]);
  return { conversationId: c.id, messageId: m.id };
}

async function file(client, { ageMs, kind = "generated-file", conversationId = null, messageId = null } = {}) {
  const storedName = `${randomUUID()}.docx`;
  const { rows: [row] } = await client.query(
    `INSERT INTO attachments (user_id, conversation_id, message_id, original_name, stored_name, mime_type, kind, size_bytes, created_at)
     VALUES ($1, $2, $3, 'packet.docx', $4, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', $5, 10, $6) RETURNING id`,
    [USER, conversationId, messageId, storedName, kind, new Date(Date.now() - ageMs)],
  );
  return { id: row.id, storedName };
}

const remaining = async (client) => new Set((await client.query(`SELECT id FROM attachments`)).rows.map((r) => r.id));
const recorder = () => { const removed = []; return { removed, remove: async (rows) => { removed.push(...rows.map((r) => r.storedName)); return 0; } }; };

test("after 24 hours an unsent upload and an undelivered generated document go, with their bytes; delivered, younger files and pictures stay", async (t) => {
  const { client, db } = await createDatabase(t);
  const { conversationId, messageId } = await conversationWithReply(client);
  const staleUpload = await file(client, { ageMs: 25 * HOUR, kind: "document" });
  const staleGenerated = await file(client, { ageMs: 25 * HOUR, kind: "generated-file", conversationId });
  // A picture drawn for a reply that was stopped: no message holds it, and it stays in the person's images.
  const keptPicture = await file(client, { ageMs: 30 * 24 * HOUR, kind: "generated-image", conversationId });
  const delivered = await file(client, { ageMs: 90 * 24 * HOUR, kind: "generated-file", conversationId, messageId });
  const young = await file(client, { ageMs: 23 * HOUR, kind: "generated-file", conversationId });
  const { removed, remove } = recorder();

  assert.equal(await cleanupUnattachedFiles({ dbClient: db, remove }), 2);
  assert.deepEqual(new Set(removed), new Set([staleUpload.storedName, staleGenerated.storedName]), "exactly their stored bytes");
  assert.deepEqual(await remaining(client), new Set([delivered.id, young.id, keptPicture.id]), "the stopped reply's picture is still in the person's images");
  assert.equal(UNATTACHED_FILE_TTL_MS, 24 * HOUR);
});

test("a file a reply that is still running has made is kept until recovery links it; once that run has ended, it can go", async (t) => {
  const { client, db } = await createDatabase(t);
  const { conversationId } = await conversationWithReply(client);
  const inRun = await file(client, { ageMs: 25 * HOUR, conversationId });
  const other = await file(client, { ageMs: 25 * HOUR, conversationId });
  const { rows: [run] } = await client.query(
    `INSERT INTO chat_runs (id, user_id, instance_id, state, attachment_ids) VALUES ($1, $2, 'instance-a', 'running', $3::jsonb) RETURNING id`,
    [randomUUID(), USER, JSON.stringify([inRun.id])],
  );
  assert.equal(await cleanupUnattachedFiles({ dbClient: db, remove: recorder().remove }), 1);
  assert.deepEqual(await remaining(client), new Set([inRun.id]), "only the running reply's file is left");

  await client.query(`UPDATE chat_runs SET state = 'interrupted' WHERE id = $1`, [run.id]);
  assert.equal(await cleanupUnattachedFiles({ dbClient: db, remove: recorder().remove }), 1);
  assert.equal((await remaining(client)).size, 0);
  void other;
});

test("idempotent: a second pass removes nothing, and a file linked to a reply before the pass is never taken", async (t) => {
  const { client, db } = await createDatabase(t);
  const { conversationId, messageId } = await conversationWithReply(client);
  const linkedLate = await file(client, { ageMs: 26 * HOUR, conversationId });
  const orphan = await file(client, { ageMs: 26 * HOUR, conversationId });
  // The reply is saved (its file linked) after the file turned 24 hours old but before the pass: the pass re-checks and keeps it.
  await client.query(`UPDATE attachments SET message_id = $1 WHERE id = $2`, [messageId, linkedLate.id]);
  const first = recorder();
  assert.equal(await cleanupUnattachedFiles({ dbClient: db, remove: first.remove }), 1);
  assert.deepEqual(first.removed, [orphan.storedName]);
  const second = recorder();
  assert.equal(await cleanupUnattachedFiles({ dbClient: db, remove: second.remove }), 0);
  assert.deepEqual(second.removed, [], "nothing is removed twice");
  assert.deepEqual(await remaining(client), new Set([linkedLate.id]));
});

test("concurrent passes never claim the same row: every stale file is removed exactly once, across small batches", async (t) => {
  const { client, db } = await createDatabase(t);
  const { conversationId } = await conversationWithReply(client);
  const stale = [];
  for (let i = 0; i < 25; i += 1) stale.push(await file(client, { ageMs: (25 + i) * HOUR, conversationId }));
  const a = recorder(); const b = recorder();
  const [ra, rb] = await Promise.all([
    cleanupUnattachedFiles({ dbClient: db, remove: a.remove, batch: 4 }),
    cleanupUnattachedFiles({ dbClient: db, remove: b.remove, batch: 4 }),
  ]);
  assert.equal(ra + rb, 25);
  const all = [...a.removed, ...b.removed];
  assert.equal(new Set(all).size, all.length, "no file removed twice");
  assert.deepEqual(new Set(all), new Set(stale.map((s) => s.storedName)));
  assert.equal((await remaining(client)).size, 0);
});

test("a row deleted by another process between passes is simply not there: the pass removes only what it deleted", async (t) => {
  const { client, db } = await createDatabase(t);
  const gone = await file(client, { ageMs: 25 * HOUR, kind: "document" });
  await client.query(`DELETE FROM attachments WHERE id = $1`, [gone.id]);
  const { removed, remove } = recorder();
  assert.equal(await cleanupUnattachedFiles({ dbClient: db, remove }), 0);
  assert.deepEqual(removed, []);
});

test("the schedule runs a pass shortly after start and then on its interval, never two at once in one process, and stops", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let calls = 0; let release; const results = [];
  const run = () => { calls += 1; return new Promise((resolve) => { release = () => resolve(2); }); };
  const stop = startUnattachedFileCleanup({ firstDelayMs: 1000, intervalMs: 5000, run, onRemoved: (n) => results.push(n) });
  t.mock.timers.tick(999); assert.equal(calls, 0, "not before the first delay");
  t.mock.timers.tick(1); assert.equal(calls, 1, "the first pass");
  t.mock.timers.tick(5000); assert.equal(calls, 1, "a pass still running is not started again");
  release(); await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(results, [2], "what it removed is reported");
  t.mock.timers.tick(5000); assert.equal(calls, 2, "the next interval runs again");
  release(); await new Promise((resolve) => setImmediate(resolve));
  stop();
  t.mock.timers.tick(20000); assert.equal(calls, 2, "stopped");
});

test("server start schedules the pass", async () => {
  const server = await readFile(new URL("../src/server.js", import.meta.url), "utf8");
  assert.match(server, /startUnattachedFileCleanup\(\{/);
});
