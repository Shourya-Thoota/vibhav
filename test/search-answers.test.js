// frontend/src/search-answers.js: unstored web-searched answers kept by this tab (sessionStorage) until it is closed. A fresh module
// import stands in for a page reload; the fake storages record every write so nothing reaches localStorage.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";

const KEY = "vibhavgpt-search-answers";
let loads = 0;

function fakeStorage({ failWrites = false, failReads = false } = {}) {
  const data = new Map();
  return {
    data,
    getItem(key) { if (failReads) throw new Error("blocked"); return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { if (failWrites) throw Object.assign(new Error("full"), { name: "QuotaExceededError" }); data.set(key, String(value)); },
    removeItem(key) { if (failWrites) throw new Error("blocked"); data.delete(key); },
  };
}

// Each import is a new page load reading the same tab's storage.
const load = () => import(`../frontend/src/search-answers.js?load=${(loads += 1)}`);
const reply = (n, conversationId = "conv-a") => ({ transientSearch: true, messageId: `msg-${n}`, conversationId, reply: `Answer ${n}` });

let local;
beforeEach(() => {
  globalThis.sessionStorage = fakeStorage();
  local = fakeStorage();
  globalThis.localStorage = local;
});

test("an answer kept in one page load is there after a reload, for its own conversation only", async () => {
  const first = await load();
  first.claimSearchAnswers("user-1");
  first.rememberSearchAnswer(reply(1));
  assert.equal(first.searchAnswer("msg-1", "conv-a"), "Answer 1");
  const reloaded = await load();
  reloaded.claimSearchAnswers("user-1");
  assert.equal(reloaded.searchAnswer("msg-1", "conv-a"), "Answer 1");
  assert.equal(reloaded.searchAnswer("msg-1", "conv-b"), "", "never shown under another conversation");
  assert.equal(reloaded.searchAnswer("msg-1", undefined), "");
  assert.equal(local.data.size, 0, "nothing in localStorage");
});

test("only unstored web-searched replies with a message and conversation are kept, and only while signed in", async () => {
  const m = await load();
  m.rememberSearchAnswer(reply(1));
  assert.equal(m.searchAnswer("msg-1", "conv-a"), "", "not before an account is known");
  m.claimSearchAnswers("user-1");
  m.rememberSearchAnswer({ ...reply(2), transientSearch: false });
  m.rememberSearchAnswer({ ...reply(3), messageId: null });
  m.rememberSearchAnswer({ ...reply(4), conversationId: "" });
  m.rememberSearchAnswer({ ...reply(5), reply: undefined });
  for (const n of [2, 3, 4, 5]) assert.equal(m.searchAnswer(`msg-${n}`, "conv-a"), "");
  assert.equal(globalThis.sessionStorage.data.has(KEY), true);
  assert.deepEqual(JSON.parse(globalThis.sessionStorage.data.get(KEY)).entries, []);
});

test("the newest 50 answers are kept, in memory and in storage", async () => {
  const m = await load();
  m.claimSearchAnswers("user-1");
  for (let n = 1; n <= 60; n += 1) m.rememberSearchAnswer(reply(n));
  assert.equal(m.searchAnswer("msg-10", "conv-a"), "");
  assert.equal(m.searchAnswer("msg-11", "conv-a"), "Answer 11");
  assert.equal(m.searchAnswer("msg-60", "conv-a"), "Answer 60");
  const saved = JSON.parse(globalThis.sessionStorage.data.get(KEY));
  assert.equal(saved.entries.length, m.SEARCH_ANSWERS_LIMIT);
  assert.equal(saved.entries[0][0], "msg-11");
  // An over-long stored list (written by an older page) is trimmed when read.
  globalThis.sessionStorage.data.set(KEY, JSON.stringify({ v: 1, owner: "user-1", entries: Array.from({ length: 80 }, (_, i) => [`old-${i}`, { conversationId: "conv-a", text: `Old ${i}` }]) }));
  const reloaded = await load();
  reloaded.claimSearchAnswers("user-1");
  assert.equal(reloaded.searchAnswer("old-29", "conv-a"), "");
  assert.equal(reloaded.searchAnswer("old-30", "conv-a"), "Old 30");
});

test("signing out clears the kept answers, in memory and in storage", async () => {
  const m = await load();
  m.claimSearchAnswers("user-1");
  m.rememberSearchAnswer(reply(1));
  m.clearSearchAnswers();
  assert.equal(m.searchAnswer("msg-1", "conv-a"), "");
  assert.equal(globalThis.sessionStorage.data.has(KEY), false);
  // The signed-out app (no account) clears them too.
  m.claimSearchAnswers("user-1");
  m.rememberSearchAnswer(reply(2));
  m.claimSearchAnswers(null);
  assert.equal(m.searchAnswer("msg-2", "conv-a"), "");
  assert.equal(globalThis.sessionStorage.data.has(KEY), false);
  const reloaded = await load();
  reloaded.claimSearchAnswers("user-1");
  assert.equal(reloaded.searchAnswer("msg-2", "conv-a"), "");
});

test("another account in the same tab never sees the first account's answers", async () => {
  const first = await load();
  first.claimSearchAnswers("user-1");
  first.rememberSearchAnswer(reply(1));
  const reloaded = await load();
  reloaded.claimSearchAnswers("user-2");
  assert.equal(reloaded.searchAnswer("msg-1", "conv-a"), "");
  assert.equal(JSON.parse(globalThis.sessionStorage.data.get(KEY)).owner, "user-2");
  assert.doesNotMatch(globalThis.sessionStorage.data.get(KEY), /Answer 1/);
  // And the same in one page load, when the account changes without a reload.
  reloaded.rememberSearchAnswer(reply(2));
  reloaded.claimSearchAnswers("user-3");
  assert.equal(reloaded.searchAnswer("msg-2", "conv-a"), "");
});

test("storage that is full, blocked or missing never throws: this page keeps its copy in memory", async () => {
  globalThis.sessionStorage = fakeStorage({ failWrites: true, failReads: true });
  const blocked = await load();
  assert.doesNotThrow(() => blocked.claimSearchAnswers("user-1"));
  assert.doesNotThrow(() => blocked.rememberSearchAnswer(reply(1)));
  assert.equal(blocked.searchAnswer("msg-1", "conv-a"), "Answer 1");
  assert.doesNotThrow(() => blocked.clearSearchAnswers());
  delete globalThis.sessionStorage;
  const none = await load();
  none.claimSearchAnswers("user-1");
  none.rememberSearchAnswer(reply(2));
  assert.equal(none.searchAnswer("msg-2", "conv-a"), "Answer 2");
  // Unreadable stored text starts empty instead of throwing.
  globalThis.sessionStorage = fakeStorage();
  globalThis.sessionStorage.data.set(KEY, "{not json");
  const garbled = await load();
  garbled.claimSearchAnswers("user-1");
  assert.equal(garbled.searchAnswer("msg-1", "conv-a"), "");
});
