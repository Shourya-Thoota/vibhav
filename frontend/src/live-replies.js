// Replies still being written, wherever the person is in the app: navigation and refresh resilience, not durable generation (an API
// restart ends a running reply; see docs/background-replies.md).
//
// Every reply streams from one run on the server (src/chat/live-replies.js). This store knows which of the person's replies are still
// running and which conversation each belongs to, so the app can show a "reply in progress" indicator that opens that chat, and a chat
// opened (or reloaded) while its reply runs can attach to it instead of looking finished. Attaching follows the existing run only: it
// never sends the message again, so it cannot start a second reply, save a second message or charge twice.

// One store per signed-in workspace. Late streams and polls can only
// update their original store, even after a new login in the same tab.
export function createLiveReplies() {
  const running = new Map();
  // A send this page has started and the server has not named yet (2026-11-21). The server lists a reply as soon as it starts, so a poll of
  // GET /api/chat/replies can bring this page's own new reply before the page has read the reply's id from its stream. While a send is
  // pending, a reply the page does not know yet, in no conversation (a brand-new chat) or in the conversation being sent to, is this page's.
  let pendingSend = null;
  const listeners = new Set();
  let snapshot = [];
  // Replies that ended while the person was somewhere else, until they open or dismiss them: { replyId, conversationId, mode, title, outcome }.
  // The outcome is always one the page saw for itself or the server recorded; a reply whose end is unknown just leaves the list.
  let settled = [];
  const SETTLED_MAX = 5;

  function changed() {
    snapshot = [...running.values()].sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
    for (const listener of listeners) listener();
  }

  function subscribeLiveReplies(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function liveRepliesSnapshot() {
    return snapshot;
  }

  /** Replies that finished or failed out of sight and have not been opened or dismissed yet, newest first. */
  function settledRepliesSnapshot() {
    return settled;
  }

  function dismissSettledReply(replyId) {
    const next = settled.filter((entry) => entry.replyId !== replyId);
    if (next.length === settled.length) return;
    settled = next;
    changed();
  }

  /** Opening a conversation answers everything the indicator had to say about it. */
  function dismissSettledConversation(conversationId) {
    const next = settled.filter((entry) => entry.conversationId !== conversationId);
    if (!conversationId || next.length === settled.length) return;
    settled = next;
    changed();
  }

  function settle(entry, outcome) {
    // Nothing to say about a reply the person watched, stopped themselves, or that no saved conversation can show.
    if (entry.viewing || entry.stopping || entry.temporary || !entry.conversationId || !["ready", "failed"].includes(outcome)) return;
    const { replyId, conversationId, mode, title } = entry;
    settled = [{ replyId, conversationId, mode, title: title ?? null, outcome }, ...settled.filter((item) => item.conversationId !== conversationId)].slice(0, SETTLED_MAX);
  }

  /** The replies to ask the server about: ones this page is not reading itself. */
  function repliesToAskAbout() {
    return [...running.values()].filter((entry) => !entry.local).map((entry) => entry.replyId).slice(0, 10);
  }

  /** A reply this page started or attached to. "local" marks one whose stream this page is reading right now. */
  function trackLiveReply(replyId, fields = {}) {
    if (!replyId) return;
    if (fields.local === false && running.get(replyId)?.local) applied = requested;
    const prior = running.get(replyId) ?? { replyId, startedAt: new Date().toISOString(), conversationId: null, label: "Writing a reply", detail: "" };
    running.set(replyId, { ...prior, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) });
    changed();
  }

  /** A send has started from the chat on screen (conversationId is null for a new chat). */
  function beginLocalSend(conversationId = null) {
    pendingSend = { conversationId: conversationId ?? null };
    return pendingSend;
  }
  /** The send's reply is named (or the send ended): its own tracking takes over. */
  function endLocalSend(send) {
    if (pendingSend === send) pendingSend = null;
  }

  /** A reply has ended. `outcome` ("ready", "failed" or "stopped") is given when the page saw the end itself. */
  function untrackLiveReply(replyId, outcome = null) {
    const entry = running.get(replyId);
    if (!entry) return;
    applied = requested; // A list already in flight may still show this completed reply.
    running.delete(replyId);
    settle(entry, outcome);
    changed();
  }

  /**
   * The server's list of running replies (GET /api/chat/replies). Replies this page is reading keep their live label; finished ones go, and
   * `finished` (how the server recorded their end) says whether to tell the person.
   */
  function seedLiveReplies(list, finished = []) {
    const ids = new Set();
    for (const entry of Array.isArray(list) ? list : []) {
      if (!entry?.replyId) continue;
      ids.add(entry.replyId);
      const prior = running.get(entry.replyId);
      const ownPendingSend = !prior && pendingSend && (!entry.conversationId || entry.conversationId === pendingSend.conversationId);
      running.set(entry.replyId, {
        ...(ownPendingSend ? { viewing: true } : {}),
        label: "Writing a reply",
        detail: "",
        ...prior,
        replyId: entry.replyId,
        conversationId: entry.conversationId ?? prior?.conversationId ?? null,
        mode: entry.mode ?? prior?.mode ?? "chat",
        title: entry.title ?? prior?.title ?? null,
        startedAt: entry.startedAt ?? prior?.startedAt ?? new Date().toISOString(),
      });
    }
    const ends = new Map((Array.isArray(finished) ? finished : []).filter((entry) => entry?.replyId).map((entry) => [entry.replyId, entry]));
    for (const [id, entry] of running) {
      if (ids.has(id) || entry.local) continue;
      running.delete(id);
      const end = ends.get(id);
      if (end) settle({ ...entry, conversationId: end.conversationId ?? entry.conversationId, title: end.title ?? entry.title }, end.outcome);
    }
    changed();
  }

  /** The running reply for this conversation, if any. */
  function liveReplyForConversation(conversationId) {
    if (!conversationId) return null;
    return snapshot.find((entry) => entry.conversationId === conversationId) ?? null;
  }


  // Workspace and chat both request updates. A slow, older response must not
  // resurrect a finished reply or discard a run that the newer list discovered.
  let requested = 0;
  let applied = 0;
  async function refresh(fetchList) {
    const request = ++requested;
    const result = await fetchList(repliesToAskAbout());
    if (request <= applied || !Array.isArray(result?.replies)) return;
    applied = request;
    seedLiveReplies(result.replies, result.finished);
    return result.interrupted;
  }

  return {
    subscribeLiveReplies, liveRepliesSnapshot, settledRepliesSnapshot,
    dismissSettledReply, dismissSettledConversation, repliesToAskAbout,
    trackLiveReply, untrackLiveReply, beginLocalSend, endLocalSend,
    seedLiveReplies, liveReplyForConversation, refresh,
  };
}

/**
 * Which running reply the indicator should offer: one that is not in the chat on screen. The reply the chat on screen is reading
 * ("viewing", set when its send or attach begins) is never offered, whatever its conversation id says: a brand-new chat has none until
 * the server saves it, and that used to show the person's own reply as "in another chat".
 */
export function backgroundReplies(replies, { page, activeConversationId }) {
  return replies.filter((entry) => !entry.viewing && (page !== "chat" || !entry.conversationId || entry.conversationId !== activeConversationId));
}
export const backgroundReply = (replies, view) => backgroundReplies(replies, view)[0] ?? null;

/**
 * Reads a reply's server-sent events. Calls onEvent(event, data, id) for each; returns when the stream ends. A malformed event throws.
 */
export async function readReplyEvents(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const handle = (block) => {
    const event = block.match(/^event:\s*(.+)$/m)?.[1]?.trim();
    const encoded = block.match(/^data:\s*(.+)$/m)?.[1];
    if (!event || !encoded) return;
    const id = Number.parseInt(block.match(/^id:\s*(\d+)$/m)?.[1] ?? "", 10);
    let data;
    try { data = JSON.parse(encoded); } catch {
      throw new Error("VibhavOS returned an unreadable response. Please retry your message.");
    }
    onEvent(event, data, Number.isInteger(id) ? id : null);
  };
  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop();
    blocks.forEach(handle);
    if (done) break;
  }
  if (buffer.trim()) handle(buffer);
}
