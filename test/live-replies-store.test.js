// The page's record of replies still being written (frontend/src/live-replies.js): what the "reply in progress" indicator offers.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { backgroundReplies, backgroundReply, createLiveReplies } from "../frontend/src/live-replies.js";

let dismissSettledConversation, dismissSettledReply, repliesToAskAbout, settledRepliesSnapshot, liveRepliesSnapshot, liveReplyForConversation, seedLiveReplies, trackLiveReply, untrackLiveReply;
beforeEach(() => {
  ({ dismissSettledConversation, dismissSettledReply, repliesToAskAbout, settledRepliesSnapshot, liveRepliesSnapshot, liveReplyForConversation, seedLiveReplies, trackLiveReply, untrackLiveReply } = createLiveReplies());
});

test("the indicator offers a running reply only when its chat is not the one on screen", () => {
  trackLiveReply("r1", { conversationId: "c1", local: true });
  assert.equal(backgroundReply(liveRepliesSnapshot(), { page: "chat", activeConversationId: "c1" }), null, "you are looking at it");
  assert.equal(backgroundReply(liveRepliesSnapshot(), { page: "chat", activeConversationId: "c2" })?.replyId, "r1", "another chat is open");
  assert.equal(backgroundReply(liveRepliesSnapshot(), { page: "settings", activeConversationId: "c1" })?.replyId, "r1", "another page is open");
  untrackLiveReply("r1");
  assert.equal(backgroundReply(liveRepliesSnapshot(), { page: "settings", activeConversationId: null }), null, "a finished reply is gone");
});

test("the server's list adds replies started before a reload and drops finished ones, but keeps one this page is reading", () => {
  trackLiveReply("reading", { conversationId: "c1", local: true, label: "Searching the web" });
  trackLiveReply("stale", { conversationId: "c9" });
  seedLiveReplies([{ replyId: "from-before-reload", conversationId: "c2", startedAt: "2026-11-14T10:00:00.000Z" }]);
  const ids = liveRepliesSnapshot().map((entry) => entry.replyId).sort();
  assert.deepEqual(ids, ["from-before-reload", "reading"]);
  assert.equal(liveReplyForConversation("c2").replyId, "from-before-reload");
  assert.equal(liveReplyForConversation("c1").label, "Searching the web");
  assert.equal(liveReplyForConversation(null), null);
});

const ends = () => settledRepliesSnapshot().map(({ replyId, outcome, title }) => ({ replyId, outcome, title }));

test("a reply that ends out of sight is offered with its real outcome until it is opened or dismissed", () => {
  trackLiveReply("a", { conversationId: "c1", local: true, viewing: false, title: "Tides" });
  untrackLiveReply("a", "ready");
  assert.deepEqual(ends(), [{ replyId: "a", outcome: "ready", title: "Tides" }]);
  trackLiveReply("b", { conversationId: "c2", local: true, viewing: false });
  untrackLiveReply("b", "failed");
  assert.deepEqual(ends().map((entry) => entry.replyId), ["b", "a"], "newest first");
  dismissSettledReply("b");
  dismissSettledConversation("c1");
  assert.deepEqual(ends(), []);
});

test("nothing is said about a reply that was watched, stopped, temporary, never saved, or whose end is unknown", () => {
  for (const [id, fields, outcome] of [
    ["watched", { conversationId: "c1", viewing: true }, "ready"],
    ["stopped", { conversationId: "c1" }, "stopped"],
    ["stopping", { conversationId: "c1", stopping: true }, "failed"],
    ["temporary", { conversationId: "c1", temporary: true }, "ready"],
    ["unsaved", {}, "failed"],
    ["unknown", { conversationId: "c1" }, null],
  ]) {
    trackLiveReply(id, fields);
    untrackLiveReply(id, outcome);
    assert.deepEqual(ends(), [], id);
  }
});

test("the server's record settles replies this page was not reading, and only those", () => {
  seedLiveReplies([{ replyId: "a", conversationId: "c1", mode: "study", title: "Cells" }, { replyId: "b", conversationId: "c2" }, { replyId: "c", conversationId: "c3" }]);
  trackLiveReply("mine", { conversationId: "c4", local: true });
  assert.deepEqual(repliesToAskAbout().sort(), ["a", "b", "c"]);
  assert.equal(backgroundReplies(liveRepliesSnapshot(), { page: "settings", activeConversationId: null }).length, 4, "every reply elsewhere is listed");
  seedLiveReplies([], [{ replyId: "a", conversationId: "c1", outcome: "ready", title: "Cells" }, { replyId: "b", conversationId: "c2", outcome: "stopped" }, { replyId: "never-seen", conversationId: "c8", outcome: "ready" }]);
  assert.deepEqual(ends(), [{ replyId: "a", outcome: "ready", title: "Cells" }]);
  assert.equal(settledRepliesSnapshot()[0].mode, "study", "it opens in the mode it was written in");
  assert.deepEqual(liveRepliesSnapshot().map((entry) => entry.replyId), ["mine"]);
});

test("a stale list never revives a completed reply, even after it has been dismissed", async () => {
  const store = createLiveReplies();
  const entry = { replyId: "first", conversationId: "chat", title: "Original workspace" };
  store.trackLiveReply(entry.replyId, entry);
  const delayed = Promise.withResolvers();
  const earlier = store.refresh(() => delayed.promise);
  await store.refresh(async known => {
    assert.deepEqual(known, ["first"]);
    return { replies: [], finished: [{ ...entry, outcome: "ready" }] };
  });
  assert.equal(store.settledRepliesSnapshot().length, 1);
  store.dismissSettledReply(entry.replyId);
  delayed.resolve({ replies: [entry] });
  await earlier;
  assert.deepEqual(store.liveRepliesSnapshot(), []);
  assert.deepEqual(store.settledRepliesSnapshot(), []);
});

test("late stream events and account titles stay with the original workspace", async () => {
  const old = createLiveReplies();
  const next = createLiveReplies();
  const entry = { replyId: "first", conversationId: "chat", title: "Private title" };
  old.trackLiveReply("first", { ...entry, local: true });
  const stale = old.refresh(async () => ({ replies: [entry] }));
  old.untrackLiveReply("first", "ready");
  await stale;
  assert.equal(old.settledRepliesSnapshot()[0].title, "Private title");
  assert.deepEqual(old.liveRepliesSnapshot(), []);
  assert.deepEqual(next.liveRepliesSnapshot(), []);
  assert.deepEqual(next.settledRepliesSnapshot(), []);
});

test("an older chat ending cannot expose the new chat's pending reply as background work", () => {
  const store = createLiveReplies();
  const first = store.beginLocalSend("old");
  store.beginLocalSend("new");
  store.endLocalSend(first);
  store.seedLiveReplies([{ replyId: "new-run", conversationId: "new" }]);
  assert.equal(store.liveReplyForConversation("new").viewing, true);
});
