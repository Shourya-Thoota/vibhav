import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./boot.css";
import { wipeAway } from "./boot-exit.js";

// The loading screen while the session is checked (2026-11-29). It is the same markup as the first frame in index.html, styled by the same
// rules there (the mark, the name and its wipe, the status line), so nothing moves when React takes over from the HTML shell: the wipe even
// carries on from where the first frame had got to. When the screen goes, it wipes away to show the app underneath (boot-exit.js). The wipe
// is still under reduced motion. If the check takes longer than eight seconds, a second line says so and offers Try again, which reloads the
// page; nothing is retried on its own.
export const BOOT_SLOW_AFTER_MS = 8000;

/** The brand's name, wiped in by a block of VibhavGPT blue. The words are drawn by CSS from data-word. */
export function BrandWipe({ at = 0 }) {
  return (
    <span className="boot__word" data-word="VibhavOS" style={at ? { "--boot-at": `-${at}ms` } : undefined}>
      <span className="boot__block" />
    </span>
  );
}

/** How far the first frame's wipe has run, so React's copy continues it instead of starting again. */
const shellPhase = () => Number(document.querySelector("[data-boot-shell] .boot__block")?.getAnimations?.()[0]?.currentTime) || 0;

export default function BootScreen({ slowAfterMs = BOOT_SLOW_AFTER_MS }) {
  const [slow, setSlow] = useState(false);
  const [phase] = useState(shellPhase);
  const screen = useRef(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), slowAfterMs);
    return () => window.clearTimeout(timer);
  }, [slowAfterMs]);
  useLayoutEffect(() => {
    const node = screen.current;
    return () => {
      // Copied now, while it is still on the page; shown only if React really does remove it.
      const copy = node.cloneNode(true);
      queueMicrotask(() => { if (!node.isConnected) wipeAway(copy); });
    };
  }, []);

  return (
    <main className="boot" aria-busy="true" ref={screen}>
      <div className="boot__brand" aria-hidden="true">
        <img className="boot__mark" src="/brand/vibhavgpt-icon-64.png" alt="" width="64" height="64" />
        <BrandWipe at={phase} />
      </div>
      <p className="boot__status" role="status">Opening your workspace…</p>
      {slow && (
        <div className="boot__slow">
          <p>This is taking longer than usual.</p>
          <button type="button" className="boot__retry" onClick={() => window.location.reload()}>Try again</button>
        </div>
      )}
    </main>
  );
}

/** The same wipe inside the app, where the workspace is still getting ready and the sidebar is already there. */
export function WorkspaceLoading({ label = "Opening your workspace" }) {
  return (
    <div className="brand-wipe" role="status">
      <span aria-hidden="true"><BrandWipe /></span>
      <span className="brand-wipe__label">{label}</span>
    </div>
  );
}
