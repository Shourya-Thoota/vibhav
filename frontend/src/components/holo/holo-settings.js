// HoloMosaic's settings for HoloBackdrop.jsx, kept in plain JavaScript so they can be tested without a browser. Light is the owner's
// configuration exactly (Batch 3B, #33); dark keeps it and changes only the base and metal colours.
export const HOLO_LIGHT = { color: "#ffffff", metalColor: "#6b7280", lightMode: true };
export const HOLO_DARK = { color: "#0d0f16", metalColor: "#9aa3b2", lightMode: false };
const SHARED = {
  spectrum: "full",
  tileSize: 1,
  gap: 0.08,
  scatter: 0.3,
  tilt: 0.35,
  saturation: 0.1,
  intensity: 1.4,
  ripple: 0.6,
  glitter: 0.85,
  sheen: 0.8,
  grain: 0.08,
  speed: 0.5,
};

/** Settings for one state of the page: the theme, reduced motion and the kind of pointer. */
export function holoSettings({ theme, reduced, coarse }) {
  return {
    ...SHARED,
    ...(theme === "light" ? HOLO_LIGHT : HOLO_DARK),
    intro: !reduced,
    paused: reduced,
    mouseInteraction: !reduced && !coarse,
    flipOnClick: !reduced && !coarse,
    dpr: coarse ? 1 : Math.min(globalThis.window?.devicePixelRatio || 1, 1.5),
  };
}


/** Whether a WebGL renderer name is a software renderer (drawn by the processor), where HoloMosaic would cost too much to run. */
export function softwareRenderer(name) {
  return /swiftshader|llvmpipe|softpipe|software|microsoft basic render/i.test(String(name ?? ""));
}
