import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import express from "express";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  AUDIO_TYPES, DAILY_CLIP_LIMIT, DAILY_SECONDS_LIMIT, DICTATION_ENDPOINT, DICTATION_MODEL, MAX_CLIP_BYTES, billedSeconds, createDictationBudget,
  createPersistentDictationBudget, dictationCloudEnabled, measureClip, providerLanguage, transcribeClip,
} from "../src/dictation/service.js";
import { audioDurationSeconds } from "../src/dictation/duration.js";
import { createDictationRouter } from "../src/dictation/router.js";

// Batch 3B #30: the optional cloud dictation path. It is off unless the owner sets both switches, it refuses audio without consent,
// caps size, rate and daily use, stores nothing, and never names the provider to the person.
const ON = { DICTATION_CLOUD: "groq", GROQ_API_KEY: "test-key" };
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
// Real recordings made by Chromium's MediaRecorder (1.5 s of a tone, 32 kbps Opus): WebM, and MP4 written in fragments.
const WEBM = readFileSync(new URL("./fixtures/dictation/clip-1500.webm", import.meta.url));
const MP4 = readFileSync(new URL("./fixtures/dictation/clip-1500.mp4", import.meta.url));

// Synthetic containers, to state lengths a real 60-second recording would take a minute to make.
function wav(seconds, rate = 16_000) {
  const data = Buffer.alloc(Math.round(seconds * rate) * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "latin1"); head.writeUInt32LE(36 + data.length, 4); head.write("WAVE", 8, "latin1");
  head.write("fmt ", 12, "latin1"); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write("data", 36, "latin1"); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}
function oggPage(granule, body, first = false) {
  const segments = [];
  for (let left = body.length; ; left -= 255) { segments.push(Math.min(255, left)); if (left < 255) break; }
  const head = Buffer.alloc(27);
  head.write("OggS", 0, "latin1"); head[5] = first ? 2 : 0; head.writeBigInt64LE(BigInt(granule), 6); head[26] = segments.length;
  return Buffer.concat([head, Buffer.from(segments), body]);
}
function oggOpus(seconds, bytes = 200) {
  const opusHead = Buffer.alloc(19); opusHead.write("OpusHead", 0, "latin1"); opusHead[8] = 1; opusHead[9] = 1; opusHead.writeUInt16LE(312, 10);
  return Buffer.concat([oggPage(0, opusHead, true), oggPage(-1, Buffer.from("OpusTags")), oggPage(312 + Math.round(seconds * 48_000), Buffer.alloc(bytes))]);
}
// A minimal WebM: header, Segment and one Cluster of unknown size (as MediaRecorder writes them), blocks at the given times (ms).
function webm(times) {
  const sized = (body) => Buffer.concat([Buffer.from([0x40 | (body.length >> 8), body.length & 0xff]), body]);
  const el = (id, body) => Buffer.concat([Buffer.from(id), sized(body)]);
  const unknown = Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  // One cluster at time 0 holds blocks up to 32.767 s; later ones go in a second cluster whose timecode is their time.
  const block = (offset) => { const b = Buffer.alloc(4 + 20); b[0] = 0x81; b.writeInt16BE(offset, 1); b[3] = 0x80; return el([0xa3], b); };
  const clusters = [];
  for (const ms of times) {
    const base = ms > 32_000 ? ms : 0;
    if (!clusters.length || clusters.at(-1).base !== base) clusters.push({ base, blocks: [] });
    clusters.at(-1).blocks.push(block(ms - base));
  }
  const timecode = (value) => el([0xe7], Buffer.from([(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]));
  return Buffer.concat([
    el([0x1a, 0x45, 0xdf, 0xa3], Buffer.from([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d])),
    Buffer.from([0x18, 0x53, 0x80, 0x67]), unknown,
    el([0x15, 0x49, 0xa9, 0x66], el([0x2a, 0xd7, 0xb1], Buffer.from([0x0f, 0x42, 0x40]))),
    ...clusters.flatMap((cluster) => [Buffer.from([0x1f, 0x43, 0xb6, 0x75]), unknown, timecode(cluster.base), ...cluster.blocks]),
  ]);
}

test("off by default: both the switch and the key are needed", () => {
  assert.equal(dictationCloudEnabled({}), false);
  assert.equal(dictationCloudEnabled({ GROQ_API_KEY: "k" }), false, "a key alone does not turn it on");
  assert.equal(dictationCloudEnabled({ DICTATION_CLOUD: "groq" }), false);
  assert.equal(dictationCloudEnabled(ON), true);
});

test("languages map to the provider's codes, and auto lets it detect mixed speech", () => {
  assert.equal(providerLanguage("te-IN"), "te");
  assert.equal(providerLanguage("en-IN"), "en");
  assert.equal(providerLanguage("auto"), null);
  assert.equal(providerLanguage("xx-YY"), null, "an unknown choice falls back to detection");
});

test("the budget caps clips per minute and per day, and the seconds counted per day, per person", async () => {
  let time = Date.UTC(2026, 11, 8, 10);
  const budget = createDictationBudget({ daily: 3, perMinute: 2, now: () => time });
  assert.equal((await budget.take("a", 4)).ok, true);
  assert.equal((await budget.take("a", 4)).ok, true);
  assert.deepEqual(await budget.take("a", 4), { ok: false, reason: "minute" });
  assert.equal((await budget.take("b", 4)).ok, true, "another person has their own budget");
  time += 61_000;
  assert.equal((await budget.take("a", 4)).ok, true);
  time += 61_000;
  assert.deepEqual(await budget.take("a", 4), { ok: false, reason: "daily" });
  time += 86_400_000;
  assert.equal((await budget.take("a", 4)).ok, true, "a new day resets it");
  assert.equal(DAILY_CLIP_LIMIT, 30);
  assert.equal(DAILY_SECONDS_LIMIT, 1800, "30 minutes a day at most");
  assert.equal(billedSeconds(1.4), 10, "a short clip counts as the provider's 10 s minimum");
  assert.equal(billedSeconds(42.1), 43);
  const seconds = createDictationBudget({ daily: 100, dailySeconds: 100, perMinute: 100, now: () => time });
  for (let i = 0; i < 3; i += 1) assert.equal((await seconds.take("c", 30)).ok, true);
  assert.deepEqual(await seconds.take("c", 11), { ok: false, reason: "daily" }, "90 of 100 seconds used: an 11 s clip does not fit");
  assert.equal((await seconds.take("c", 9)).ok, true, "a clip counted as 10 s still does");
});

test("a clip's length is read from the audio itself: real WebM and MP4 recordings, Ogg and WAV", () => {
  const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 0.25, `${label}: ${actual} s, expected about ${expected} s`);
  near(audioDurationSeconds(WEBM, "audio/webm"), 1.4, "Chromium WebM (unknown-size clusters)");
  near(audioDurationSeconds(MP4, "audio/mp4"), 1.4, "Chromium MP4 (fragmented)");
  near(audioDurationSeconds(wav(2), "audio/wav"), 2, "WAV");
  near(audioDurationSeconds(oggOpus(3), "audio/ogg"), 3, "Ogg Opus, less its pre-skip");
  near(audioDurationSeconds(webm([0, 20, 40_000]), "audio/webm"), 40, "WebM by its last block");
  assert.equal(audioDurationSeconds(Buffer.from("not audio at all"), "audio/webm"), null);
  assert.equal(audioDurationSeconds(WEBM, "audio/mp4"), null, "the wrong container for its type");
  assert.equal(audioDurationSeconds(webm([]), "audio/webm"), null, "no audio blocks");
  assert.deepEqual(AUDIO_TYPES, ["audio/webm", "audio/ogg", "audio/mp4", "audio/wav", "audio/x-wav"], "only containers whose length can be read");
});

test("the server refuses a clip that is too long, unmeasurable, or implausibly large for its length, before anything is counted or sent", () => {
  near(measureClip(WEBM, "audio/webm;codecs=opus"), 1.4);
  function near(actual, expected) { assert.ok(Math.abs(actual - expected) < 0.25, String(actual)); }
  assert.throws(() => measureClip(webm([0, 61_000]), "audio/webm"), { status: 413 }, "61 s of WebM");
  assert.throws(() => measureClip(wav(61, 8_000), "audio/wav"), { status: 413 }, "61 s of WAV");
  assert.throws(() => measureClip(oggOpus(75), "audio/ogg"), { status: 413 });
  assert.doesNotThrow(() => measureClip(oggOpus(59.5), "audio/ogg"));
  assert.throws(() => measureClip(Buffer.from("garbage bytes"), "audio/webm"), { status: 422 }, "a length that can't be read");
  assert.throws(() => measureClip(oggOpus(0.5, 900_000), "audio/ogg"), { status: 422 }, "900 KB said to be half a second is not believed");
  assert.throws(() => measureClip(WEBM, "audio/mpeg"), { status: 415 });
});

test("the daily allowance is kept in the database, claimed in one statement, so concurrent clips cannot pass it", async (t) => {
  const client = new PGlite();
  t.after(() => client.close());
  await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
  const journal = JSON.parse(read("../drizzle/meta/_journal.json"));
  for (const entry of journal.entries) await client.exec(read(`../drizzle/${entry.tag}.sql`));
  assert.ok(journal.entries.some((entry) => entry.tag === "0060_dictation_usage"));
  const up = read("../drizzle/0060_dictation_usage.sql").replace(/--.*$/gm, "");
  assert.doesNotMatch(up, /\b(DROP|DELETE FROM|TRUNCATE|UPDATE "|ALTER TABLE "(?!dictation_usage)[a-z_]+")/i, "additive only: one new table");
  assert.match(read("../drizzle/down/0060_dictation_usage.down.sql"), /DROP TABLE IF EXISTS "dictation_usage";/);
  await client.query(`INSERT INTO "user" (id, email) VALUES ('p1', 'p1@example.test'), ('p2', 'p2@example.test')`);
  const database = drizzle(client);
  let time = Date.UTC(2026, 11, 9, 12);
  const budget = createPersistentDictationBudget({ database, perMinute: 1000, now: () => time });
  const results = await Promise.all(Array.from({ length: DAILY_CLIP_LIMIT + 10 }, () => budget.take("p1", 2)));
  assert.equal(results.filter((r) => r.ok).length, DAILY_CLIP_LIMIT, "exactly the daily number of clips, however many arrive at once");
  assert.ok(results.filter((r) => !r.ok).every((r) => r.reason === "daily"));
  const { rows: [row] } = await client.query(`SELECT clips, seconds, day::text FROM dictation_usage WHERE user_id = 'p1'`);
  assert.deepEqual(row, { clips: 30, seconds: 300, day: "2026-12-09" }, "each counted as 10 s");
  // A second budget object (a restart, or another server) reads the same allowance.
  const again = createPersistentDictationBudget({ database, perMinute: 1000, now: () => time });
  assert.deepEqual(await again.take("p1", 2), { ok: false, reason: "daily" });
  assert.equal((await again.take("p2", 2)).ok, true, "another person has their own");
  // Seconds: 60 s clips fill 1,800 s after 30 of them, and a longer total is refused even before the clip count.
  const long = createPersistentDictationBudget({ database, daily: 100, perMinute: 1000, now: () => time });
  for (let i = 0; i < 29; i += 1) assert.equal((await long.take("p2", 60)).ok, true);
  assert.deepEqual(await long.take("p2", 60), { ok: false, reason: "daily" }, "10 + 29 x 60 = 1,750 s; another 60 would pass 1,800");
  assert.equal((await long.take("p2", 40)).ok, true, "40 more fits exactly");
  time += 86_400_000;
  assert.equal((await again.take("p1", 2)).ok, true, "a new UTC day starts a new row");
  await client.query(`DELETE FROM "user" WHERE id = 'p1'`);
  assert.equal((await client.query(`SELECT count(*)::int AS n FROM dictation_usage WHERE user_id = 'p1'`)).rows[0].n, 0, "removed with the account");
  assert.match(read("../src/dictation/router.js"), /budget = createPersistentDictationBudget\(\{ database: db \}\)/, "the server uses it");
});

test("one clip goes to the provider once, with the model, language and vocabulary, and errors never name it", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ text: " Hello VibhavGPT " }), { status: 200 }); };
  const text = await transcribeClip({ audio: WEBM, mime: "audio/webm;codecs=opus", language: "te-IN", env: ON, fetchImpl });
  assert.equal(text, "Hello VibhavGPT");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, DICTATION_ENDPOINT);
  assert.equal(calls[0].init.headers.Authorization, "Bearer test-key");
  const form = calls[0].init.body;
  assert.equal(form.get("model"), DICTATION_MODEL);
  assert.equal(form.get("language"), "te");
  assert.match(form.get("prompt"), /VibhavGPT/);
  assert.equal(form.get("file").type, "audio/webm");

  await assert.rejects(transcribeClip({ audio: WEBM, mime: "audio/webm", env: {}, fetchImpl }), { status: 404 });
  await assert.rejects(transcribeClip({ audio: WEBM, mime: "video/mp4", env: ON, fetchImpl }), { status: 415 });
  await assert.rejects(transcribeClip({ audio: webm([0, 61_000]), mime: "audio/webm", env: ON, fetchImpl }), { status: 413 }, "measured here too, whoever calls it");
  assert.equal(calls.length, 1, "nothing refused reached the provider");
  await assert.rejects(transcribeClip({ audio: Buffer.alloc(MAX_CLIP_BYTES + 1), mime: "audio/webm", env: ON, fetchImpl }), { status: 413 });
  for (const status of [429, 500]) {
    const failing = async () => new Response("{}", { status });
    await assert.rejects(transcribeClip({ audio: WEBM, mime: "audio/webm", env: ON, fetchImpl: failing }), (error) => {
      assert.doesNotMatch(error.message, /groq|whisper|openai/i, "no provider names");
      return true;
    });
  }
});

const providerCalls = [];
async function serve(env, fetchImpl = async (url) => { providerCalls.push(url); return new Response(JSON.stringify({ text: "hi" })); }) {
  const app = express();
  const session = (req, _res, next) => { req.authSession = { user: { id: "u1" } }; next(); };
  app.use("/api/dictation", createDictationRouter({ env, fetchImpl, budget: createDictationBudget({ daily: 1, perMinute: 5 }), session }));
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  return { base: `http://127.0.0.1:${server.address().port}/api/dictation`, close: () => server.close() };
}
const clip = (type = "audio/webm", bytes = WEBM) => { const form = new FormData(); form.append("language", "auto"); form.append("audio", new Blob([bytes], { type }), "d"); return form; };

test("the route: off answers 404, no consent answers 428, then one clip a day here, and nothing is cached", async () => {
  const off = await serve({});
  try {
    assert.deepEqual(await (await fetch(`${off.base}/config`)).json(), { cloud: false, maxSeconds: 60 });
    assert.equal((await fetch(`${off.base}/transcribe`, { method: "POST", headers: { "x-dictation-consent": "granted" }, body: clip() })).status, 404);
  } finally { off.close(); }
  const on = await serve(ON);
  try {
    assert.equal((await (await fetch(`${on.base}/config`)).json()).cloud, true);
    assert.equal((await fetch(`${on.base}/transcribe`, { method: "POST", body: clip() })).status, 428, "no audio is accepted without consent");
    assert.equal((await fetch(`${on.base}/transcribe`, { method: "POST", headers: { "x-dictation-consent": "granted" }, body: clip("text/plain") })).status, 415);
    const tooLong = await fetch(`${on.base}/transcribe`, { method: "POST", headers: { "x-dictation-consent": "granted" }, body: clip("audio/webm", webm([0, 61_000])) });
    assert.equal(tooLong.status, 413, "a 61-second clip is refused by its real length");
    const unreadable = await fetch(`${on.base}/transcribe`, { method: "POST", headers: { "x-dictation-consent": "granted" }, body: clip("audio/webm", Buffer.from("abc")) });
    assert.equal(unreadable.status, 422, "and one whose length can't be read");
    assert.equal(providerCalls.length, 0, "neither reached the provider, nor used the day's clip");
    const ok = await fetch(`${on.base}/transcribe`, { method: "POST", headers: { "x-dictation-consent": "granted" }, body: clip() });
    assert.equal(ok.status, 200);
    assert.equal(providerCalls.length, 1);
    assert.equal(ok.headers.get("cache-control"), "no-store");
    assert.equal((await ok.json()).text, "hi");
    const capped = await fetch(`${on.base}/transcribe`, { method: "POST", headers: { "x-dictation-consent": "granted" }, body: clip() });
    assert.equal(capped.status, 429);
    assert.match((await capped.json()).error, /today's cloud dictation limit/);
  } finally { on.close(); }
});

test("the server keeps audio in memory only, and the route sits behind the agreements gate", () => {
  const router = read("../src/dictation/router.js");
  assert.match(router, /storage: multer\.memoryStorage\(\)/);
  assert.doesNotMatch(router + read("../src/dictation/service.js"), /writeFile|console\.|logger\./, "audio and text are never written or logged");
  assert.match(read("../src/account/agreements.js"), /"\/api\/dictation"/);
  assert.match(read("../src/server.js"), /app\.use\("\/api\/dictation", createDictationRouter\(\)\);/);
});

test("the client: built-in dictation stays the default, cloud needs the server switch and consent, and the transcript stays editable", async () => {
  globalThis.window = globalThis.window ?? globalThis;
  const { pickRecordingType } = await import("../frontend/src/dictation-cloud.js");
  assert.equal(pickRecordingType((type) => type === "audio/mp4"), "audio/mp4", "Safari records MP4");
  assert.equal(pickRecordingType((type) => type.startsWith("audio/webm")), "audio/webm;codecs=opus");
  const { recognitionLanguage, DICTATION_LANGUAGES } = await import("../frontend/src/dictation-prefs.js");
  assert.equal(recognitionLanguage("te-IN", "en-US"), "te-IN");
  assert.equal(recognitionLanguage("auto", "en-IN"), "en-IN");
  assert.ok(DICTATION_LANGUAGES.some((item) => item.id === "te-IN" && item.label === "Telugu"));
  const cloud = read("../frontend/src/dictation-cloud.js");
  assert.match(cloud, /headers: \{ "x-dictation-consent": "granted" \}/);
  const app = read("../frontend/src/App.jsx");
  assert.match(app, /if \(cloudPossible && cloudConsent === "granted"\) \{ void cloudDictate\.start\(\); return; \}/);
  assert.match(app, /if \(cloudPossible && !cloudConsent\) \{ setDictationConsentAsk\(true\); return; \}/, "asked before any audio is recorded");
  assert.match(app, /setDraft\(dictationBaseRef\.current\);/, "Cancel puts the draft back");
  const bar = read("../frontend/src/components/DictationBar.jsx");
  assert.match(bar, /Use cloud dictation\?/);
  assert.match(bar, /Use built-in dictation/);
  // Built-in recognition is the browser's or phone maker's, which may process audio on its own servers: never called local or on-device.
  assert.match(bar, /VibhavOS receives no audio, though your browser or phone maker may process it\./);
  const device = read("../frontend/src/dictation.js");
  assert.match(device, /it is not guaranteed to run\n\/\/ locally/);
  for (const [name, text] of [["DictationBar", bar], ["dictation-cloud", cloud], ["dictation", device], ["router", read("../src/dictation/router.js")], ["service", read("../src/dictation/service.js")], ["docs", read("../docs/dictation-providers.md")]]) {
    assert.doesNotMatch(text, /on-device|runs \*{0,2}on the device|stays on (the|this|your) device|Keep it on this device|entirely by the device/i, `${name} never calls built-in dictation local`);
  }
  assert.doesNotMatch(bar + cloud, /groq|whisper|openai/i, "no provider names in the interface");
  assert.match(device, /recognition\.continuous && Date\.now\(\) - startedAtRef\.current < DICTATION_MAX_MS/, "listening resumes after a pause");
});

test("each dictation option keeps the device locale and sends only its allowed cloud hint", async () => {
  const { DICTATION_LANGUAGES, recognitionLanguage } = await import("../frontend/src/dictation-prefs.js");
  const ids = DICTATION_LANGUAGES.map(item => item.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids[0], "auto");
  for (const id of ["te-IN", "hi-IN", "ta-IN", "ml-IN", "kn-IN", "gu-IN", "mr-IN", "pa-IN", "bn-IN", "ur-IN", "es-MX", "ja-JP", "fr-CA", "fil-PH"]) assert.ok(ids.includes(id), id);
  for (const id of ids) {
    if (id !== "auto") assert.deepEqual(Intl.getCanonicalLocales(id), [id]);
    assert.equal(recognitionLanguage(id, "de-DE"), id === "auto" ? "de-DE" : id);
    let form;
    await transcribeClip({ audio: WEBM, mime: "audio/webm", language: id, env: ON, fetchImpl: async (_, init) => {
      form = init.body;
      return Response.json({ text: "sample" });
    } });
    assert.equal(form.get("language"), id === "auto" ? null : id === "fil-PH" ? "tl" : id.slice(0, 2), id);
  }
  for (const invalid of ["en-fake", "constructor", "__proto__", ""]) assert.equal(providerLanguage(invalid), null);
});
