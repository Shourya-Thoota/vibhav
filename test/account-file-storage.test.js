// Pro and Max file storage: 2 GB unless ACCOUNT_FILE_STORAGE_MB says otherwise (src/config.js, src/uploads/service.js UPLOAD_LIMITS).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { ACCOUNT_FILE_STORAGE_DEFAULT_MB, storageMegabytes } from "../src/config.js";
import { UPLOAD_LIMITS, formatStorage } from "../src/uploads/service.js";

const MB = 1024 * 1024;

test("the default allowance is 2 GB for Pro, Max and paid accounts; Free and Plus are unchanged", () => {
  assert.equal(ACCOUNT_FILE_STORAGE_DEFAULT_MB, 2048);
  for (const tier of ["pro", "max", "paid"]) assert.equal(UPLOAD_LIMITS[tier].accountBytes, 2048 * MB, tier);
  assert.equal(UPLOAD_LIMITS.free.accountBytes, 25 * MB);
  assert.equal(UPLOAD_LIMITS.plus.accountBytes, 150 * MB);
});

test("ACCOUNT_FILE_STORAGE_MB is read as a positive whole number of megabytes; anything else keeps the default", () => {
  assert.equal(storageMegabytes(undefined, 2048), 2048);
  assert.equal(storageMegabytes("", 2048), 2048);
  assert.equal(storageMegabytes("  ", 2048), 2048);
  assert.equal(storageMegabytes("4096", 2048), 4096);
  assert.equal(storageMegabytes(" 512 ", 2048), 512);
  for (const bad of ["0", "-5", "1.5", "2GB", "abc", "1e9", "99999999999999999999"]) assert.equal(storageMegabytes(bad, 2048), 2048, bad);
});

test("the environment value reaches the Pro and Max allowance", () => {
  const read = (value) => Number(execFileSync(process.execPath, ["--import", "./test/setup-env.js", "--input-type=module", "-e",
    "const { UPLOAD_LIMITS } = await import('./src/uploads/service.js'); process.stdout.write(String(UPLOAD_LIMITS.max.accountBytes / (1024 * 1024)));"],
  { env: { ...process.env, ACCOUNT_FILE_STORAGE_MB: value }, encoding: "utf8" }).trim().split("\n").pop());
  assert.equal(read("4096"), 4096);
  assert.equal(read("not-a-number"), 2048);
});

test("the storage-full message names the allowance in GB once it is a gigabyte or more", () => {
  assert.equal(formatStorage(25 * MB), "25 MB");
  assert.equal(formatStorage(250 * MB), "250 MB");
  assert.equal(formatStorage(2048 * MB), "2 GB");
  assert.equal(formatStorage(1536 * MB), "1.5 GB");
});
