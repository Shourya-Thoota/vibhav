import test, { mock } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

// Build's version saves under real concurrency (2026-11-23): independent PostgreSQL connections, the conversation row lock that serialises saves
// across application instances, the stale-version check, and the unique (project, number) index. test/build-reliability.test.js proves the
// logic on PGlite, which has one connection and so cannot overlap two transactions; this proves it holds when requests truly overlap.
// It runs only against an isolated local test database (the same safety rules as document-credits-postgres.test.js). test/setup-env.js points
// every test's DATABASE_URL at an unreachable placeholder, so the service is given the isolated pool explicitly below, and only after the
// loopback-and-name guard has passed. Without TEST_DATABASE_URL nothing is connected and the test skips.

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";

const { drizzle } = await import("drizzle-orm/node-postgres");
const { migrate } = await import("drizzle-orm/node-postgres/migrator");
const { eq, inArray } = await import("drizzle-orm");
const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

function validateIsolatedTestDatabaseUrl(url) {
  const parsed = new URL(url);
  const isLoopback = ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname);
  const named = parsed.pathname.toLowerCase().includes("test") || parsed.pathname.toLowerCase().includes("isolated");
  if (!isLoopback || !named) throw new Error(`Safety Guard Abort: TEST_DATABASE_URL must be a local isolated database with 'test' or 'isolated' in its name. Target was ${parsed.hostname}${parsed.pathname}`);
}

// Real, independent connections (up to 12 at once) for the code under test, registered before the service is imported.
let pool = null;
if (testDatabaseUrl) {
  validateIsolatedTestDatabaseUrl(testDatabaseUrl);
  pool = new Pool({ connectionString: testDatabaseUrl, max: 12, connectionTimeoutMillis: 3000 });
  mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db: drizzle(pool), pool } });
}
const schema = await import("../src/db/schema.js");
const { saveRevision } = await import("../src/build/projects.js");

test("Build version saves hold under real multi-connection concurrency", async (t) => {
  if (!testDatabaseUrl) {
    if (process.env.CI) throw new Error("CI Concurrency Race Failure: TEST_DATABASE_URL must be provided in CI to verify Build save races on real PostgreSQL.");
    t.skip("TEST_DATABASE_URL is not set, so the live PostgreSQL races are skipped here. The same logic runs on PGlite in test/build-reliability.test.js.");
    return;
  }
  try { assert.equal((await pool.query("SELECT 1 AS alive")).rows[0].alive, 1); }
  catch (error) { await pool.end(); throw new Error(`TEST_DATABASE_URL was supplied but the database could not be reached: ${error.message}`); }
  const sharedDb = drizzle(pool);
  await migrate(sharedDb, { migrationsFolder: "./drizzle" });
  await pool.query(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);

  const stamp = Date.now();
  const userId = `u_build_save_${stamp}`;
  const conversationIds = [];
  await pool.query(`INSERT INTO "user" (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING;`, [userId, `${userId}@example.com`]);

  async function newBuild() {
    const [row] = await sharedDb.insert(schema.conversations).values({ userId, title: "Build race", model: "tecton", mode: "build" }).returning({ id: schema.conversations.id });
    conversationIds.push(row.id);
    return row.id;
  }
  const files = (text) => [{ path: "index.html", content: text, bytes: Buffer.byteLength(text), type: "text/html" }];
  const save = (conversationId, text, extra = {}) => saveRevision({ userId, conversationId, kind: "web", entry: "index.html", files: files(text), totalBytes: Buffer.byteLength(text), ...extra })
    .then((value) => ({ ok: true, value }), (error) => ({ ok: false, error }));
  const projectOf = async (conversationId) => (await sharedDb.select().from(schema.buildProjects).where(eq(schema.buildProjects.conversationId, conversationId)))[0];
  const numbersOf = async (projectId) => (await sharedDb.select({ number: schema.buildRevisions.number }).from(schema.buildRevisions).where(eq(schema.buildRevisions.projectId, projectId))).map((row) => row.number).sort((a, b) => a - b);

  t.after(async () => {
    try {
      if (conversationIds.length) {
        const projects = await sharedDb.select({ id: schema.buildProjects.id }).from(schema.buildProjects).where(inArray(schema.buildProjects.conversationId, conversationIds));
        if (projects.length) await sharedDb.delete(schema.buildRevisions).where(inArray(schema.buildRevisions.projectId, projects.map((row) => row.id)));
        await sharedDb.delete(schema.buildProjects).where(inArray(schema.buildProjects.conversationId, conversationIds));
        await sharedDb.delete(schema.conversations).where(inArray(schema.conversations.id, conversationIds));
      }
      await pool.query(`DELETE FROM "user" WHERE id = $1;`, [userId]);
    } finally {
      await pool.end().catch(() => {});
    }
  });

  await t.test("eight first saves of one new project at once: exactly one becomes version 1, the other seven are refused as stale", async () => {
    const conversationId = await newBuild();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => save(conversationId, `<p>first ${i}</p>`, { baseRevision: 0 })));
    assert.equal(results.filter((r) => r.ok).length, 1, "one winner");
    for (const r of results.filter((x) => !x.ok)) assert.equal(r.error.code, "build_stale", "every other save is a clean stale refusal, never a unique-index error");
    const project = await projectOf(conversationId);
    assert.equal(project.currentRevision, 1);
    assert.deepEqual(await numbersOf(project.id), [1]);
  });

  await t.test("eight edits from the same version at once: exactly one wins, and the version numbers stay one run with no gap or repeat", async () => {
    const conversationId = await newBuild();
    assert.ok((await save(conversationId, "<p>v1</p>", { baseRevision: 0 })).ok);
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => save(conversationId, `<p>edit ${i}</p>`, { baseRevision: 1 })));
    assert.equal(results.filter((r) => r.ok).length, 1);
    for (const r of results.filter((x) => !x.ok)) assert.equal(r.error.code, "build_stale");
    const project = await projectOf(conversationId);
    assert.equal(project.currentRevision, 2);
    assert.deepEqual(await numbersOf(project.id), [1, 2]);
  });

  await t.test("restores and other saves with no base version, ten at once: every one succeeds, each with its own consecutive number", async () => {
    const conversationId = await newBuild();
    assert.ok((await save(conversationId, "<p>v1</p>", { baseRevision: 0 })).ok);
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => save(conversationId, `<p>restore ${i}</p>`)));
    assert.equal(results.filter((r) => r.ok).length, 10, JSON.stringify(results.filter((r) => !r.ok).map((r) => r.error?.message)));
    assert.deepEqual(results.map((r) => r.value.revision).sort((a, b) => a - b), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const project = await projectOf(conversationId);
    assert.equal(project.currentRevision, 11);
    // Only the newest ARTIFACT_LIMITS.keepRevisions (20) are kept; eleven are all kept, and the current version is the highest number.
    assert.deepEqual(await numbersOf(project.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  await t.test("a save that fails inside its transaction releases the row lock: the next save is not blocked, and nothing partial is left", async () => {
    const conversationId = await newBuild();
    assert.ok((await save(conversationId, "<p>v1</p>", { baseRevision: 0 })).ok);
    // The storage check runs after the lock is taken, so this fails while holding it.
    const failed = await save(conversationId, "<p>too big for this allowance</p>", { baseRevision: 1, accountBytes: 1 });
    assert.equal(failed.ok, false);
    assert.equal(failed.error.code, "storage-limit");
    const next = await Promise.race([save(conversationId, "<p>after the failure</p>", { baseRevision: 1 }), new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000))]);
    assert.ok(!next.timedOut, "the next save was not left waiting on a lock");
    assert.ok(next.ok, "and it succeeds from the same version");
    const project = await projectOf(conversationId);
    assert.equal(project.currentRevision, 2, "the failed save left no version behind");
    assert.deepEqual(await numbersOf(project.id), [1, 2]);
  });

  await t.test("saves for different builds do not wait on each other", async () => {
    const [a, b, c] = [await newBuild(), await newBuild(), await newBuild()];
    const results = await Promise.all([a, b, c].map((id) => save(id, "<p>parallel</p>", { baseRevision: 0 })));
    assert.deepEqual(results.map((r) => r.ok), [true, true, true]);
  });

  // ---- The final reply is written in the save's own transaction (replyFor, 2026-11-23) ---------------------------------------------------
  const PLACEHOLDER = "Saving the project…";
  const newReply = async (conversationId) => (await sharedDb.insert(schema.messages).values({ conversationId, role: "assistant", content: PLACEHOLDER }).returning({ id: schema.messages.id }))[0].id;
  const contentOf = async (messageId) => (await sharedDb.select({ content: schema.messages.content }).from(schema.messages).where(eq(schema.messages.id, messageId)))[0].content;

  await t.test("replyFor: a successful save commits the version and its final message together", async () => {
    const conversationId = await newBuild();
    const messageId = await newReply(conversationId);
    const result = await save(conversationId, "<p>v1</p>", { baseRevision: 0, messageId, replyFor: (n) => `Project saved as version ${n}.` });
    assert.ok(result.ok, String(result.error?.message));
    assert.equal(result.value.revision, 1);
    assert.equal(await contentOf(messageId), "Project saved as version 1.", "the message carries the final reply");
    const project = await projectOf(conversationId);
    assert.equal(project.currentRevision, 1);
    assert.deepEqual(await numbersOf(project.id), [1]);
  });

  await t.test("replyFor: a real failure writing the final message rolls back the revision and the project pointer, and releases the lock", async () => {
    // A first save that fails: not even the project row is left behind.
    const fresh = await newBuild();
    const freshMessage = await newReply(fresh);
    const firstFail = await save(fresh, "<p>v1</p>", { baseRevision: 0, messageId: freshMessage, replyFor: () => null });
    assert.equal(firstFail.ok, false);
    assert.equal(firstFail.error.code ?? firstFail.error.cause?.code, "23502", "PostgreSQL refused the write (content is NOT NULL)");
    assert.equal(await projectOf(fresh), undefined, "no project row");
    assert.equal(await contentOf(freshMessage), PLACEHOLDER, "the message is as it was");

    // An edit that fails: the version and the pointer stay where they were.
    const conversationId = await newBuild();
    const firstMessage = await newReply(conversationId);
    assert.ok((await save(conversationId, "<p>v1</p>", { baseRevision: 0, messageId: firstMessage, replyFor: (n) => `Project saved as version ${n}.` })).ok);
    const editMessage = await newReply(conversationId);
    const failed = await save(conversationId, "<p>v2</p>", { baseRevision: 1, messageId: editMessage, replyFor: () => null });
    assert.equal(failed.ok, false);
    const project = await projectOf(conversationId);
    assert.equal(project.currentRevision, 1, "the project pointer did not move");
    assert.deepEqual(await numbersOf(project.id), [1], "no version 2 row");
    assert.equal(await contentOf(editMessage), PLACEHOLDER);
    assert.equal(await contentOf(firstMessage), "Project saved as version 1.", "the earlier reply is untouched");

    // The lock was released with the rollback: the next save from the same version is not left waiting, and succeeds.
    const next = await Promise.race([
      save(conversationId, "<p>v2</p>", { baseRevision: 1, messageId: editMessage, replyFor: (n) => `Project saved as version ${n}.` }),
      new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000)),
    ]);
    assert.ok(!next.timedOut, "not blocked by the failed transaction");
    assert.ok(next.ok, String(next.error?.message));
    assert.equal(await contentOf(editMessage), "Project saved as version 2.");
    assert.deepEqual(await numbersOf(project.id), [1, 2]);
  });

  await t.test("replyFor with concurrent edits: exactly one wins, and only the winner's message gets a final reply", async () => {
    const conversationId = await newBuild();
    assert.ok((await save(conversationId, "<p>v1</p>", { baseRevision: 0 })).ok);
    const messageIds = [];
    for (let i = 0; i < 8; i += 1) messageIds.push(await newReply(conversationId));
    const results = await Promise.all(messageIds.map((messageId, i) => save(conversationId, `<p>edit ${i}</p>`, { baseRevision: 1, messageId, replyFor: (n) => `Edit ${i} saved as version ${n}.` })));
    const winners = results.map((r, i) => (r.ok ? i : -1)).filter((i) => i >= 0);
    assert.equal(winners.length, 1, "one winner");
    for (const r of results.filter((x) => !x.ok)) assert.equal(r.error.code, "build_stale");
    const contents = await Promise.all(messageIds.map(contentOf));
    assert.equal(contents[winners[0]], `Edit ${winners[0]} saved as version 2.`);
    assert.deepEqual(contents.filter((c, i) => i !== winners[0]), Array(7).fill(PLACEHOLDER), "the refused saves wrote no reply");
    assert.deepEqual(await numbersOf((await projectOf(conversationId)).id), [1, 2]);
  });
});
