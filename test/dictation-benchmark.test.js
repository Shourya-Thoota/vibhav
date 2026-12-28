import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { scoreDictation } from "../scripts/score-dictation.mjs";

const sample = (overrides = {}) => JSON.stringify({
  engine: "device", language: "en", accent: "en-IN", environment: "quiet",
  reference: "Wait, please.", transcript: "wait please.", ...overrides,
});

test("weights errors by reference length, counts silent failures and keeps missing costs unknown", async () => {
  const [result] = await scoreDictation([
    sample({ latencyMs: 250, costUsdMicros: 0 }),
    sample({ reference: "Stop", transcript: "", latencyMs: 500 }),
  ]);
  assert.equal(result.count, 2);
  assert.equal(result.failures, 1);
  assert.equal(result.wordErrorRate, 1 / 3);
  assert.equal(result.punctuationF1, 2 / 3);
  assert.equal(result.p50Ms, 250);
  assert.equal(result.p95Ms, 500);
  assert.equal(result.costSamples, 1);
  assert.equal(result.totalCostUsdMicros, null);
});

test("normalizes composed text, preserves Telugu vowel marks and separates mixed speech and noise", async () => {
  const [telugu, mixed, noisy] = await scoreDictation([
    sample({ language: "te", accent: "te-IN", reference: "కా", transcript: "కి" }),
    sample({ language: "mixed", reference: "రేపు Café", transcript: "రేపు CAFE\u0301" }),
    sample({ environment: "noisy", transcript: "Wait please,." }),
  ]);
  assert.equal(telugu.graphemeErrorRate, 1);
  assert.equal(telugu.wordErrorRate, 1);
  assert.equal(telugu.punctuationF1, null);
  assert.equal(mixed.graphemeErrorRate, 0);
  assert.equal(mixed.wordErrorRate, 0);
  assert.equal(noisy.punctuationF1, 0.5);
  assert.equal(noisy.p95Ms, null);
});

test("separates engines and accents and sums recorded costs without capping insertion errors", async () => {
  const [cloud, device, british] = await scoreDictation([
    sample({ engine: "cloud", costUsdMicros: 7, reference: "one", transcript: "one two three four" }),
    sample({ engine: "cloud", costUsdMicros: 11, reference: "one", transcript: "one" }),
    sample({ costUsdMicros: 0 }),
    sample({ accent: "en-GB" }),
  ]);
  assert.equal(cloud.wordErrorRate, 1.5);
  assert.equal(cloud.totalCostUsdMicros, 18);
  assert.equal(device.totalCostUsdMicros, 0);
  assert.equal(british.count, 1);
});

test("CLI emits only aggregate measurements and rejects malformed or identifying labels without echoing input", () => {
  const run = input => spawnSync(process.execPath, ["scripts/score-dictation.mjs"], { input, encoding: "utf8" });
  const ok = run(sample({ transcript: "sensitive" }));
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout)[0].count, 1);
  assert.doesNotMatch(ok.stdout + ok.stderr, /sensitive|please/);
  for (const bad of ['{"sensitive":', sample({ accent: "sensitive" }), sample({ latencyMs: -1 }), sample({ transcript: null }), sample({ reference: "?" })]) {
    const result = run(sample() + "\n" + bad);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.trim(), "Invalid dictation sample on line 2");
  }
});

test("scores every picker locale but rejects automatic and arbitrary labels", async () => {
  const { DICTATION_LANGUAGES } = await import("../frontend/src/dictation-languages.js");
  const locales = DICTATION_LANGUAGES.filter(({ id }) => id !== "auto");
  const results = await scoreDictation(locales.map(({ id }) => sample({ accent: id, language: id.split("-")[0] })));
  assert.deepEqual(results.map(row => row.group), locales.map(({ id }) => `device/${id.split("-")[0]}/${id}/quiet`));
  for (const language of ["auto", "private", "constructor", ["en"]]) {
    await assert.rejects(scoreDictation([sample({ language })]), /^Error: Invalid dictation sample on line 1$/);
  }
});

test("segments compact scripts without padding graphemes and honors Turkish case", async () => {
  const [zh, ja, th, tr] = await scoreDictation([
    sample({ language: "zh", accent: "zh-CN", reference: "我喜欢猫。", transcript: "我喜欢狗。" }),
    sample({ language: "ja", accent: "ja-JP", reference: "猫が好き。", transcript: "猫が好き" }),
    sample({ language: "th", accent: "th-TH", reference: "ฉันชอบแมว", transcript: "ฉันชอบหมา" }),
    sample({ language: "tr", accent: "tr-TR", reference: "IŞIK", transcript: "ışık" }),
  ]);
  assert.ok(zh.wordErrorRate > 0 && zh.wordErrorRate < 1);
  assert.equal(zh.graphemeErrorRate, 1 / 4);
  assert.equal(zh.punctuationF1, 1);
  assert.equal(ja.punctuationF1, 0);
  assert.equal(ja.wordErrorRate, 0);
  assert.ok(th.wordErrorRate > 0 && th.wordErrorRate < 1);
  assert.equal(tr.graphemeErrorRate, 0);
});
