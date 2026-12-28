// The companion chat's request lifecycle (BuddyCompanion.jsx), kept free of React so it can be tested on its own
// (test/buddy-companion.test.js).
//
// Every companion chat is a session. createCompanionSessions() hands out one request at a time inside the current session:
// - stop() cancels the reply on its way but stays in the same chat (what arrived is kept, marked stopped);
// - end() is New chat, turning the buddy off, or leaving the page: the request is cancelled and the session is over, so every callback
//   still on its way from it (a late delta, conversation id, reply, error or stop) is dropped. Nothing from an old stream can land in the
//   chat that replaced it, even if the stream ignores the cancel or had events already buffered.
//
// runCompanionTurn() sends one message through the workspace's authenticated chat stream and reports what happens through `on`, only
// while its session is live. It never throws.
import { createReplyStreamGuard } from "../reasoning-guard.js";

export const COMPANION_MODEL = "lumen";

// quote: a passage picked from this chat with "Ask VibhavGPT" (components/AskFromSelection.jsx). It goes as its own field, which the server
// treats as data (src/chat/quote.js), never inside the typed message.
export function companionRequest(content, conversationId, quote = "") {
  return { message: content, ...(quote ? { quote } : {}), model: COMPANION_MODEL, mode: "chat", temporary: true, companion: true, ...(conversationId ? { conversationId } : {}), attachmentIds: [] };
}

export function createCompanionSessions() {
  let current = 0;
  let request = null;
  return {
    start() {
      request?.controller.abort();
      const mine = current;
      const controller = new AbortController();
      request = { controller };
      const handle = { signal: controller.signal, live: () => mine === current, finish: () => { if (request?.controller === controller) request = null; } };
      return handle;
    },
    stop() { request?.controller.abort(); },
    end() {
      current += 1;
      request?.controller.abort();
      request = null;
    },
    get busy() { return request !== null; },
  };
}

// on: { conversation(id), text(shown), reply({ text, conversationId, more }), stopped(shown), error(message, shown), settled() }. settled() runs
// last, live or not, so the caller can do account-wide work (refreshing usage) whatever chat is showing.
export async function runCompanionTurn({ stream, sessions, content, quote = "", conversationId, on }) {
  const turn = sessions.start();
  const { live } = turn;
  const guard = createReplyStreamGuard();
  let shown = "";
  try {
    const reply = await stream(companionRequest(content, conversationId, quote), () => {}, {
      signal: turn.signal,
      onConversation: (saved) => { if (live() && saved?.conversationId) on.conversation?.(saved.conversationId); },
      onDelta: (delta) => {
        if (!live()) return;
        if (delta?.reset) { shown = ""; guard.reset(); on.text?.(""); return; }
        if (typeof delta?.text !== "string") return;
        const guarded = guard.push(delta.text);
        if (guarded.discardEarlier) shown = "";
        if (!guarded.text && !guarded.discardEarlier) return;
        shown += guarded.text ?? "";
        on.text?.(shown);
      },
    });
    if (!live()) return;
    on.reply?.({ text: reply?.reply || shown, conversationId: reply?.conversationId ?? null, more: Boolean(reply?.attachment || reply?.pendingAction) });
  } catch (problem) {
    if (!live()) return;
    if (turn.signal.aborted) on.stopped?.(shown);
    // What had arrived goes with the error, so a reply that broke off part-way stays on screen.
    else on.error?.(problem?.message || "Your buddy couldn't reply just now. Try again.", shown);
  } finally {
    turn.finish();
    on.settled?.(live());
  }
}
