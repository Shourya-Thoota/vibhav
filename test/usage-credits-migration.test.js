// The usage credits migration (drizzle/0056) on a throwaway in-memory PostgreSQL (PGlite): every purchased balance carries over 1:1
// (an account holding 218 still holds 218), no credit is created or lost (the sum of all balances is the same before and after), the
// migration can be reversed (drizzle/down/0056) and applied again, running it twice changes nothing, and the ledger itself is never
// touched. The same checks run on real PostgreSQL 16 in CI (test/usage-credits-migration-postgres.test.js).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const UP = await readFile(new URL("../drizzle/0056_usage_credit_balances.sql", import.meta.url), "utf8");
const DOWN = await readFile(new URL("../drizzle/down/0056_usage_credit_balances.down.sql", import.meta.url), "utf8");
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));

// Every migration before this one, as a fresh database would have them at deploy time.
async function databaseBeforeUsageCredits() {
  const client = new PGlite();
  await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
  for (const entry of journal.entries) {
    if (entry.tag === "0056_usage_credit_balances") break;
    await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
  }
  return client;
}

// Ledger rows shaped like production ones: purchases, a document reservation, the 100x denomination entry, voice hold and refund.
const OWNER = "owner-account";
const LEDGER = [
  [OWNER, 2, "stripe_purchase", "stripe_checkout:cs_test_owner_1"],
  [OWNER, 18, "credit_denomination_migration", "credit-denomination-100x:owner-account"],
  [OWNER, 200, "stripe_purchase", "stripe_checkout:cs_test_owner_2"],
  [OWNER, -1, "document_reservation", null],
  [OWNER, -1, "document_reservation", null],
  ["buyer-b", 500, "stripe_purchase", "stripe_checkout:cs_test_b"],
  ["buyer-b", -40, "voice_reservation", null],
  ["buyer-b", 25, "voice_refund", "voice_refund:b-1"],
  ["spent-out", 100, "stripe_purchase", "stripe_checkout:cs_test_c"],
  ["spent-out", -100, "document_reservation", null],
];

async function seed(client) {
  for (const [userId, credits, kind, ref] of LEDGER) {
    await client.query(`INSERT INTO "credit_ledger" (user_id, credits, kind, external_reference) VALUES ($1, $2, $3, $4)`, [userId, credits, kind, ref]);
  }
}

const ledgerBalances = async (client) => Object.fromEntries((await client.query(`SELECT user_id, SUM(credits)::int AS balance FROM credit_ledger GROUP BY user_id ORDER BY user_id`)).rows.map((r) => [r.user_id, r.balance]));
const viewBalances = async (client) => Object.fromEntries((await client.query(`SELECT user_id, balance::int AS balance FROM usage_credit_balances ORDER BY user_id`)).rows.map((r) => [r.user_id, r.balance]));
const total = (balances) => Object.values(balances).reduce((sum, value) => sum + value, 0);
// A fingerprint of every ledger row, to prove the migration never writes to it.
const ledgerFingerprint = async (client) => JSON.stringify((await client.query(`SELECT id, user_id, credits, kind, external_reference, created_at FROM credit_ledger ORDER BY id`)).rows);
const viewExists = async (client) => (await client.query(`SELECT 1 FROM information_schema.views WHERE table_name = 'usage_credit_balances'`)).rows.length === 1;

test("every balance carries over 1:1: the owner's 218 stays 218, and the sum of all balances is unchanged", async () => {
  const client = await databaseBeforeUsageCredits();
  try {
    await seed(client);
    const before = await ledgerBalances(client);
    assert.equal(before[OWNER], 218, "the fixture holds 218, like the owner's account");
    const fingerprint = await ledgerFingerprint(client);

    await client.exec(UP);

    const after = await viewBalances(client);
    assert.equal(after[OWNER], 218, "218 before, 218 after");
    assert.deepEqual(after, before, "every account's usage credit balance equals its old balance");
    assert.equal(total(after), total(before), "invariant: the sum of all balances before equals the sum after");
    assert.equal(total(after), 218 + 485 + 0);
    assert.equal(after["spent-out"], 0, "a spent balance stays 0, not missing or negative");
    assert.equal(await ledgerFingerprint(client), fingerprint, "no ledger row was written, changed or removed");
  } finally { await client.close(); }
});

test("up, down, up: reversible on a throwaway database, with the ledger and every balance intact at each step", async () => {
  const client = await databaseBeforeUsageCredits();
  try {
    await seed(client);
    const before = await ledgerBalances(client);
    const fingerprint = await ledgerFingerprint(client);

    await client.exec(UP);
    assert.equal(await viewExists(client), true);
    assert.deepEqual(await viewBalances(client), before);

    await client.exec(DOWN);
    assert.equal(await viewExists(client), false, "down removes the view");
    assert.deepEqual(await ledgerBalances(client), before, "down never touches a balance");
    assert.equal(await ledgerFingerprint(client), fingerprint);

    await client.exec(UP);
    assert.equal(await viewExists(client), true, "up applies again after down");
    assert.deepEqual(await viewBalances(client), before);
    assert.equal(await ledgerFingerprint(client), fingerprint);

    await client.exec(DOWN);
    await client.exec(DOWN);
    assert.equal(await viewExists(client), false, "down twice is also safe");
  } finally { await client.close(); }
});

test("running the up migration twice is a no-op: nothing doubles", async () => {
  const client = await databaseBeforeUsageCredits();
  try {
    await seed(client);
    const before = await ledgerBalances(client);
    const rows = (await client.query(`SELECT COUNT(*)::int AS n FROM credit_ledger`)).rows[0].n;
    await client.exec(UP);
    await client.exec(UP);
    assert.deepEqual(await viewBalances(client), before, "no balance doubled");
    assert.equal(total(await viewBalances(client)), total(before));
    assert.equal((await client.query(`SELECT COUNT(*)::int AS n FROM credit_ledger`)).rows[0].n, rows, "no ledger row added");
  } finally { await client.close(); }
});

test("the view follows the ledger live: a new purchase or spend shows at once, under both names", async () => {
  const client = await databaseBeforeUsageCredits();
  try {
    await seed(client);
    await client.exec(UP);
    await client.query(`INSERT INTO credit_ledger (user_id, credits, kind, external_reference) VALUES ($1, 500, 'stripe_purchase', 'stripe_checkout:cs_test_new')`, [OWNER]);
    await client.query(`INSERT INTO credit_ledger (user_id, credits, kind) VALUES ($1, -1, 'document_reservation')`, [OWNER]);
    assert.equal((await viewBalances(client))[OWNER], 717);
    assert.equal((await ledgerBalances(client))[OWNER], 717);
  } finally { await client.close(); }
});

test("the migration is additive only, and the deploy's runner is the existing one", async () => {
  assert.doesNotMatch(UP, /\b(DROP|DELETE|UPDATE|TRUNCATE|ALTER\s+TABLE|INSERT)\b/i, "up creates a view and nothing else");
  assert.match(UP, /CREATE OR REPLACE VIEW "usage_credit_balances"/);
  assert.match(DOWN, /^DROP VIEW IF EXISTS "usage_credit_balances";$/m);
  assert.doesNotMatch(DOWN.replace(/^--.*$/gm, ""), /credit_ledger/, "down never names the ledger");
  // Found by name: later migrations follow it in the journal (0057 added the connector kill switches).
  const at = journal.entries.findIndex((entry) => entry.tag === "0056_usage_credit_balances");
  assert.ok(at > 0, "0056 is in the journal");
  const last = journal.entries[at];
  assert.equal(last.idx, journal.entries[at - 1].idx + 1, "numbered after the previous migration");
  assert.ok(last.when > journal.entries[at - 1].when, "ordered after the previous migration");
  // The down file lives outside the journal, so the deploy's migration runner (scripts/migrate-database.js) never applies it.
  assert.ok(!journal.entries.some((entry) => entry.tag.includes("down")));
});
