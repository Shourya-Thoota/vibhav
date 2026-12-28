import test from "node:test";
import assert from "node:assert/strict";
import { startLiveReply, markLiveTransient, recordLiveEvent, attachLiveReply, runningRepliesFor, resetLiveRepliesForTest } from "../src/chat/live-replies.js";
import { withChatPersistence, markTransientSearch, isTransientSearch, rejectTransientPersistence } from "../src/chat/transient-context.js";

// P0 2026-12-15: an unstored web-searched reply keeps its events in this process's memory only (never the database), so the page that
// asked can follow it again after its stream drops (a background tab, a sleeping phone). Listeners already attached stay attached.
test("a transient reply keeps its replay in memory only, so a dropped page can follow it again", () => {
  const entry = startLiveReply({userId:"owner"});
  recordLiveEvent(entry,"delta",{text:"earlier draft"});
  const received = [];
  assert.ok(attachLiveReply(entry, 0, {onEvent: e => received.push(e), onEnd: () => {}}));
  markLiveTransient(entry);
  assert.equal(entry.transient, true);
  recordLiveEvent(entry,"complete",{reply:"BRAVE_LIVE_CANARY"});
  assert.equal(received.length, 2, "the attached page receives the answer");
  const again = [];
  assert.ok(attachLiveReply(entry, 0, {onEvent: e => again.push(e.event), onEnd(){}}), "a page that lost its stream can attach again");
  assert.deepEqual(again, ["delta", "complete"]);
  assert.equal(runningRepliesFor("owner").length, 1, "listed as running, so the page can find it");
  resetLiveRepliesForTest();
});

test("persistence guard is request-scoped and propagates through asynchronous work", async () => {
  await withChatPersistence(async () => {
    assert.equal(isTransientSearch(), false);
    markTransientSearch();
    await Promise.resolve();
    assert.equal(isTransientSearch(), true);
    assert.throws(rejectTransientPersistence, {code:"research_storage_unavailable"});
  });
  assert.equal(isTransientSearch(), false);
  assert.doesNotThrow(rejectTransientPersistence);
});
