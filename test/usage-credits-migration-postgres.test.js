import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";

// The usage credits migration (drizzle/0056) on real PostgreSQL 16, in CI's isolated, throwaway service database: the deploy's own
// migration runner applies it, running the runner again changes nothing, balances carry over 1:1 (218 stays 218), the sum of all
// balances is unchanged, and the down file reverses it and the up file re-applies it. The PGlite suite (usage-credits-migration.test.js)
// runs the same accounting everywhere; this proves it on the database the deploy uses. Same safety rules as the other *-postgres tests:
// only a loopback database with "test" or "isolated" in its name, and without TEST_DATABASE_URL nothing is connected and the test skips.

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
const { drizzle } = await import("drizzle-orm/node-postgres");
const { migrate } = await import("drizzle-orm/node-postgres/migrator");
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

function validateIsolatedTestDatabaseUrl(url) {
  const parsed = new URL(url);
  const isLoopback = ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname);
  const named = parsed.pathname.toLowerCase().includes("test") || parsed.pathname.toLowerCase().includes("isolated");
  if (!isLoopback || !named) throw new Error(`Safety Guard Abort: TEST_DATABASE_URL must be a local isolated database with 'test' or 'isolated' in its name. Target was ${parsed.hostname}${parsed.pathname}`);
}

const UP = await readFile(new URL("../drizzle/0056_usage_credit_balances.sql", import.meta.url), "utf8");
const DOWN = await readFile(new URL("../drizzle/down/0056_usage_credit_balances.down.sql", import.meta.url), "utf8");

test("usage credits migration on real PostgreSQL: runner idempotent, 1:1 balances, sum invariant, down and up again", async (t) => {
  if (!testDatabaseUrl) {
    if (process.env.CI) throw new Error("CI: TEST_DATABASE_URL must be provided to verify the usage credits migration on real PostgreSQL.");
    t.skip("TEST_DATABASE_URL is not set, so the real-PostgreSQL migration check is skipped here. The same checks run on PGlite in test/usage-credits-migration.test.js.");
    return;
  }
  validateIsolatedTestDatabaseUrl(testDatabaseUrl);
  const pool = new pg.Pool({ connectionString: testDatabaseUrl, max: 2, connectionTimeoutMillis: 3000 });
  const stamp = Date.now();
  const owner = `uc_owner_${stamp}`;
  const other = `uc_other_${stamp}`;
  const mine = [owner, other];
  try {
    const db = drizzle(pool);
    await migrate(db, { migrationsFolder: "./drizzle" });
    const applied = async () => Number((await pool.query(`SELECT COUNT(*) AS n FROM drizzle.__drizzle_migrations`)).rows[0].n);
    const appliedOnce = await applied();
    await migrate(db, { migrationsFolder: "./drizzle" });
    assert.equal(await applied(), appliedOnce, "running the deploy's migration runner twice applies nothing new");

    const view = async () => (await pool.query(`SELECT 1 FROM information_schema.views WHERE table_name = 'usage_credit_balances'`)).rows.length === 1;
    assert.equal(await view(), true, "the runner created the view");

    for (const [userId, credits, kind, ref] of [
      [owner, 20, "stripe_purchase", `stripe_checkout:cs_test_${owner}_1`],
      [owner, 200, "stripe_purchase", `stripe_checkout:cs_test_${owner}_2`],
      [owner, -2, "document_reservation", null],
      [other, 75, "stripe_purchase", `stripe_checkout:cs_test_${other}`],
    ]) await pool.query(`INSERT INTO credit_ledger (user_id, credits, kind, external_reference) VALUES ($1, $2, $3, $4)`, [userId, credits, kind, ref]);

    const ledger = async () => Object.fromEntries((await pool.query(`SELECT user_id, SUM(credits)::int AS b FROM credit_ledger WHERE user_id = ANY($1) GROUP BY user_id`, [mine])).rows.map((r) => [r.user_id, r.b]));
    const viewed = async () => Object.fromEntries((await pool.query(`SELECT user_id, balance::int AS b FROM usage_credit_balances WHERE user_id = ANY($1)`, [mine])).rows.map((r) => [r.user_id, r.b]));
    const sums = async () => (await pool.query(`SELECT (SELECT COALESCE(SUM(credits), 0) FROM credit_ledger)::bigint AS ledger, (SELECT COALESCE(SUM(balance), 0) FROM usage_credit_balances)::bigint AS view`)).rows[0];
    const fingerprint = async () => JSON.stringify((await pool.query(`SELECT id, credits, kind, external_reference FROM credit_ledger WHERE user_id = ANY($1) ORDER BY id`, [mine])).rows);

    const before = await ledger();
    const print = await fingerprint();
    assert.equal(before[owner], 218);
    assert.deepEqual(await viewed(), before, "1:1: each usage credit balance is the old balance");
    let s = await sums();
    assert.equal(String(s.view), String(s.ledger), "invariant: the sum of all balances is the same under both names");

    await pool.query(DOWN);
    assert.equal(await view(), false, "down removes the view");
    assert.deepEqual(await ledger(), before, "down leaves every balance");
    assert.equal(await fingerprint(), print);

    await pool.query(UP);
    await pool.query(UP);
    assert.equal(await view(), true, "up applies again, twice, safely");
    assert.deepEqual(await viewed(), before);
    assert.equal((await viewed())[owner], 218, "218 after up, down, up, up");
    s = await sums();
    assert.equal(String(s.view), String(s.ledger));
    assert.equal(await fingerprint(), print, "no ledger row was changed at any step");
  } finally {
    await pool.query(`DELETE FROM credit_ledger WHERE user_id = ANY($1)`, [mine]).catch(() => {});
    await pool.end();
  }
});
