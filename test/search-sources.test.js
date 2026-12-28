// frontend/src/search-answers.js: the sources of an unstored web-searched answer are kept with it in this tab, under the same rules as
// the answer: by message and conversation, for the signed-in account only, sessionStorage only, capped, and never throwing.
// A fresh module import stands in for a page reload.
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
const load = () => import(`../frontend/src/search-answers.js?sources=${(loads += 1)}`);
const { sourcesByNumber } = await import("../frontend/src/citations.js");

const SOURCES = [
  { n: 1, title: "Chipmaker unveils processor", url: "https://news.example/chip", domain: "news.example", publishedDate: "2026-12-18", cited: true },
  { n: 2, title: "Startup raises round", url: "https://biz.example/round", domain: "biz.example", publishedDate: null, cited: true },
  { n: 4, title: "Not cited page", url: "https://other.example/x", domain: "other.example", publishedDate: null, cited: false },
];
const reply = (n, conversationId = "conv-a", sources = SOURCES) => ({ transientSearch: true, messageId: `msg-${n}`, conversationId, reply: `Chips [1] and money [2], answer ${n}.`, sources });

let local;
beforeEach(() => {
  globalThis.sessionStorage = fakeStorage();
  local = fakeStorage();
  globalThis.localStorage = local;
});

test("a reload keeps the answer and its sources, with the numbers its [n] marks cite", async () => {
  const first = await load();
  first.claimSearchAnswers("user-1");
  first.rememberSearchAnswer(reply(1));
  const reloaded = await load();
  reloaded.claimSearchAnswers("user-1");
  assert.match(reloaded.searchAnswer("msg-1", "conv-a"), /Chips \[1\] and money \[2\]/);
  const sources = reloaded.searchSources("msg-1", "conv-a");
  assert.deepEqual(sources, SOURCES);
  const byNumber = sourcesByNumber(sources);
  assert.equal(byNumber.get(1).href, "https://news.example/chip");
  assert.equal(byNumber.get(2).href, "https://biz.example/round");
  assert.equal(byNumber.get(4).href, "https://other.example/x", "a gap in the numbers stays a gap: [4] is still the fourth source");
  assert.equal(byNumber.has(3), false);
  assert.equal(local.data.size, 0, "nothing in localStorage");
});

test("sources are never shown under another conversation, and a copy cannot change what is kept", async () => {
  const store = await load();
  store.claimSearchAnswers("user-1");
  store.rememberSearchAnswer(reply(1));
  assert.deepEqual(store.searchSources("msg-1", "conv-b"), []);
  assert.deepEqual(store.searchSources("msg-1", undefined), []);
  store.searchSources("msg-1", "conv-a")[0].url = "https://evil.example";
  assert.equal(store.searchSources("msg-1", "conv-a")[0].url, "https://news.example/chip");
});

test("signing out or another account clears the sources with the answers", async () => {
  const store = await load();
  store.claimSearchAnswers("user-1");
  store.rememberSearchAnswer(reply(1));
  store.claimSearchAnswers("user-2");
  assert.deepEqual(store.searchSources("msg-1", "conv-a"), []);
  store.rememberSearchAnswer(reply(2));
  store.clearSearchAnswers();
  assert.deepEqual(store.searchSources("msg-2", "conv-a"), []);
  assert.equal(sessionStorage.data.has(KEY), false);
  const reloaded = await load();
  reloaded.claimSearchAnswers("user-2");
  assert.deepEqual(reloaded.searchSources("msg-2", "conv-a"), []);
});

test("blocked or full storage keeps the sources in memory for this page and throws nothing", async () => {
  globalThis.sessionStorage = fakeStorage({ failWrites: true, failReads: true });
  const store = await load();
  assert.doesNotThrow(() => store.claimSearchAnswers("user-1"));
  assert.doesNotThrow(() => store.rememberSearchAnswer(reply(1)));
  assert.equal(store.searchSources("msg-1", "conv-a").length, 3);
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get() { throw new Error("SecurityError"); } });
  const blocked = await load();
  assert.doesNotThrow(() => blocked.claimSearchAnswers("user-1"));
  assert.doesNotThrow(() => blocked.rememberSearchAnswer(reply(2)));
  assert.equal(blocked.searchSources("msg-2", "conv-a").length, 3);
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, writable: true, value: fakeStorage() });
});

test("only web links with a number are kept, each field bounded, at most 20 per answer; the answer cap still holds", async () => {
  const store = await load();
  store.claimSearchAnswers("user-1");
  const many = Array.from({ length: 30 }, (_, i) => ({ n: i + 1, title: "t".repeat(1000), url: `https://s.example/${i}`, domain: "s.example" }));
  store.rememberSearchAnswer(reply(1, "conv-a", [{ n: 1, url: "javascript:alert(1)" }, { url: "https://no-number.example" }, ...many]));
  const kept = store.searchSources("msg-1", "conv-a");
  assert.ok(kept.length <= store.SEARCH_SOURCES_LIMIT);
  assert.ok(kept.every((source) => source.url.startsWith("https://s.example/") && source.title.length <= 300));
  for (let i = 2; i <= store.SEARCH_ANSWERS_LIMIT + 1; i += 1) store.rememberSearchAnswer(reply(i));
  assert.deepEqual(store.searchSources("msg-1", "conv-a"), [], "the oldest answer and its sources go together");
});

test("an answer kept before sources were kept still loads, with no sources", async () => {
  sessionStorage.setItem(KEY, JSON.stringify({ v: 1, owner: "user-1", entries: [["msg-old", { conversationId: "conv-a", text: "Old answer" }]] }));
  const store = await load();
  store.claimSearchAnswers("user-1");
  assert.equal(store.searchAnswer("msg-old", "conv-a"), "Old answer");
  assert.deepEqual(store.searchSources("msg-old", "conv-a"), []);
});

test("late background search completions cannot cross sign-out or account changes", async () => {
  const store = await load();
  store.claimSearchAnswers("a");
  const complete = store.searchAnswerWriter();
  store.claimSearchAnswers("a");
  complete(reply(1));
  assert.equal(store.searchSources("msg-1", "conv-a").length, 3);
  store.claimSearchAnswers("b");
  complete(reply(2));
  assert.equal(store.searchAnswer("msg-2", "conv-a"), "");
  store.clearSearchAnswers();
  store.claimSearchAnswers("a");
  complete(reply(3));
  assert.deepEqual(store.searchSources("msg-3", "conv-a"), []);
  assert.doesNotMatch(sessionStorage.getItem(KEY), /Chips|news\.example/);
});

test("storage pressure preserves complete recent pairs and never restores an obsolete snapshot", async () => {
  const store = await load();
  store.claimSearchAnswers("a");
  store.rememberSearchAnswer(reply(1));
  let limit = sessionStorage.getItem(KEY).length;
  const write = sessionStorage.setItem.bind(sessionStorage);
  sessionStorage.setItem = (key, data) => {
    if (data.length > limit) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
    write(key, data);
  };
  store.rememberSearchAnswer(reply(2));
  assert.equal(store.searchSources("msg-1", "conv-a").length, 3);
  const refreshed = await load();
  refreshed.claimSearchAnswers("a");
  assert.equal(refreshed.searchAnswer("msg-1", "conv-a"), "");
  assert.deepEqual(refreshed.searchSources("msg-2", "conv-a"), SOURCES);
  limit = 0;
  store.rememberSearchAnswer({ ...reply(2), reply: "Corrected" });
  assert.equal(store.searchAnswer("msg-2", "conv-a"), "Corrected");
  assert.equal(sessionStorage.getItem(KEY), null);
});

test("cited pages survive the source limit and URLs are never truncated or relabeled", async () => {
  const store = await load();
  store.claimSearchAnswers("a");
  const sources = Array.from({ length: 25 }, (_, i) => ({
    n: i + 1, url: "https://www.news.example/" + i, domain: "other.example", cited: i === 24,
  }));
  const bad = [
    { n: 25, url: "https://other.example" },
    { n: 26, url: "https://user@other.example/" },
    { n: 27, url: "https://other.example/" + "a".repeat(2001) },
  ];
  store.rememberSearchAnswer(reply(1, "conv-a", [...sources, ...bad]));
  store.rememberSearchAnswer(reply(2, "conv-a", bad.slice(1)));
  const refreshed = await load();
  refreshed.claimSearchAnswers("a");
  const kept = refreshed.searchSources("msg-1", "conv-a");
  assert.equal(kept.length, 20);
  assert.equal(kept.at(-1).n, 25);
  assert.equal(kept.at(-1).domain, "news.example");
  assert.equal(kept.at(-1).url, sources[24].url);
  assert.deepEqual(refreshed.searchSources("msg-2", "conv-a"), []);
  assert.equal(sourcesByNumber([bad[1]]).size, 0);
});
