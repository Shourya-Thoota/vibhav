import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, mkdir, copyFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";

test("upgrade from 0061 applies PayPal, runs, skills and extension controls once each in order", { skip: !process.env.RELEASE_TEST_SOCKET }, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "release-journal-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const journal = JSON.parse(await readFile("drizzle/meta/_journal.json", "utf8"));
  const end = journal.entries.findIndex((e) => e.tag === "0061_buddy_profile") + 1;
  assert.ok(end > 0);
  const release = journal.entries.slice(end, end + 4);
  assert.deepEqual(release.map((e) => e.tag), ["0062_paypal_billing", "0063_chat_runs", "0064_skill_sources", "0065_extension_controls"]);
  for (const [i, entry] of release.entries()) {
    assert.equal(entry.idx, journal.entries[end + i - 1].idx + 1);
    assert.ok(entry.when > journal.entries[end + i - 1].when);
    assert.equal(journal.entries.filter((e) => e.tag === entry.tag || e.idx === entry.idx || e.when === entry.when).length, 1);
  }
  const entries = journal.entries.slice(0, end);
  await mkdir(join(folder, "meta"));
  await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  for (const { tag } of entries) await copyFile("drizzle/" + tag + ".sql", join(folder, tag + ".sql"));
  const socket = process.env.RELEASE_TEST_SOCKET;
  assert.match(socket ?? "", /^\/private\/tmp\/relpg-[A-Za-z0-9]+$/);
  const client = new pg.Client({ host: socket, database: "release_isolated_test", user: "postgres", port: 55478 });
  await client.connect();
  t.after(() => client.end());
  await client.query('CREATE TABLE "user" (id text PRIMARY KEY, email text NOT NULL)');
  const db = drizzle(client);
  await migrate(db, { migrationsFolder: folder });
  const applied = async () => (await client.query("SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id")).rows.map((r) => r.hash);
  const config = { migrationsFolder: "./drizzle" };
  const hashes = readMigrationFiles(config).map((m) => m.hash);
  assert.deepEqual(await applied(), hashes.slice(0, end));
  await migrate(db, config);
  assert.deepEqual(await applied(), hashes);
  await client.query("SELECT 1 FROM paypal_subscriptions, paypal_credit_orders, chat_runs, chat_run_holds LIMIT 0");
  await client.query("SELECT blocked_tools FROM user_connectors LIMIT 0");
  await client.query("SELECT revisions, source, source_sha, triggers, last_used_at FROM user_skills LIMIT 0");
  await migrate(db, config);
  assert.deepEqual(await applied(), hashes);
});
