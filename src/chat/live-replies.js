// Replies that keep running when the page that asked for them goes away: navigation and refresh resilience, NOT durable generation.
// A reply survives the person leaving, opening another chat or reloading; it does not survive the API process restarting. What a restart
// does to a running reply, its partial text and its credit hold, and the plan for restart-safe recovery: docs/background-replies.md.
//
// A streaming reply is one run on this server. Its events (status, deltas, the saved conversation, complete or error) are numbered and kept
// here while it runs and for a short while after, so the person who asked for it can attach again (after a reload, or from another chat)
// and see the same reply continue. Attaching only replays and follows the run that already exists: it never starts inference, saves a
// message or charges anything. Only the person who started a reply can see, attach to or stop it; anyone else is told it does not exist.
//
// A run lives in this process's memory. The API runs as one replica; a deploy or restart ends a run exactly as it did before this existed
// (the saved message stays, ready to retry), and attaching then finds nothing, so the page reloads the conversation instead.
import { randomUUID } from "node:crypto";

const replies = new Map();
// How long a finished reply stays attachable, so a page that reloads just as it finishes still gets the end of it.
const KEEP_AFTER_DONE_MS = 60_000;
// A reply's events are capped; past the cap a late attach cannot replay it and reloads the saved conversation instead.
const MAX_EVENTS = 20_000;
const MAX_BYTES = 4 * 1024 * 1024;
// The longest a reply can legitimately run: the chat turn's cap (CHAT_TURN_MAX_MS in router.js, 5 minutes) plus a minute for saving. A run
// still open past this never reached its finish (a hang, a lost error path): it is stopped and finished here, so it is never listed as
// running and the "reply in progress" indicator cannot point at it. test/chat-stream-timeout.test.js keeps the two numbers in step.
export const MAX_RUN_MS = 6 * 60_000;

/** Starts tracking a reply. abort() stops its inference (the same signal a disconnect used to send). */
export function startLiveReply({ id = randomUUID(), userId, conversationId = null, mode = "chat", abort }) {
  const entry = {
    id,
    userId,
    conversationId,
    mode: mode === "study" ? "study" : mode === "build" ? "build" : "chat",
    startedAt: new Date().toISOString(),
    startedAtMs: Date.now(),
    phase: "preparing",
    events: [],
    bytes: 0,
    overflow: false,
    seq: 0,
    done: false,
    stopped: false,
    listeners: new Set(),
    abort,
  };
  replies.set(entry.id, entry);
  return entry;
}

/** Records one event and hands it to everyone attached. Returns its sequence number. */
export function recordLiveEvent(entry, event, data) {
  const seq = ++entry.seq;
  if (event === "status" && typeof data?.phase === "string") entry.phase = data.phase;
  if (event === "conversation" && typeof data?.conversationId === "string") entry.conversationId = data.conversationId;
  if (event === "complete" && typeof data?.conversationId === "string") entry.conversationId = data.conversationId;
  const item = { seq, event, data };
  if (!entry.overflow) {
    const size = JSON.stringify(data ?? null).length;
    if (entry.events.length >= MAX_EVENTS || entry.bytes + size > MAX_BYTES) {
      entry.overflow = true;
      entry.events = [];
    } else {
      entry.events.push(item);
      entry.bytes += size;
    }
  }
  for (const listener of entry.listeners) listener.onEvent(item);
  return seq;
}

/**
 * A web-searched reply without search-result storage rights. Its events stay in this process's memory only (never in the database), so
 * the page that asked can follow it again after its stream drops (a background tab, a sleeping phone), and for longer after it ends,
 * because the saved conversation cannot give the answer back.
 */
export function markLiveTransient(entry) {
  entry.transient = true;
}
const TRANSIENT_KEEP_AFTER_DONE_MS = 10 * 60_000;

export function finishLiveReply(entry) {
  if (entry.done) return;
  entry.done = true;
  for (const listener of entry.listeners) listener.onEnd();
  entry.listeners.clear();
  const timer = setTimeout(() => { if (replies.get(entry.id) === entry) replies.delete(entry.id); }, entry.transient ? TRANSIENT_KEEP_AFTER_DONE_MS : KEEP_AFTER_DONE_MS);
  timer.unref?.();
}

/** This person's reply, or null for a reply that does not exist, has expired, or is someone else's (never told apart). */
export function liveReplyFor(userId, replyId) {
  const entry = typeof replyId === "string" ? replies.get(replyId) : null;
  return entry && userId && entry.userId === userId ? entry : null;
}

/** Finishes a run that has been open longer than any reply can run (see MAX_RUN_MS). Returns true if it did. */
function expireIfOrphaned(entry, now = Date.now()) {
  if (entry.done || now - entry.startedAtMs <= MAX_RUN_MS) return false;
  entry.expired = true;
  try { entry.abort?.(); } catch { /* the run is gone either way */ }
  finishLiveReply(entry);
  return true;
}

/** This person's replies that are still running, newest first. A run past its maximum is finished here and not listed. */
export function runningRepliesFor(userId, now = Date.now()) {
  return [...replies.values()]
    .filter((entry) => entry.userId === userId && !entry.done && !expireIfOrphaned(entry, now))
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))
    .map((entry) => ({ replyId: entry.id, conversationId: entry.conversationId, mode: entry.mode, startedAt: entry.startedAt, phase: entry.phase }));
}

/** Explicit stop: ends the inference. Returns false if there is nothing of theirs to stop. */
export function stopLiveReply(userId, replyId) {
  const entry = liveReplyFor(userId, replyId);
  if (!entry || entry.done) return false;
  entry.stopped = true;
  entry.abort?.();
  return true;
}

/**
 * Attaches a listener: the events after "after" are replayed, then new ones follow until the reply ends. Returns a detach function, or null
 * when the events after "after" are no longer kept (the caller then reloads the saved conversation).
 */
export function attachLiveReply(entry, after, { onEvent, onEnd }) {
  const from = Number.isInteger(after) && after >= 0 ? after : 0;
  if (entry.overflow && from < entry.seq) return null;
  for (const item of entry.events) if (item.seq > from) onEvent(item);
  if (entry.done) { onEnd(); return () => {}; }
  const listener = { onEvent, onEnd };
  entry.listeners.add(listener);
  return () => entry.listeners.delete(listener);
}

export function resetLiveRepliesForTest() {
  replies.clear();
}
