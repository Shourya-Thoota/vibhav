import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useBackDismiss } from "../ui.jsx";

const FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/**
 * A modal panel for work that needs more room than a dialog: the connector detail panel ("side", beside the page) and the skill
 * editor and importer ("page", most of the window). On a phone both fill the screen.
 *
 * Behaves as a dialog: focus moves in and is kept in, Escape and Back close it, and focus returns to whatever opened it. `onClose` is
 * always asked; a caller with unsaved work decides there whether to close (the skill editor confirms first).
 */
export function Sheet({ open, onClose, label, labelledBy, variant = "side", className = "", children }) {
  const panelRef = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useBackDismiss(open, () => closeRef.current?.());

  useEffect(() => {
    if (!open) return undefined;
    // What had focus before the sheet opened gets it back on close. Fields ask for first focus with data-autofocus, not React's
    // autoFocus: that focuses during commit, before this runs, and the opener would be lost.
    const previous = document.activeElement;
    const onKeyDown = (event) => {
      // A menu or picker open inside the sheet handles its own Escape first (useDismiss stops it there).
      if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); closeRef.current?.(); return; }
      if (event.key !== "Tab") return;
      const focusable = [...(panelRef.current?.querySelectorAll(FOCUSABLE) ?? [])].filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !panelRef.current.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKeyDown);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (panel && !panel.contains(document.activeElement)) (panel.querySelector("[data-autofocus], [autofocus]") ?? panel).focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = overflow;
      if (previous && document.contains(previous)) previous.focus?.({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;
  return createPortal(
    <div className="ext-sheet-scrim" data-variant={variant} role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget) closeRef.current?.(); }}>
      <div
        ref={panelRef}
        className={`ext-sheet ext-sheet--${variant} ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label={labelledBy ? undefined : label}
        aria-labelledby={labelledBy}
        tabIndex={-1}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

export default Sheet;
