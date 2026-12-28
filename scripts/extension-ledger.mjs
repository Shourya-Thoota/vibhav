// Print a read-only preflight. No connection, credentials or database writes.
// Compare by timestamp AND digest, never by the historically repeated journal idx.
import { readMigrationFiles } from "drizzle-orm/migrator";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function ledgerQuery(stage) {
  if (!["before", "after", "current"].includes(stage)) throw Error("Choose before, after or current");
  const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")).entries;
  const migrations = readMigrationFiles({ migrationsFolder: "./drizzle" });
  const end = journal.findIndex(e => e.tag === "0065_extension_controls");
  const release = ["0061_buddy_profile", "0062_paypal_billing", "0063_chat_runs", "0064_skill_sources", "0065_extension_controls", "0066_skill_settings"];
  for (const [i, tag] of release.entries()) {
    const index = end - 4 + i;
    const entry = journal[index];
    if (entry?.tag !== tag || entry.idx !== 60 + i || entry.when <= journal[index - 1].when) throw Error("Invalid journal at " + tag);
  }
  const after = stage !== "before";
  const expected = migrations.slice(0, stage === "current" ? migrations.length : end + Number(after)).map(({folderMillis,hash},i) => {
    if (!Number.isSafeInteger(folderMillis) || !/^[0-9a-f]{64}$/.test(hash)) throw Error("Invalid migration");
    return "(" + i + "," + folderMillis + ",'" + hash + "')";
  });
  return `WITH expected(pos,ts,digest) AS (VALUES
${expected.join(",\n")}
), ledger AS (
  SELECT id, created_at, hash, count(*) OVER (PARTITION BY created_at,hash) AS copies
  FROM drizzle.__drizzle_migrations
), compared AS (
  SELECT pos, id, copies, lag(id) OVER (ORDER BY pos) AS prior
  FROM expected FULL JOIN ledger ON created_at=ts AND hash=digest
), columns_present AS (
  SELECT * FROM information_schema.columns WHERE table_schema='public' AND
    (table_name,column_name) IN (('user_connectors','blocked_tools'),('user_skills','revisions'))
)
SELECT count(*) FILTER (WHERE id IS NULL) AS missing,
       count(*) FILTER (WHERE pos IS NULL) AS unexpected,
       count(*) FILTER (WHERE copies>1) AS duplicated_rows,
       count(*) FILTER (WHERE pos>=${end-4} AND prior>=id) AS out_of_order,
       (SELECT count(*)=${after ? 2 : 0} AND count(*) FILTER (
         WHERE data_type='jsonb' AND is_nullable='NO' AND column_default='''[]''::jsonb'
       )=${after ? 2 : 0} FROM columns_present) ${stage === "current" ? `AND EXISTS (
         SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='user_skills'
           AND column_name='settings' AND data_type='jsonb' AND is_nullable='NO' AND column_default='''{}''::jsonb'
       )` : `AND NOT EXISTS (
         SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='user_skills' AND column_name='settings'
       )`} AS columns_ok
FROM compared;`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) console.log(ledgerQuery(process.argv[2]));
