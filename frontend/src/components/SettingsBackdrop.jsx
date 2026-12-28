import { useEffect, useState } from "react";
import HoloBackdrop from "./holo/HoloBackdrop.jsx";
import { SETTINGS_BACKDROP_WIDE_QUERY as WIDE } from "../settings-backdrop-rules.js";

// The HoloMosaic background behind the Settings panel (Batch 3B, #33), replacing the splash cursor. It shows only where the backdrop is
// visible: at phone widths the panel fills the screen, so nothing is drawn there. Reduced motion, missing WebGL 2, theme, pausing when
// hidden and freeing the GPU on close are handled by HoloBackdrop and the component itself.
export default function SettingsBackdrop() {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const query = window.matchMedia?.(WIDE);
    const update = () => setWide(Boolean(query?.matches));
    update();
    query?.addEventListener?.("change", update);
    return () => query?.removeEventListener?.("change", update);
  }, []);
  return wide ? <HoloBackdrop className="settings-backdrop" /> : null;
}
