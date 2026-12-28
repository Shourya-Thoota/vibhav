// Which browser test files one CI job runs (2026-11-27). The files in test/browser-ci.json "run" are split across `count` parallel jobs
// so each takes about the same time: longest first, each to the job with the least so far (by the seconds measured for it). The split is
// deterministic, and every file lands in exactly one job.
//
//   node scripts/browser-ci-shard.mjs <shard 1..count> <count>   prints that job's files, one per line
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function readBrowserCiList() {
  return JSON.parse(fs.readFileSync(path.join(root, "test/browser-ci.json"), "utf8"));
}

/** The files for every job: an array of `count` arrays. */
export function shardBrowserFiles(run, count) {
  const shards = Array.from({ length: count }, () => ({ seconds: 0, files: [] }));
  const ordered = [...run].sort((a, b) => b.seconds - a.seconds || a.file.localeCompare(b.file));
  for (const entry of ordered) {
    const lightest = shards.reduce((best, shard, index) => (shard.seconds < shards[best].seconds ? index : best), 0);
    shards[lightest].seconds += Math.max(1, entry.seconds);
    shards[lightest].files.push(entry.file);
  }
  return shards.map((shard) => shard.files.sort());
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const shard = Number(process.argv[2]);
  const count = Number(process.argv[3]);
  if (!Number.isInteger(count) || count < 1 || !Number.isInteger(shard) || shard < 1 || shard > count) {
    console.error("Usage: node scripts/browser-ci-shard.mjs <shard 1..count> <count>");
    process.exit(2);
  }
  process.stdout.write(`${shardBrowserFiles(readBrowserCiList().run, count)[shard - 1].join("\n")}\n`);
}
