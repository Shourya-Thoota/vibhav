import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";

// The migrator applies a migration only when its `when` is later than the last one it applied, and says nothing about one it passes over.
// Two branches that each add a migration can therefore merge into a journal that silently never runs one of them. This is the check that
// notices. The few irregular entries from the project's first weeks are named here: they are long applied, and applied migrations are
// never edited.
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
const OUT_OF_ORDER = new Set(["0004_memory_categories"]);
const NOT_IN_JOURNAL = new Set(["0011_repair_blog_newlines"]);
const FIRST_IN_SEQUENCE = 14;

test("every migration is later than all the ones before it, so the migrator never passes over it", () => {
  let latest = { when: 0 };
  for (const entry of journal.entries) {
    if (!OUT_OF_ORDER.has(entry.tag)) assert.ok(entry.when > latest.when, `${entry.tag} needs a later "when" than ${latest.tag}, or a database that has ${latest.tag} never gets it`);
    if (entry.when > latest.when) latest = entry;
  }
});

test("journal numbers and file numbers only go up, so two branches cannot both take the next one", () => {
  const entries = journal.entries.slice(FIRST_IN_SEQUENCE);
  entries.slice(1).forEach((entry, index) => {
    assert.ok(entry.idx > entries[index].idx, `${entry.tag} has a later journal number than ${entries[index].tag}`);
    assert.ok(entry.tag.slice(0, 4) > entries[index].tag.slice(0, 4), `${entry.tag} has a later number than ${entries[index].tag}`);
  });
});

test("every migration file is in the journal, and every journal entry has its file", async () => {
  const files = (await readdir(new URL("../drizzle/", import.meta.url))).filter((name) => name.endsWith(".sql")).map((name) => name.slice(0, -4));
  assert.deepEqual(journal.entries.map((entry) => entry.tag).sort(), files.filter((name) => !NOT_IN_JOURNAL.has(name)).sort());
});
