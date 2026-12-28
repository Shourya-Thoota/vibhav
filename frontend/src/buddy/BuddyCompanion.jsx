import { useCallback, useEffect, useId, useRef, useState } from "react";
import AskFromSelection, { ComposerQuote, QuotedMessage } from "../components/AskFromSelection.jsx";
import { composeQuotedMessage } from "../quote-model.js";
import { createCompanionSessions, runCompanionTurn } from "./companion-turn.js";
import { interruptedStreamMessage } from "../stream-recovery.js";
import { useBuddyOffers } from "./useBuddyOffers.js";
import { buddySurfaceActive } from "./buddy-model.js";
import { useBuddy } from "./BuddyContext.jsx";
import BuddyFigure, { motionReduced } from "./BuddyFigure.jsx";

// Buddy Phase 2: the buddy in the corner of every workspace page, and its companion chat.
//
// - The corner buddy opens the companion chat. It is hidden on the new-chat home, where the home buddy (above the greeting) opens the
//   same chat instead, so there is only ever one buddy on screen.
// - Quick-hide tucks it into a small tab at the screen's edge, on this device only (BuddyContext's `tucked`); the tab brings it back.
//   Nothing about the account's buddy changes, so customisation and syncing are untouched.
// - The companion chat is a temporary chat on the existing authenticated chat stream (POST /api/chat/stream with `temporary: true` and
//   `companion: true`, see src/chat/companion.js). The server applies the session check, moderation, the plan's model access,
//   allowances and credits exactly as for any chat. A temporary chat reads no saved memories, adds nothing to memory, is not listed in
//   the chat list and is deleted after 24 hours; the panel says so. It always uses VibhavGPT Lumen, the model every plan includes.
// - Accessibility: the corner buddy and the tab are real buttons with names; the panel is a labelled dialog that takes focus on opening,
//   closes with Escape and gives focus back; replies are announced politely; every control is at least 44px on touch screens; on a phone
//   the panel fills the screen and keeps focus inside it. Under reduced motion nothing moves (the figure only changes its still look).

const MESSAGE_MAX = 2000;
const SUGGESTIONS = ["Cheer me on", "Tell me a fun fact", "Help me plan my day"];

const isPhone = () => window.matchMedia("(max-width: 640px)").matches;

export default function BuddyCompanion({ stream, page = "chat", onUsageChanged, onOpenConversation, onOpenSettings }) {
  const { buddy, tucked, setTucked, companionOpen, openCompanion, closeCompanion } = useBuddy();
  const panelId = useId();
  const titleId = useId();
  const noteId = useId();
  const dock = useRef(null);
  const tab = useRef(null);
  const panel = useRef(null);
  const input = useRef(null);
  const list = useRef(null);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState("");
  // A passage picked from this chat with "Ask VibhavGPT", waiting above the message box until it is sent or removed.
  const [quote, setQuote] = useState("");
  const [streaming, setStreaming] = useState(null);
  const [error, setError] = useState(null);
  const [conversationId, setConversationId] = useState(null);
  const [mood, setMood] = useState("idle");
  const moodTimer = useRef(0);
  const [phone, setPhone] = useState(() => isPhone());

  const offers = useBuddyOffers(companionOpen);
  const answerOffer = (answer) => { void answer().then(() => input.current?.focus()); };

  const flash = useCallback((next, ms) => {
    window.clearTimeout(moodTimer.current);
    setMood(next);
    if (ms) moodTimer.current = window.setTimeout(() => setMood("idle"), ms);
  }, []);
  useEffect(() => () => window.clearTimeout(moodTimer.current), []);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 640px)");
    const update = () => setPhone(query.matches);
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);

  // The corner buddy never covers the message box: when the page's composer reaches into the corner (a phone, or a narrow window), the
  // buddy and its panel rise above it. Measured, not guessed, because the composer grows with what is typed. One cheap read a second.
  const [lift, setLift] = useState(0);
  useEffect(() => {
    // The box also grows at once (a quote put above it, a pasted paragraph), so a resize re-measures straight away.
    const resized = typeof ResizeObserver === "function" ? new ResizeObserver(() => measure()) : null;
    let watched = null;
    let watchedQueue = null;
    const measure = () => {
      const composer = document.querySelector(".workspace .composer");
      if (resized && composer !== watched) { if (watched) resized.unobserve(watched); if (composer) resized.observe(composer); watched = composer; }
      // Messages queued while a reply runs sit just above the box, with their Edit and Remove buttons at its right: the buddy rises
      // above them too, so it never covers them.
      const queue = document.querySelector(".workspace .chat-queue");
      if (resized && queue !== watchedQueue) { if (watchedQueue) resized.unobserve(watchedQueue); if (queue) resized.observe(queue); watchedQueue = queue; }
      const box = composer?.getClientRects().length ? composer.getBoundingClientRect() : null;
      const queued = queue?.getClientRects().length ? queue.getBoundingClientRect() : null;
      const top = box && queued && queued.top < box.top && queued.bottom > box.top - 160 ? Math.max(0, queued.top) : box?.top;
      // The corner the buddy uses: its right 100px, bottom 110px.
      const reaches = box && box.right > window.innerWidth - 100 && box.bottom > window.innerHeight - 110;
      const next = reaches ? Math.max(0, Math.round(window.innerHeight - top + 10)) : 0;
      setLift((current) => (Math.abs(current - next) > 1 ? next : current));
    };
    measure();
    const timer = window.setInterval(measure, 1000);
    window.addEventListener("resize", measure);
    return () => { window.clearInterval(timer); window.removeEventListener("resize", measure); resized?.disconnect(); };
  }, [page]);

  // Opening: a wave, and focus to the message box. Closing: focus back to whatever opens it now.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (companionOpen && !wasOpen.current) {
      flash("wave", 1100);
      window.requestAnimationFrame(() => input.current?.focus());
    } else if (!companionOpen && wasOpen.current) {
      // Whichever opener is on screen: the corner buddy, the home buddy (the corner one is hidden there), or the tab.
      const candidates = [dock.current?.querySelector("button.buddy"), document.querySelector(".buddy-home .buddy"), tab.current];
      candidates.find((element) => element && element.getClientRects().length > 0)?.focus?.();
    }
    wasOpen.current = companionOpen;
  }, [companionOpen, flash]);

  // Escape closes the chat even when focus has fallen out of it onto the page (a button that was pressed and then disabled), but never
  // while focus is somewhere else that may use Escape itself.
  useEffect(() => {
    if (!companionOpen) return undefined;
    const onKey = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const active = document.activeElement;
      if (!active || active === document.body || panel.current?.contains(active)) closeCompanion();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [closeCompanion, companionOpen]);

  // Keep the latest message in view.
  useEffect(() => {
    const element = list.current;
    if (element) element.scrollTo({ top: element.scrollHeight, behavior: motionReduced() ? "auto" : "smooth" });
  }, [messages, streaming, error]);

  // Every chat is a session (companion-turn.js). New chat, turning the buddy off and leaving the page end it: its request is cancelled and
  // every callback still on its way from it is dropped, so nothing from an old stream can land in the chat that replaced it. Stop cancels
  // the reply but stays in the same chat, keeping what arrived.
  const sessions = useRef(null);
  if (!sessions.current) sessions.current = createCompanionSessions();
  const resetChat = useCallback(() => {
    sessions.current.end();
    setMessages([]);
    setConversationId(null);
    setStreaming(null);
    setError(null);
    setDraft("");
    setQuote("");
    offers.clear();
    flash("idle");
  }, [flash, offers.clear]);

  // withQuote: the passage quoted with this message ("Ask VibhavGPT"); a quote needs a question to go with it.
  // again: a Retry under a reply that broke off; the message is already in the chat, above the part that arrived.
  const send = useCallback(async (text, withQuote = "", { again = false } = {}) => {
    const content = String(text ?? "").trim().slice(0, MESSAGE_MAX);
    if (!content || streaming) return;
    setError(null);
    setDraft("");
    setQuote("");
    offers.clear();
    if (!again) setMessages((current) => [...current, { role: "user", content: withQuote ? composeQuotedMessage(withQuote, content) : content, question: content, quote: withQuote, key: `u${Date.now()}` }]);
    setStreaming({ text: "" });
    flash("thinking");
    await runCompanionTurn({
      stream,
      sessions: sessions.current,
      content,
      quote: withQuote,
      conversationId,
      on: {
        conversation: (id) => setConversationId(id),
        text: (shown) => { setStreaming({ text: shown }); if (shown) setMood((current) => (current === "talking" ? current : "talking")); },
        reply: ({ text: replyText, conversationId: id, more }) => {
          if (id) setConversationId(id);
          // Anything beyond words (an image or a file) is shown in the full chat, not squeezed into the panel.
          setMessages((current) => [...current, { role: "assistant", content: replyText, key: `a${Date.now()}`, more }]);
          flash("happy", 1600);
          offers.consider(content);
        },
        stopped: (shown) => {
          if (shown) setMessages((current) => [...current, { role: "assistant", content: shown, key: `a${Date.now()}`, stopped: true }]);
          flash("idle");
        },
        error: (message, shown) => {
          const partial = interruptedStreamMessage(shown)?.content;
          if (partial) setMessages((current) => [...current, { role: "assistant", content: partial, key: `a${Date.now()}`, interrupted: true }]);
          setError(partial ? "Response interrupted." : message);
          flash("idle");
        },
        settled: (live) => {
          // Usage is the account's, not the chat's: it is refreshed whichever chat is showing.
          onUsageChanged?.();
          if (!live) return;
          setStreaming(null);
          // The send button was disabled while the reply came in, so focus goes back to the message box for the next message.
          if (panel.current && (!document.activeElement || document.activeElement === document.body || panel.current.contains(document.activeElement))) {
            window.requestAnimationFrame(() => input.current?.focus());
          }
        },
      },
    });
  }, [conversationId, flash, offers.clear, offers.consider, onUsageChanged, stream, streaming]);

  // "Ask VibhavGPT" on text selected in this chat: the quote goes above the message box, the draft stays, and the caret goes to its end.
  // Focused inside the press itself, so a phone opens its keyboard.
  const askAboutSelection = useCallback((text) => {
    setQuote(text);
    const box = input.current;
    if (!box) return;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }, []);

  const startOver = () => {
    resetChat();
    input.current?.focus();
  };

  // Turning the buddy off (Settings, here or on another device) closes its chat and ends it; turned back on, it starts fresh.
  useEffect(() => {
    if (buddy.enabled) return;
    resetChat();
    closeCompanion();
  }, [buddy.enabled, closeCompanion, resetChat]);
  useEffect(() => () => sessions.current?.end(), []);

  // Quick-hide from here moves focus to the tab that replaces the buddy, once that tab is on the page.
  const focusTab = useRef(false);
  const tuck = () => {
    // Like Stop: the reply is cancelled, the chat and what arrived are kept.
    sessions.current.stop();
    focusTab.current = true;
    closeCompanion();
    setTucked(true);
  };
  useEffect(() => {
    if (tucked && focusTab.current) tab.current?.focus();
    focusTab.current = false;
  }, [tucked]);

  const onPanelKeyDown = (event) => {
    if (event.key === "Escape") { event.stopPropagation(); closeCompanion(); return; }
    // On a phone the panel covers the page, so focus stays inside it.
    if (event.key === "Tab" && phone && panel.current) {
      const focusable = [...panel.current.querySelectorAll("button:not([disabled]), textarea:not([disabled]), a[href]")];
      if (!focusable.length) return;
      const first = focusable[0]; const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  };

  if (!buddy.enabled || !buddySurfaceActive("workspace")) return null;
  const name = buddy.name;
  const busy = Boolean(streaming);
  // The figure's mood follows the chat: thinking while it waits, talking while words arrive, happy when a reply lands.
  const figureMood = mood;

  return (
    <>
      {tucked ? (
        <button type="button" ref={tab} className="buddy-tab" style={lift ? { "--buddy-lift": `${lift}px` } : undefined} onClick={() => setTucked(false)} aria-label={`Show ${name}`} title={`Show ${name}`}>
          <BuddyFigure buddy={buddy} size={34} />
        </button>
      ) : (
        <div className="buddy-dock" ref={dock} data-page={page} data-open={companionOpen || undefined} data-lifted={lift ? "" : undefined} style={lift ? { "--buddy-lift": `${lift}px` } : undefined}>
          <BuddyFigure
            buddy={buddy}
            size={56}
            alive={!companionOpen}
            mood={figureMood}
            label={`Chat with ${name}`}
            onPress={() => (companionOpen ? closeCompanion() : openCompanion())}
            aria-expanded={companionOpen}
            aria-controls={companionOpen ? panelId : undefined}
            className="buddy-dock__buddy"
          />
          <button type="button" className="buddy-dock__hide" onClick={tuck} aria-label={`Hide ${name}`} title={`Hide ${name}`}>
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false"><path d="M3 8h10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
          </button>
        </div>
      )}

      {/* Only on the page while open: a closed chat leaves no dialog, aria-modal or text box behind for anything else to find (the
          keyboard shortcuts treat any aria-modal element as an open dialog). The conversation itself is kept in this component's state. */}
      {companionOpen && (
      <section
        ref={panel}
        id={panelId}
        className="buddy-chat"
        role="dialog"
        aria-modal={phone ? "true" : "false"}
        aria-labelledby={titleId}
        aria-describedby={noteId}
        style={lift ? { "--buddy-lift": `${lift}px` } : undefined}
        onKeyDown={onPanelKeyDown}
      >
        <header className="buddy-chat__header">
          <BuddyFigure buddy={buddy} size={44} alive={companionOpen} mood={figureMood} label={`Play with ${name}`} onPress={() => {}} className="buddy-chat__avatar" />
          <div className="buddy-chat__heading">
            <h2 id={titleId} className="buddy-chat__title">{name}</h2>
            <p className="buddy-chat__status" aria-live="polite">{busy ? (streaming.text ? `${name} is replying…` : `${name} is thinking…`) : "Your buddy"}</p>
          </div>
          <div className="buddy-chat__tools">
            {messages.length > 0 && <button type="button" className="buddy-chat__tool" onClick={startOver}>New chat</button>}
            <button type="button" className="buddy-chat__tool" onClick={tuck}>Hide</button>
            <button type="button" className="buddy-chat__tool buddy-chat__close" onClick={closeCompanion} aria-label={`Close chat with ${name}`}>
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
            </button>
          </div>
        </header>

        <div className="buddy-chat__log" ref={list} role="log" aria-live="polite" aria-relevant="additions" aria-label={`Messages with ${name}`}>
          {messages.length === 0 && !busy && (
            <div className="buddy-chat__hello">
              <p>Hi! I'm {name}. Ask me anything, or just say hi.</p>
              <div className="buddy-chat__suggestions">
                {SUGGESTIONS.map((text) => <button key={text} type="button" className="buddy-chat__suggestion" onClick={() => void send(text)}>{text}</button>)}
              </div>
            </div>
          )}
          {messages.map((message) => (
            <div key={message.key} className="buddy-chat__message" data-role={message.role}>
              <p className="buddy-chat__bubble" data-quotable="">{message.quote ? <QuotedMessage quote={message.quote} text={message.question} /> : message.content}{message.stopped && <span className="buddy-chat__stopped"> (stopped)</span>}{message.interrupted && <span className="buddy-chat__stopped"> (interrupted)</span>}</p>
              {message.more && conversationId && (
                <button type="button" className="buddy-chat__more" onClick={() => { closeCompanion(); onOpenConversation?.(conversationId); }}>Open in the full chat to see it</button>
              )}
            </div>
          ))}
          {busy && (
            <div className="buddy-chat__message" data-role="assistant" aria-busy="true">
              <p className="buddy-chat__bubble">{streaming.text || <span className="buddy-chat__loader" role="status" aria-label={`${name} is thinking`} />}</p>
            </div>
          )}
          {error && (
            <div className="buddy-chat__error" role="alert">
              <p>{error}</p>
              <button type="button" className="buddy-chat__tool" onClick={() => {
                const last = [...messages].reverse().find((m) => m.role === "user");
                if (!last) return;
                const again = Boolean(messages.at(-1)?.interrupted);
                if (!again) setMessages((current) => current.filter((m) => m !== last));
                void send(last.question ?? last.content, last.quote ?? "", { again });
              }}>{messages.at(-1)?.interrupted ? "Retry" : "Try again"}</button>
            </div>
          )}
        </div>

        {offers.offer && (
          <div className="buddy-chat__offer" role="group" aria-label="Something to remember">
            <p aria-live="polite">{offers.state === "failed" ? "That couldn't be saved. " : ""}{offers.offer.question}{offers.offer.replaces ? ` You chose ${offers.offer.replaces} in settings.` : ""}</p>
            <button type="button" className="buddy-chat__suggestion" disabled={offers.state === "saving"} onClick={() => answerOffer(offers.accept)}>Remember</button>
            <button type="button" className="buddy-chat__tool" disabled={offers.state === "saving"} onClick={() => answerOffer(offers.decline)}>No thanks</button>
          </div>
        )}
        {!offers.offer && offers.state === "saved" && <p className="buddy-chat__offer" role="status">Saved. You can change it in Buddy settings.</p>}
        <AskFromSelection containerRef={list} within={panel} onAsk={askAboutSelection} />
        <ComposerQuote className="buddy-chat__quote" quote={quote} onRemove={() => { setQuote(""); input.current?.focus(); }} />
        <form className="buddy-chat__form" onSubmit={(event) => { event.preventDefault(); void send(draft, quote); }}>
          <label className="buddy-chat__label" htmlFor={`${panelId}-input`}>Message {name}</label>
          <textarea
            ref={input}
            id={`${panelId}-input`}
            className="buddy-chat__input"
            rows={1}
            maxLength={MESSAGE_MAX}
            value={draft}
            placeholder={quote ? "Ask about the quote" : `Say something to ${name}…`}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(draft, quote); }
            }}
          />
          {busy ? (
            <button type="button" className="buddy-chat__send" onClick={() => sessions.current.stop()} aria-label="Stop the reply">
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" /></svg>
            </button>
          ) : (
            <button type="submit" className="buddy-chat__send" disabled={!draft.trim()} aria-label={`Send to ${name}`}>
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
          )}
        </form>
        <p id={noteId} className="buddy-chat__note">
          Chats with {name} are temporary: they don't use or add to your memory, aren't kept in your chat list and are deleted after 24 hours.{" "}
          <button type="button" className="buddy-chat__link" onClick={() => { closeCompanion(); onOpenSettings?.(); }}>Buddy settings</button>
        </p>
      </section>
      )}
    </>
  );
}
