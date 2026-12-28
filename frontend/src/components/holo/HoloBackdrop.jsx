import { lazy, Suspense, useEffect, useState } from "react";
import "./HoloBackdrop.css";
import { holoSettings, softwareRenderer } from "./holo-settings.js";

// React Bits' HoloMosaic (HoloMosaic.jsx and .css, kept exactly as published; licence in HoloMosaic.LICENSE.md), as a decorative
// background. Used behind Settings and behind the homepage's Meteor Buddy section (Batch 3B, #33).
//   * Loaded only where it is shown, so it adds nothing to the first download of any page.
//   * It never takes a click, a focus or a scroll: the layer has pointer-events: none. The effect follows the pointer from window
//     events, so it still answers the pointer without sitting in front of anything.
//   * Reduced motion (the device's setting or VibhavGPT's own, data-motion on <html>): one still frame, no pointer response, no intro.
//   * No WebGL 2, or WebGL 2 drawn by the processor instead of a graphics chip (a software renderer): a still CSS gradient in the same
//     colours instead, so the area never goes blank and a device without a GPU is not slowed down by a full-screen shader.
//   * The component itself stops drawing when its area is off screen or the tab is hidden, frees its GPU resources when it unmounts,
//     and recovers from a lost WebGL context. Here its drawing resolution is capped (1.5x on desktop, 1x on touch screens).
//   * Light and dark follow data-theme on <html>. Light is the owner's configuration exactly; dark keeps it and changes only the base
//     and metal colours, so the tiles read as dark glass rather than white.
const HoloMosaic = lazy(() => import("./HoloMosaic.jsx"));

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";
const COARSE_QUERY = "(pointer: coarse)";

function readTheme() {
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}
function readReduced() {
  return Boolean(window.matchMedia?.(REDUCED_QUERY).matches) || document.documentElement.getAttribute("data-motion") === "reduce";
}
export function webgl2Available() {
  try {
    const canvas = document.createElement("canvas");
    // failIfMajorPerformanceCaveat refuses a context the browser would draw in software; the renderer name catches the rest.
    const gl = canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: true });
    if (!gl) return false;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return !softwareRenderer(renderer);
  } catch {
    return false;
  }
}

export default function HoloBackdrop({ className = "" }) {
  const [state, setState] = useState(null);

  useEffect(() => {
    const webgl2 = webgl2Available();
    const read = () => setState({ theme: readTheme(), reduced: readReduced(), coarse: Boolean(window.matchMedia?.(COARSE_QUERY).matches), webgl2 });
    read();
    const reducedQuery = window.matchMedia?.(REDUCED_QUERY);
    reducedQuery?.addEventListener?.("change", read);
    const watch = new MutationObserver(read);
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-motion"] });
    return () => {
      reducedQuery?.removeEventListener?.("change", read);
      watch.disconnect();
    };
  }, []);

  if (!state) return null;
  return (
    <div className={`holo-backdrop${className ? ` ${className}` : ""}`} data-theme-sky={state.theme} data-fallback={state.webgl2 ? undefined : ""} aria-hidden="true">
      {state.webgl2 && (
        <Suspense fallback={null}>
          {/* Colours, pause and pointer settings are read every frame, so a theme or motion change needs no new surface. */}
          <HoloMosaic {...holoSettings(state)} />
        </Suspense>
      )}
    </div>
  );
}
