import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

// The Study library's API (src/study) on the real server app and an in-memory database with every migration applied. Only the sign-in is
// a stand-in: a test header names the account.
process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";
process.env.START_SERVER = "false";

const client = new PGlite();
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, name text, email text NOT NULL);`);
const db = drizzle(client);
mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db, pool: { query: (sql, params) => client.query(sql, params), connect: async () => { throw new Error("no connections in this test"); } } } });
const load = (req, _res, next) => { const id = req.get("x-test-user"); if (id) { req.authSession = { user: { id, name: "Ada Lovelace", email: `${id}@example.test` } }; req.user = req.authSession.user; } next(); };
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: {
    loadOptionalSession: load,
    requireSession: (req, res, next) => load(req, res, () => (req.authSession ? next() : res.status(401).json({ error: "Sign in is required." }))),
    requestPresentsSessionCredential: () => false,
  },
});
const { app } = await import("../src/server.js");
const { default: express } = await import("express");
const { createStudyRouter } = await import("../src/study/router.js");
const { studyForExport } = await import("../src/study/store.js");
const { loadStudyProfile } = await import("../src/study/profile.js");
const { deleteAccountData } = await import("../src/account/deletion.js");
const { PRIVACY_VERSION, TERMS_VERSION } = await import("../frontend/src/legal-versions.js");

const ZONE = "America/New_York";
const zone = `timeZone=${encodeURIComponent(ZONE)}`;

async function serve(t, application) {
  const server = await new Promise((resolve) => { const s = application.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return (path, { method = "GET", user, body } = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/study${path}`, {
    method, headers: { ...(user ? { "x-test-user": user } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const json = async (response, status = 200) => { const body = await response.json().catch(() => null); assert.equal(response.status, status, JSON.stringify(body)); return body; };
const gone = async (response) => { assert.equal(response.status, 204, await response.text()); };

let people = 0;
async function person({ agreed = true, ageCheck = "16_plus" } = {}) {
  const id = `study-user-${people += 1}`;
  await client.query(`INSERT INTO "user" (id, name, email) VALUES ($1, 'Ada Lovelace', $2)`, [id, `${id}@example.test`]);
  if (agreed) await client.query(`INSERT INTO account_agreements (user_id, terms_version, privacy_version, accepted_at, age_check, age_checked_at) VALUES ($1, $2, $3, now(), $4, now())`, [id, TERMS_VERSION, PRIVACY_VERSION, ageCheck]);
  return id;
}
async function conversation(user, { mode = "study", temporary = false, title = "Cells" } = {}) {
  const { rows } = await client.query(`INSERT INTO conversations (user_id, title, model, mode, temporary) VALUES ($1, $2, 'study', $3, $4) RETURNING id`, [user, title, mode, temporary]);
  return rows[0].id;
}
async function file(user, conversationId, { name = "Biology notes.pdf", text = "The mitochondria is the power-\nhouse of the cell. It makes ATP.", kind = "document" } = {}) {
  const { rows } = await client.query(`INSERT INTO attachments (user_id, conversation_id, kind, original_name, stored_name, mime_type, size_bytes, extraction_status, extracted_text)
    VALUES ($1, $2, $3, $4, $5, 'application/pdf', 1200, 'complete', $6) RETURNING id`, [user, conversationId, kind, name, randomUUID(), text]);
  return rows[0].id;
}

// The router alone, on a clock the test moves.
async function atTime(t, start, options = {}) {
  const clock = { now: new Date(start) };
  const application = express();
  application.use(express.json({ limit: "1mb" }));
  application.use("/api/study", createStudyRouter({ now: () => clock.now, perMinute: 10_000, ...options }));
  application.use((error, _req, res, _next) => res.status(500).json({ error: "Something went wrong. Please try again.", seen: error.message }));
  const call = await serve(t, application);
  const answer = async (user, entryId, correct, extra = {}) => json(await call("/answers", { method: "POST", user, body: { clientEventId: randomUUID(), entryId, mode: "recall", correct, timeZone: ZONE, ...extra } }));
  return { clock, call, answer };
}
const CARDS = [
  { kind: "card", prompt: "Mitochondria", answer: "Makes most of the cell's ATP", hint: "Energy", source: { name: "Biology notes.pdf", quote: "powerhouse of the cell" } },
  { kind: "card", prompt: "Ribosome", answer: "Builds proteins" },
  { kind: "choice", prompt: "Which makes ATP?", options: ["Nucleus", "Mitochondria"], answer: 1, explanation: "It releases energy from food.", level: "application" },
  { kind: "written", prompt: "Name the molecule that carries energy.", answer: "ATP", accept: ["adenosine triphosphate"], steps: ["Think of what the mitochondria makes."] },
];
const makeSet = async (call, user, extra = {}) => json(await call("/sets", { method: "POST", user, body: { kind: "flashcards", title: "Cells", entries: CARDS, timeZone: ZONE, ...extra } }), 201);

test("the library needs a signed-in account that passed the age check; reading stays open while the terms are pending", async (t) => {
  const call = await serve(t, app);
  assert.equal((await call(`/?${zone}`)).status, 401);
  const child = await person({ ageCheck: "under_16" });
  const refused = await call(`/?${zone}`, { user: child });
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).code, "age_blocked");
  const fresh = await person({ agreed: false });
  assert.equal((await call(`/?${zone}`, { user: fresh })).status, 200);
  assert.equal((await json(await call("/subjects", { method: "POST", user: fresh, body: { name: "Biology", timeZone: ZONE } }), 403)).code, "agreements_required");
  const ready = await person();
  const response = await call(`/?${zone}`, { user: ready });
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const library = await json(response);
  assert.deepEqual([library.subjects, library.sets, library.materials, library.suggestions, library.later], [[], [], { total: 0, files: [] }, [], 0]);
  assert.equal(library.schedule.length, 14);
  assert.equal(library.profile.enabled, false, "the learning profile is off until it is turned on");
});

test("subjects: made, renamed, given a goal and a date, one of each name, and deleting one keeps its sets", async (t) => {
  const { call } = await atTime(t, "2026-12-23T15:00:00Z");
  const user = await person();
  const { subject } = await json(await call("/subjects", { method: "POST", user, body: { name: "  AP   Biology ", goal: "Pass the unit test", targetDate: "2027-01-10", timeZone: ZONE } }), 201);
  assert.deepEqual([subject.name, subject.goal, subject.targetDate], ["AP Biology", "Pass the unit test", "2027-01-10"]);
  assert.equal((await json(await call("/subjects", { method: "POST", user, body: { name: "ap biology", timeZone: ZONE } }), 409)).code, "name_taken");
  const other = (await json(await call("/subjects", { method: "POST", user, body: { name: "Chemistry", timeZone: ZONE } }), 201)).subject;
  assert.equal((await json(await call(`/subjects/${other.id}`, { method: "PATCH", user, body: { name: "AP Biology", timeZone: ZONE } }), 409)).code, "name_taken");
  const changed = (await json(await call(`/subjects/${subject.id}`, { method: "PATCH", user, body: { targetDate: null, goal: "", timeZone: ZONE } }))).subject;
  assert.deepEqual([changed.name, changed.goal, changed.targetDate], ["AP Biology", null, null]);
  for (const targetDate of ["2026-12-22", "2029-01-01", "2027-02-30", 7]) assert.equal((await json(await call(`/subjects/${subject.id}`, { method: "PATCH", user, body: { targetDate, timeZone: ZONE } }), 400)).code, "bad_date");
  const { set } = await makeSet(call, user, { subjectId: subject.id });
  await gone(await call(`/subjects/${subject.id}`, { method: "DELETE", user }));
  const library = await json(await call(`/?${zone}`, { user }));
  assert.deepEqual(library.subjects.map((item) => item.name), ["Chemistry"]);
  assert.deepEqual(library.sets.map((item) => [item.id, item.subjectId, item.entries]), [[set.id, null, 4]]);
});

test("sets: saved once however often it is sent, read back as written, and refused with a reason instead of being cut short", async (t) => {
  const { call } = await atTime(t, "2026-12-23T15:00:00Z");
  const user = await person();
  const id = randomUUID();
  const chat = await conversation(user);
  const first = await makeSet(call, user, { id, conversationId: chat });
  assert.equal(first.set.conversationId, chat);
  assert.deepEqual(first.entries.map(({ id: _id, setId: _set, progress, ...entry }) => { assert.equal(progress, null); return entry; }), CARDS);
  const again = await json(await call("/sets", { method: "POST", user, body: { id, kind: "flashcards", title: "Cells", entries: CARDS, timeZone: ZONE } }));
  assert.deepEqual(again.entries.map((entry) => entry.id), first.entries.map((entry) => entry.id));
  assert.equal((await json(await call(`/?${zone}`, { user }))).sets.length, 1);

  // A temporary chat, or someone else's, is not remembered as where a set came from.
  const stranger = await person();
  for (const from of [await conversation(user, { temporary: true }), await conversation(stranger)]) assert.equal((await makeSet(call, user, { conversationId: from })).set.conversationId, null);

  const refuse = async (body, code) => assert.equal((await json(await call("/sets", { method: "POST", user, body: { kind: "test", title: "T", entries: CARDS, timeZone: ZONE, ...body } }), 400)).code, code);
  await refuse({ entries: [] }, "empty");
  await refuse({ entries: Array.from({ length: 201 }, () => CARDS[1]) }, "too_many");
  await refuse({ title: "x".repeat(121) }, "too_long");
  await refuse({ entries: [{ kind: "card", prompt: "x".repeat(601), answer: "y" }] }, "too_long");
  await refuse({ entries: [{ kind: "choice", prompt: "Q", options: ["a", "b"], answer: 2 }] }, "bad_request");
  await refuse({ entries: [{ kind: "script", prompt: "Q", answer: "A" }] }, "bad_request");
  await refuse({ kind: "deck" }, "bad_request");
  await refuse({ timeZone: "Mars/Base" }, "bad_time_zone");
  assert.equal((await makeSet(call, user, { entries: Array.from({ length: 200 }, () => CARDS[1]) })).entries.length, 200);
});

test("notes: written, edited and moved; only a note has a body", async (t) => {
  const { call } = await atTime(t, "2026-12-23T15:00:00Z");
  const user = await person();
  const { subject } = await json(await call("/subjects", { method: "POST", user, body: { name: "History", timeZone: ZONE } }), 201);
  const { set } = await json(await call("/sets", { method: "POST", user, body: { kind: "note", title: "Causes", body: "One\r\nTwo \u0000", timeZone: ZONE } }), 201);
  assert.equal(set.body, "One\nTwo");
  const saved = await json(await call(`/sets/${set.id}`, { method: "PATCH", user, body: { body: "Three", title: "Causes of the war", subjectId: subject.id, timeZone: ZONE } }));
  assert.deepEqual([saved.set.body, saved.set.title, saved.set.subjectId, saved.entries], ["Three", "Causes of the war", subject.id, []]);
  assert.equal((await json(await call(`/?${zone}`, { user }))).sets[0].excerpt, "Three");
  assert.equal((await json(await call(`/sets/${set.id}`, { method: "PATCH", user, body: { body: " ", timeZone: ZONE } }), 400)).code, "empty");
  const cards = await makeSet(call, user);
  assert.equal((await call(`/sets/${cards.set.id}`, { method: "PATCH", user, body: { body: "No", timeZone: ZONE } })).status, 400);
});

test("a card can be corrected, added or removed without losing what was answered", async (t) => {
  const { call, answer } = await atTime(t, "2026-12-23T15:00:00Z");
  const [user, stranger] = [await person(), await person()];
  const { set, entries } = await makeSet(call, user);
  await answer(user, entries[1].id, true);
  const send = (method, path, body, who = user) => call(path, { method, user: who, body: { timeZone: ZONE, ...body } });
  const fixed = await json(await send("PATCH", `/entries/${entries[1].id}`, { entry: { kind: "card", prompt: "Ribosome", answer: "Builds proteins from amino acids" } }));
  assert.deepEqual([fixed.entries[1].answer, fixed.entries[1].progress.step], ["Builds proteins from amino acids", 1]);
  assert.equal((await send("PATCH", `/entries/${entries[1].id}`, { entry: { kind: "card", prompt: "Ribosome" } })).status, 400);
  const more = await json(await send("POST", `/sets/${set.id}/entries`, { entries: [{ kind: "card", prompt: "Lysosome", answer: "Breaks down waste" }] }), 201);
  assert.deepEqual(more.entries.map((entry) => entry.prompt), [...CARDS.map((card) => card.prompt), "Lysosome"]);
  assert.equal((await json(await send("POST", `/sets/${set.id}/entries`, { entries: Array.from({ length: 196 }, () => CARDS[1]) }), 409)).code, "limit_reached");
  assert.deepEqual((await json(await send("DELETE", `/entries/${entries[0].id}`))).entries.length, 4);
  for (const [method, path, body] of [["PATCH", `/entries/${entries[1].id}`, { entry: CARDS[1] }], ["DELETE", `/entries/${entries[1].id}`], ["POST", `/sets/${set.id}/entries`, { entries: [CARDS[1]] }]]) assert.equal((await send(method, path, body, stranger)).status, 404, `${method} ${path}`);
});

test("review: new cards come first in order, answers are spaced out, a miss comes back tomorrow, and a hint does not move a card up", async (t) => {
  const { clock, call, answer } = await atTime(t, "2026-12-23T15:00:00Z");
  const user = await person();
  const { set, entries } = await makeSet(call, user);
  const [a, b, c, d] = entries.map((entry) => entry.id);
  const review = async (extra = "") => json(await call(`/review?${zone}${extra}`, { user }));
  let now = await review("&fresh=3");
  assert.deepEqual([now.due.length, now.fresh.map((entry) => entry.id), now.freshLeft], [0, [a, b, c], 1]);
  assert.equal(now.fresh[0].setTitle, "Cells");

  assert.deepEqual((await answer(user, a, true)).entry.progress, { step: 1, lastCorrect: true, answeredOn: "2026-12-23", dueOn: "2026-12-24" });
  assert.equal((await answer(user, a, true)).entry.progress.step, 1, "the same day again does not count twice");
  assert.equal((await answer(user, b, true, { hinted: true })).entry.progress.step, 0);
  assert.deepEqual((await answer(user, c, false)).entry.progress, { step: 0, lastCorrect: false, answeredOn: "2026-12-23", dueOn: "2026-12-24" });
  now = await review();
  assert.deepEqual([now.due.length, now.fresh.map((entry) => entry.id)], [0, [d]]);

  clock.now = new Date("2026-12-25T15:00:00Z");
  now = await review();
  assert.deepEqual(now.due.map((entry) => entry.id).sort(), [a, b, c].sort());
  assert.equal((await answer(user, a, true)).entry.progress.dueOn, "2026-12-28", "three days after the second right answer");
  const library = await json(await call(`/?${zone}`, { user }));
  const [listed] = library.sets;
  assert.deepEqual([listed.entries, listed.fresh, listed.due, listed.lastRight, listed.lastWrong, listed.nextDueOn], [4, 1, 2, 2, 1, "2026-12-28"]);
  assert.deepEqual(library.schedule.filter((day) => day.count), [{ date: "2026-12-25", count: 2 }, { date: "2026-12-28", count: 1 }]);
  // The evidence is the first answer to each card each day: a, b and c, then a two days later. Two of the four were right without a hint.
  assert.deepEqual([listed.recent.answers, listed.recent.unaided, listed.recent.lastOn], [4, 2, "2026-12-25"]);
  assert.deepEqual(listed.recent.levels, [{ level: "application", answers: 1, unaided: 0 }]);
  assert.deepEqual((await review(`&setId=${set.id}`)).due.length, 2);

  await gone(await call(`/sets/${set.id}/answers`, { method: "DELETE", user }));
  now = await review();
  assert.deepEqual([now.due.length, now.fresh.length], [0, 4]);
});

test("a subject's date brings reviews forward to the day before it, and changing the date changes nothing that was answered", async (t) => {
  const { clock, call, answer } = await atTime(t, "2026-12-23T15:00:00Z");
  const user = await person();
  const { subject } = await json(await call("/subjects", { method: "POST", user, body: { name: "Physics", targetDate: "2026-12-30", timeZone: ZONE } }), 201);
  const { entries } = await makeSet(call, user, { subjectId: subject.id });
  await answer(user, entries[0].id, true);
  clock.now = new Date("2026-12-24T15:00:00Z"); await answer(user, entries[0].id, true);
  clock.now = new Date("2026-12-27T15:00:00Z");
  assert.equal((await answer(user, entries[0].id, true)).entry.progress.dueOn, "2026-12-29", "seven days would be after the test");
  await json(await call(`/subjects/${subject.id}`, { method: "PATCH", user, body: { targetDate: null, timeZone: ZONE } }));
  const review = await json(await call(`/review?${zone}&subjectId=${subject.id}`, { user }));
  assert.equal(review.due.length, 0);
  assert.equal((await json(await call(`/?${zone}`, { user }))).sets[0].nextDueOn, "2027-01-03");
});

test("an answer is saved once, and the latest one can be taken back exactly", async (t) => {
  const { clock, call, answer } = await atTime(t, "2026-12-23T15:00:00Z");
  const user = await person();
  const { entries } = await makeSet(call, user);
  const entry = entries[0].id;
  const [one, two] = [randomUUID(), randomUUID()];
  await answer(user, entry, true, { clientEventId: one });
  await answer(user, entry, true, { clientEventId: one });
  assert.equal((await client.query("SELECT count(*)::int AS n FROM study_answers WHERE entry_id = $1", [entry])).rows[0].n, 1);
  assert.equal((await json(await call("/answers", { method: "POST", user, body: { clientEventId: one, entryId: entry, mode: "recall", correct: false, timeZone: ZONE } }), 409)).code, "event_reused");
  clock.now = new Date("2026-12-24T15:00:00Z");
  await answer(user, entry, false, { clientEventId: two });
  const undo = (id, status = 200) => call(`/answers/${id}`, { method: "DELETE", user, body: { timeZone: ZONE } }).then((response) => json(response, status));
  assert.equal((await undo(one, 409)).code, "not_latest");
  const back = await undo(two);
  assert.deepEqual([back.undone, back.entry.progress], [true, { step: 1, lastCorrect: true, answeredOn: "2026-12-23", dueOn: "2026-12-24" }]);
  assert.deepEqual((await undo(two)).entry.progress, back.entry.progress, "twice is the same as once");
  assert.equal((await undo(one)).entry.progress, null);
  const [set] = (await json(await call(`/?${zone}`, { user }))).sets;
  assert.deepEqual([set.recent.answers, set.fresh], [0, 4], "an answer taken back is not evidence");
});

test("another account's library cannot be read, changed, answered, emptied or guessed at", async (t) => {
  const { call } = await atTime(t, "2026-12-23T15:00:00Z", { documents: async (userId, id) => (await client.query("SELECT original_name AS \"originalName\", extracted_text AS \"extractedText\" FROM attachments WHERE user_id = $1 AND conversation_id = $2", [userId, id])).rows });
  const [owner, stranger] = [await person(), await person()];
  const { subject } = await json(await call("/subjects", { method: "POST", user: owner, body: { name: "Private", timeZone: ZONE } }), 201);
  const { set, entries } = await makeSet(call, owner, { subjectId: subject.id });
  const chat = await conversation(owner);
  const attachment = await file(owner, chat);
  const body = { timeZone: ZONE };
  const missing = [
    ["GET", `/sets/${set.id}?${zone}`], ["PATCH", `/sets/${set.id}`, { ...body, title: "Mine" }], ["DELETE", `/sets/${set.id}`], ["DELETE", `/sets/${set.id}/answers`], ["GET", `/review?${zone}&setId=${set.id}`],
    ["PATCH", `/subjects/${subject.id}`, { ...body, name: "Mine" }], ["DELETE", `/subjects/${subject.id}`], ["PATCH", `/materials/${attachment}`, { subjectId: null }],
    ["POST", "/answers", { ...body, clientEventId: randomUUID(), entryId: entries[0].id, mode: "recall", correct: true }],
    ["POST", "/sets", { ...body, id: set.id, kind: "flashcards", title: "Mine", entries: CARDS }], ["POST", "/sets", { ...body, kind: "flashcards", title: "Mine", entries: CARDS, subjectId: subject.id }],
  ];
  for (const [method, path, sent] of missing) assert.equal((await call(path, { method, user: stranger, body: sent })).status, 404, `${method} ${path}`);
  assert.deepEqual((await json(await call(`/review?${zone}&subjectId=${subject.id}`, { user: stranger }))).fresh, []);
  assert.deepEqual((await json(await call("/source-check", { method: "POST", user: stranger, body: { conversationId: chat, sources: [{ quote: "powerhouse of the cell" }] } }))).results, [{ status: "none" }]);
  await gone(await call("/", { method: "DELETE", user: stranger }));
  const kept = await json(await call(`/sets/${set.id}?${zone}`, { user: owner }));
  assert.deepEqual([kept.set.title, kept.set.subjectId, kept.entries.length], ["Cells", subject.id, 4]);
});

test("files: a person's own study documents are listed, put under a subject, and a quotation is checked against their words", async (t) => {
  const { call } = await atTime(t, "2026-12-23T15:00:00Z", { documents: async (userId, id) => (await client.query("SELECT original_name AS \"originalName\", extracted_text AS \"extractedText\" FROM attachments WHERE user_id = $1 AND conversation_id = $2", [userId, id])).rows });
  const user = await person();
  const chat = await conversation(user, { title: "Unit 3" });
  const document = await file(user, chat);
  await file(user, chat, { kind: "image" });
  await file(user, await conversation(user, { mode: "chat" }), { name: "Not study.pdf" });
  await file(user, await conversation(user, { temporary: true }), { name: "Temporary.pdf" });
  const { subject } = await json(await call("/subjects", { method: "POST", user, body: { name: "Biology", timeZone: ZONE } }), 201);
  await gone(await call(`/materials/${document}`, { method: "PATCH", user, body: { subjectId: subject.id } }));
  const { materials } = await json(await call(`/?${zone}`, { user }));
  assert.equal(materials.total, 1);
  assert.deepEqual(materials.files.map((item) => [item.id, item.name, item.subjectId, item.conversation]), [[document, "Biology notes.pdf", subject.id, { id: chat, title: "Unit 3" }]]);
  await gone(await call(`/materials/${document}`, { method: "PATCH", user, body: { subjectId: null } }));
  assert.equal((await json(await call(`/?${zone}`, { user }))).materials.files[0].subjectId, null);
  const { results } = await json(await call("/source-check", { method: "POST", user, body: { conversationId: chat, sources: [{ quote: "The mitochondria is the Powerhouse of the cell." }, { quote: "The nucleus stores the genome" }, { quote: "ATP" }, {}] } }));
  assert.deepEqual(results, [{ status: "found", file: "Biology notes.pdf" }, { status: "missing" }, { status: "short" }, { status: "short" }]);
});

test("saving cards from a session records whether each quotation was in its files; the app cannot claim it", async (t) => {
  const { call } = await atTime(t, "2026-12-23T15:00:00Z", { documents: async (userId, id) => (await client.query("SELECT original_name AS \"originalName\", extracted_text AS \"extractedText\" FROM attachments WHERE user_id = $1 AND conversation_id = $2", [userId, id])).rows });
  const user = await person();
  const chat = await conversation(user, { title: "Unit 4" });
  assert.equal((await json(await call(`/?${zone}`, { user }))).lastSession, null, "a session with nothing in it is not one to go back to");
  await client.query("INSERT INTO messages (conversation_id, role, content) VALUES ($1, 'user', 'Hello')", [chat]);
  await file(user, chat);
  const card = (quote, extra = {}) => ({ kind: "card", prompt: "Q", answer: "A", source: { name: "notes", quote, ...extra } });
  const { entries } = await makeSet(call, user, { conversationId: chat, entries: [card("powerhouse of the cell"), card("words nobody wrote down", { found: true }), card("short"), CARDS[1]] });
  assert.deepEqual(entries.map((entry) => entry.source), [{ name: "Biology notes.pdf", quote: "powerhouse of the cell", found: true }, { name: "notes", quote: "words nobody wrote down", found: false }, { name: "notes", quote: "short" }, undefined]);
  assert.deepEqual((await makeSet(call, user, { entries: [card("anything at all", { found: true })] })).entries[0].source, { name: "notes", quote: "anything at all" });
  const { lastSession } = await json(await call(`/?${zone}`, { user }));
  assert.deepEqual([lastSession.id, lastSession.title], [chat, "Unit 4"]);
});

test("learning profile: off at first, suggests only after two of the same, changes nothing until accepted, and can be cleared", async (t) => {
  const { call } = await atTime(t, "2026-12-23T15:00:00Z");
  const user = await person();
  const feedback = (signal) => call("/feedback", { method: "POST", user, body: { signal } }).then((response) => json(response));
  assert.equal((await feedback("too_fast")).counted, false);
  assert.deepEqual((await client.query("SELECT 1 FROM study_profiles WHERE user_id = $1", [user])).rows, [], "nothing is kept while it is off");
  const patch = (body, status = 200) => call("/profile", { method: "PATCH", user, body }).then((response) => json(response, status));
  await patch({ enabled: true, goals: "Pass AP Biology" });
  assert.deepEqual((await feedback("too_fast")).suggestions, []);
  const second = await feedback("too_fast");
  assert.deepEqual(second.suggestions, [{ id: "too_fast", count: 2, field: "pace", value: "slower", suggestion: "Go slower in Study?" }]);
  assert.equal(second.profile.pace, null, "a suggestion changes nothing by itself");
  const accepted = await patch({ pace: "slower", clearFeedback: ["too_fast"] });
  assert.deepEqual([accepted.profile.pace, accepted.profile.goals, accepted.suggestions], ["slower", "Pass AP Biology", []]);
  await feedback("too_basic"); await feedback("too_basic");
  assert.deepEqual((await feedback("too_basic")).suggestions, [], "a choice they made is not second-guessed");
  for (const [body, code] of [[{ goals: "Call me on 555 123 4567" }, "sensitive"], [{ knowledge: "x".repeat(301) }, "too_long"], [{ style: "visual" }, "bad_study_profile"], [{ pace: "warp" }, "bad_study_profile"], [{}, "bad_study_profile"]]) assert.equal((await patch(body, 400)).code, code);
  assert.equal((await call("/feedback", { method: "POST", user, body: { signal: "boring" } })).status, 400);
  await patch({ enabled: false });
  assert.equal((await feedback("too_long")).counted, false, "off keeps the profile but adds nothing");
  assert.equal((await loadStudyProfile(db, user)).goals, "Pass AP Biology");
  assert.equal((await json(await call("/profile", { method: "DELETE", user }))).profile.goals, "");
  assert.deepEqual((await client.query("SELECT 1 FROM study_profiles WHERE user_id = $1", [user])).rows, []);
});

test("export has everything; emptying the library keeps the profile; deleting the account leaves nothing", async (t) => {
  const { call, answer } = await atTime(t, "2026-12-23T15:00:00Z");
  const [user, other] = [await person(), await person()];
  for (const who of [user, other]) {
    const { subject } = await json(await call("/subjects", { method: "POST", user: who, body: { name: "Biology", timeZone: ZONE } }), 201);
    const { entries } = await makeSet(call, who, { subjectId: subject.id });
    await json(await call("/sets", { method: "POST", user: who, body: { kind: "note", title: "Mine", body: "All of it", timeZone: ZONE } }), 201);
    await gone(await call(`/materials/${await file(who, await conversation(who))}`, { method: "PATCH", user: who, body: { subjectId: subject.id } }));
    await answer(who, entries[0].id, true, { hinted: true, selfMarked: true });
    await json(await call("/profile", { method: "PATCH", user: who, body: { enabled: true, goals: "Learn" } }));
  }
  const response = await call("/export", { user });
  assert.match(response.headers.get("content-disposition"), /vibhavgpt-study-library\.json/);
  const exported = await json(response);
  assert.deepEqual([exported.subjects.length, exported.sets.length, exported.files.length, exported.learningProfile.goals], [1, 2, 1, "Learn"]);
  assert.deepEqual(exported.sets.find((set) => set.kind === "note").body, "All of it");
  const cards = exported.sets.find((set) => set.kind === "flashcards").entries;
  assert.deepEqual([cards.length, cards[0].prompt, cards[0].source, cards[0].progress.step], [4, "Mitochondria", CARDS[0].source, 0]);
  assert.deepEqual(exported.answers.map(({ mode, correct, hinted, selfMarked, answeredOn }) => [mode, correct, hinted, selfMarked, answeredOn]), [["recall", true, true, true, "2026-12-23"]]);
  assert.doesNotMatch(JSON.stringify(exported), new RegExp(`${other}|user_id`));

  await gone(await call("/", { method: "DELETE", user }));
  const emptied = await studyForExport(user, db);
  assert.deepEqual([emptied.subjects, emptied.sets, emptied.answers, emptied.files, emptied.learningProfile.goals], [[], [], [], [], "Learn"]);
  await deleteAccountData(db, other);
  for (const table of ["study_subjects", "study_sets", "study_progress", "study_answers", "study_materials", "study_profiles"]) assert.deepEqual((await client.query(`SELECT 1 FROM ${table} WHERE user_id = $1`, [other])).rows, [], table);
  assert.deepEqual((await client.query("SELECT 1 FROM study_entries e LEFT JOIN study_sets s ON s.id = e.set_id WHERE s.id IS NULL")).rows, []);
});

test("an unexpected database error never carries a learner's words", async (t) => {
  const failing = { execute: async () => { throw Object.assign(new Error("Failed query: params: my secret note"), { code: "XX000" }); }, transaction: async (work) => work(failing) };
  const { call } = await atTime(t, "2026-12-23T15:00:00Z", { database: failing });
  const body = await json(await call("/sets", { method: "POST", user: "anyone", body: { kind: "note", title: "T", body: "my secret note", timeZone: ZONE } }), 500);
  assert.equal(body.seen, "Study library request failed.");
});

test("the migration only adds its own tables, and can be taken back and applied again", async () => {
  const read = (name) => readFile(new URL(`../drizzle/${name}`, import.meta.url), "utf8");
  const [up, down] = [await read("0071_study_library.sql"), await read("down/0071_study_library.down.sql")];
  assert.doesNotMatch(up.replace(/--.*$/gm, ""), /\b(DROP|TRUNCATE|UPDATE|ALTER)\b|DELETE FROM/i);
  const own = new PGlite();
  const tables = async () => (await own.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1")).rows.map((row) => row.table_name);
  try {
    await own.exec("CREATE TABLE conversations (id uuid PRIMARY KEY); CREATE TABLE attachments (id uuid PRIMARY KEY);");
    await own.exec(up);
    assert.deepEqual(await tables(), ["attachments", "conversations", "study_answers", "study_entries", "study_materials", "study_profiles", "study_progress", "study_sets", "study_subjects"]);
    await own.exec(down);
    assert.deepEqual(await tables(), ["attachments", "conversations"]);
    await own.exec(up);
  } finally { await own.close(); }
});
