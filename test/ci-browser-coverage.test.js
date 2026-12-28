// No browser test file can hide again (2026-11-27). Until now CI ran none of the browser suites, so two of them went stale for two weeks
// unnoticed. Every test/browser-*.test.js file must be listed exactly once in test/browser-ci.json: under "run" (CI runs it, split across
// parallel jobs) or under "knownFailing" (it failed on main and is waiting to be fixed). A new file in neither list fails this test.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readBrowserCiList, shardBrowserFiles } from "../scripts/browser-ci-shard.mjs";

const root = path.resolve(".");
const list = readBrowserCiList();
const SHARDS = 5;
const browserFiles = fs.readdirSync(path.join(root, "test")).filter((name) => /^browser-.*\.test\.js$/.test(name)).map((name) => `test/${name}`).sort();

test("every browser test file is either run in CI or listed as known failing, exactly once", () => {
  const run = list.run.map((entry) => entry.file);
  const failing = list.knownFailing.map((entry) => entry.file);
  const listed = [...run, ...failing];
  assert.deepEqual([...listed].sort(), browserFiles, "the two lists together are exactly the browser test files on disk");
  assert.equal(new Set(listed).size, listed.length, "no file is listed twice");
  for (const entry of list.run) assert.ok(Number.isInteger(entry.seconds) && entry.seconds > 0, `${entry.file}: a measured time`);
  for (const entry of list.knownFailing) assert.ok(entry.failing > 0 && entry.tests.length > 0, `${entry.file}: says which tests fail`);
});

test("the CI jobs together run every 'run' file once, in about equal time", () => {
  const shards = shardBrowserFiles(list.run, SHARDS);
  const all = shards.flat();
  assert.deepEqual([...all].sort(), list.run.map((entry) => entry.file).sort());
  assert.equal(new Set(all).size, all.length);
  const seconds = (files) => files.reduce((sum, file) => sum + list.run.find((entry) => entry.file === file).seconds, 0);
  const totals = shards.map(seconds);
  assert.ok(Math.max(...totals) - Math.min(...totals) <= Math.max(...list.run.map((entry) => entry.seconds)), `balanced: ${totals.join(", ")}s`);
});

test("the workflow runs the browser jobs from this list, with the same number of jobs", () => {
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/postgres-concurrency-ci.yml"), "utf8");
  assert.match(workflow, /browser-tests:/);
  assert.match(workflow, new RegExp(`shard: \\[${Array.from({ length: SHARDS }, (_, i) => i + 1).join(", ")}\\]`));
  assert.match(workflow, new RegExp(`node scripts/browser-ci-shard\\.mjs \\$\\{\\{ matrix\\.shard \\}\\} ${SHARDS}`));
  assert.match(workflow, /timeout-minutes: 10/);
  assert.match(workflow, /test\/ci-browser-coverage\.test\.js/);
});
