import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { TextQuote, X } from "lucide-react";
import { cleanQuote } from "../quote-model.js";

// "Ask VibhavGPT" from selected text, in Chat and the Buddy companion chat. When the person selects text inside a message (any element
// marked data-quotable inside `containerRef`), a small button floats beside the selection; pressing it hands the selected text to
// `onAsk(text)`, which puts it above that chat's message box as a quote. Nothing is ever sent from here.
//
// - Mouse: the button appears when the selection is finished (on release), above it, or below when there is no room above.
// - Touch: it appears once the selection handles settle, below the selection, so it never covers the phone's own Copy menu above it.
// - Keyboard: a selection made with the keyboard shows the button too; Tab moves to it, Enter or Space asks, Escape dismisses it.
// - Copying is untouched: the button keeps the selection when pressed (it never takes focus from it with the mouse), and nothing here
//   listens to copy, cut or the context menu.
// The text is cleaned and capped (quote-model.js) before it is handed over; the server cleans it again and treats it as data.

const GAP = 8;
const EDGE = 8;
const SETTLE_MS = { mouse: 0, keyboard: 120, touch: 350 };

// within: an element to put the button in instead of the page (the companion panel, a dialog that keeps focus inside it on phones); the
// button is then placed relative to that element and kept inside it.
export default function AskFromSelection({ containerRef, within = null, onAsk, label = "Ask VibhavOS", disabled = false }) {
  const [anchor, setAnchor] = useState(null); // { text, rect, via }
  const button = useRef(null);
  const pointerDown = useRef(false);
  const lastInput = useRef("mouse");
  const timer = useRef(0);
  const [place, setPlace] = useState(null);
  const anchorRef = useRef(null);
  anchorRef.current = anchor;

  const read = useCallback(() => {
    const container = containerRef.current;
    const selection = window.getSelection?.();
    if (disabled || !container || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    const quotable = (node) => {
      const element = node?.nodeType === 1 ? node : node?.parentElement;
      const source = element?.closest?.("[data-quotable]");
      return source && container.contains(source) ? source : null;
    };
    if (!quotable(range.startContainer) || !quotable(range.endContainer)) return null;
    const text = cleanQuote(selection.toString());
    if (!text) return null;
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0);
    const bounds = range.getBoundingClientRect();
    if (!rects.length && !bounds.width && !bounds.height) return null;
    return { text, rect: { top: bounds.top, bottom: bounds.bottom, left: bounds.left, right: bounds.right, firstTop: rects[0]?.top ?? bounds.top, lastBottom: rects.at(-1)?.bottom ?? bounds.bottom } };
  }, [containerRef, disabled]);

  const update = useCallback(() => {
    window.clearTimeout(timer.current);
    const via = lastInput.current;
    timer.current = window.setTimeout(() => {
      if (pointerDown.current) return; // a mouse selection still being dragged: wait for the release
      const next = read();
      setAnchor(next ? { ...next, via } : null);
    }, SETTLE_MS[via] ?? 0);
  }, [read]);

  useEffect(() => {
    const onPointerDown = (event) => {
      if (button.current?.contains(event.target)) return;
      lastInput.current = event.pointerType === "touch" || event.pointerType === "pen" ? "touch" : "mouse";
      if (lastInput.current === "mouse") pointerDown.current = true;
    };
    const onPointerUp = () => {
      if (!pointerDown.current) return;
      pointerDown.current = false;
      update();
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape" && anchorRef.current) { event.stopPropagation(); setAnchor(null); return; }
      if (event.key === "Tab" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && anchorRef.current?.via === "keyboard" && document.activeElement !== button.current) {
        event.preventDefault();
        button.current?.focus();
        return;
      }
      if (event.key.startsWith("Arrow") || event.key === "Home" || event.key === "End" || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a")) lastInput.current = "keyboard";
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerUp, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("selectionchange", update);
    return () => {
      window.clearTimeout(timer.current);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerUp, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("selectionchange", update);
    };
  }, [update]);

  // Where the button goes, kept beside the selection as the page scrolls or resizes.
  useEffect(() => {
    if (!anchor) { setPlace(null); return undefined; }
    let frame = 0;
    const position = () => {
      const current = read();
      if (!current) { setAnchor(null); return; }
      const width = button.current?.offsetWidth ?? 140;
      const height = button.current?.offsetHeight ?? 36;
      const { rect } = current;
      const box = within?.current?.getBoundingClientRect() ?? { top: 0, left: 0, width: window.innerWidth, height: window.innerHeight };
      const below = anchor.via === "touch" || rect.firstTop - height - GAP < box.top + EDGE;
      let top = (below ? rect.lastBottom + GAP : rect.firstTop - height - GAP) - box.top;
      top = Math.min(Math.max(top, EDGE), box.height - height - EDGE);
      const centre = (rect.left + rect.right) / 2 - box.left;
      const left = Math.min(Math.max(centre - width / 2, EDGE), box.width - width - EDGE);
      setPlace({ top, left, below });
    };
    position();
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(position); };
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("scroll", schedule, true); window.removeEventListener("resize", schedule); };
  }, [anchor, read, within]);

  const host = within ? within.current : document.body;
  if (!anchor || !host) return null;
  return createPortal(
    <button
      ref={button}
      type="button"
      className="ask-selection"
      data-below={place?.below || undefined}
      data-via={anchor.via}
      data-within={within ? "" : undefined}
      style={place ? { top: `${place.top}px`, left: `${place.left}px` } : { visibility: "hidden", top: 0, left: 0 }}
      aria-label={`${label} about the selected text`}
      // Pressing with a mouse must not move focus or clear the selection before the click lands.
      onPointerDown={(event) => { if (event.pointerType === "mouse") event.preventDefault(); }}
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setAnchor(null); } }}
      onClick={() => {
        const text = read()?.text ?? anchor.text;
        setAnchor(null);
        window.getSelection?.()?.removeAllRanges();
        onAsk(text);
      }}
    >
      <span className="ask-selection__mark" aria-hidden="true"><TextQuote size={13} strokeWidth={2.4} /></span>
      <span>{label}</span>
    </button>,
    host,
  );
}

// A quote waiting above a message box: a small heading saying what it is, the button that removes it, and the quoted text under an accent
// rule (a few lines; a longer quote is faded at the cut, and its length is said).
export function ComposerQuote({ quote, onRemove, className = "" }) {
  if (!quote) return null;
  const lines = quote.split("\n").length;
  const long = quote.length > 220 || lines > 3;
  return (
    <div className={`composer-quote ${className}`.trim()} role="group" aria-label="Quoted text for your next message" data-long={long || undefined}>
      <div className="composer-quote__head">
        <TextQuote className="composer-quote__mark" size={13} strokeWidth={2.4} aria-hidden="true" />
        <span className="composer-quote__label">Asking about</span>
        {long && <span className="composer-quote__size">{quote.length.toLocaleString()} characters</span>}
        <button type="button" className="composer-quote__remove" onClick={onRemove} aria-label="Remove quote" title="Remove quote">
          <X size={13} strokeWidth={2.4} aria-hidden="true" />
        </button>
      </div>
      <p className="composer-quote__text">{quote}</p>
    </div>
  );
}

// A sent message that quoted the conversation: the quote, set apart, then the question.
export function QuotedMessage({ quote, text }) {
  return (
    <>
      {/* A span, not a blockquote: the companion's message is a paragraph, which cannot hold one. */}
      <span className="message-quote" role="note" aria-label="Quoted">{quote}</span>
      {text}
    </>
  );
}
