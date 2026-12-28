/* ==========================================================================
   The VibhavGPT Buddy: its data model, presets and validation (Phase 1).

   One account-wide record, saved as account_preferences.buddy (drizzle/0059) and served by /api/me/preferences:

     { v: 1, enabled: boolean, name: string, shape: <BUDDY_SHAPES id>, color: "#rrggbb" }

   This module is the single source of truth for both sides: the API validates and normalizes with it (src/profile/preferences.js) and
   the app draws and edits with it (frontend/src/buddy/). It touches no DOM, React or network, so it can be imported anywhere.

   A missing record (null) means the person has never changed anything: they get DEFAULT_BUDDY, which is on.
   ========================================================================== */

export const BUDDY_VERSION = 1;
export const BUDDY_NAME_MAX = 24;
export const BUDDY_DEFAULT_NAME = "Vibhav";

// The shapes on offer. The ids are stored on accounts, so an id is never renamed or reused; a retired shape stays readable (it falls
// back to the default when drawn). Geometry lives in buddy-shapes.js, keyed by these ids.
export const BUDDY_SHAPES = [
  { id: "cloud", label: "Cloud" },
  { id: "puff", label: "Puff" },
  { id: "bloom", label: "Bloom" },
  { id: "blob", label: "Blob" },
  { id: "bean", label: "Bean" },
];
export const BUDDY_SHAPE_IDS = BUDDY_SHAPES.map((shape) => shape.id);

// Preset colours. The first four are the concept art's clay colours. Any other #rrggbb is allowed too (the custom picker and RGB input).
export const BUDDY_COLORS = [
  { id: "clover", label: "Clover", hex: "#2fb35c" },
  { id: "tangerine", label: "Tangerine", hex: "#f26d3d" },
  { id: "cherry", label: "Cherry", hex: "#e23a3f" },
  { id: "navy", label: "Navy", hex: "#2b4a8b" },
  { id: "sky", label: "Sky", hex: "#3d9be9" },
  { id: "violet", label: "Violet", hex: "#8a5cf0" },
  { id: "bubblegum", label: "Bubblegum", hex: "#f06fae" },
  { id: "sunshine", label: "Sunshine", hex: "#f4b52c" },
];

export const DEFAULT_BUDDY = Object.freeze({
  v: BUDDY_VERSION,
  enabled: true,
  name: BUDDY_DEFAULT_NAME,
  shape: "cloud",
  color: BUDDY_COLORS[0].hex,
});

// Where the buddy may appear. Phase 1 surfaced it on the welcome survey and the two homepages; Phase 2 adds the workspace: a small
// companion in the corner of every signed-in page (BuddyCompanion.jsx), which opens the companion chat. A surface that is not listed never
// shows it; `everywhere` (outside the signed-in app) stays off.
export const BUDDY_SURFACES = Object.freeze({
  onboarding: true,
  home: true,
  settings: true,
  workspace: true,
  everywhere: false,
});

// Moods the figure can show (BuddyFigure's `mood`). Each is a look plus, with motion allowed, a short animation; under reduced motion
// only the still look is kept (a smile, closed happy eyes), never movement.
export const BUDDY_MOODS = ["idle", "happy", "thinking", "talking", "sleepy", "giggle", "wave"];
export const buddySurfaceActive = (surface) => BUDDY_SURFACES[surface] === true;

/* --- Validation ------------------------------------------------------------ */

const HEX = /^#[0-9a-f]{6}$/i;
export const isBuddyColor = (value) => typeof value === "string" && HEX.test(value);
export const isBuddyShape = (value) => BUDDY_SHAPE_IDS.includes(value);

// A name is one short line of plain text: no markup, brackets, quotes or line breaks. An empty name reads as the default name.
export function cleanBuddyName(value) {
  return String(value ?? "")
    .replace(/[<>{}[\]\\`"]/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, BUDDY_NAME_MAX)
    .trim();
}

// Batch 4 (#21): what a buddy may be called. The same words appear wherever a name is refused, on this device or by the server.
export const BUDDY_NAME_NOT_ALLOWED = "Let's give your buddy a different name. Names can't include insults, slurs, explicit words, links or email addresses.";
const NAME_URL_LIKE = /(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|net|org|io|co|app|dev|ai|gg|me|xyz|info|biz|ly|link|site|online|shop|ru|cn|tk)\b)/i;
const NAME_EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/;

/**
 * The checks this device can make before a name is sent: one line, no link and no email address. Returns "" when the name may be sent,
 * or the message to show. The word list lives only on the server (src/security/display-name.js, which also reads past capitals, accents,
 * look-alike letters, digits for letters and spaced-out spelling), so a name that passes here can still be refused there, with the same
 * message.
 */
export function buddyNameIssue(value) {
  const folded = String(value ?? "").normalize("NFKC");
  if (!folded.trim()) return "";
  if (NAME_URL_LIKE.test(folded) || NAME_EMAIL_LIKE.test(folded)) return BUDDY_NAME_NOT_ALLOWED;
  return "";
}

// Every field is re-checked on read: a stored record may come from an older build, and a cached copy from a hand-edited browser.
export function normalizeBuddy(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_BUDDY };
  const name = cleanBuddyName(raw.name);
  return {
    v: BUDDY_VERSION,
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_BUDDY.enabled,
    name: name || BUDDY_DEFAULT_NAME,
    shape: isBuddyShape(raw.shape) ? raw.shape : DEFAULT_BUDDY.shape,
    color: isBuddyColor(raw.color) ? raw.color.toLowerCase() : DEFAULT_BUDDY.color,
  };
}

// Checks a change sent to the API: an object with any of enabled, name, shape, color, and nothing else. Returns { ok, change } or
// { ok: false, code, error } with a message fit to show. Unknown keys are refused, so a typo is never silently dropped.
export function validateBuddyChange(body) {
  const fail = (code, error) => ({ ok: false, code, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("bad_buddy", "Send the buddy as an object.");
  const allowed = ["enabled", "name", "shape", "color"];
  if (Object.keys(body).some((key) => !allowed.includes(key))) return fail("bad_buddy", "That buddy setting is not available.");
  if (!Object.keys(body).length) return fail("bad_buddy", "Nothing to change.");
  const change = {};
  if ("enabled" in body) {
    if (typeof body.enabled !== "boolean") return fail("bad_buddy_enabled", "Send true or false.");
    change.enabled = body.enabled;
  }
  if ("name" in body) {
    if (typeof body.name !== "string" || body.name.length > BUDDY_NAME_MAX * 4) return fail("bad_buddy_name", `Use a name of up to ${BUDDY_NAME_MAX} characters.`);
    change.name = cleanBuddyName(body.name) || BUDDY_DEFAULT_NAME;
  }
  if ("shape" in body) {
    if (!isBuddyShape(body.shape)) return fail("bad_buddy_shape", "That shape is not available.");
    change.shape = body.shape;
  }
  if ("color" in body) {
    if (!isBuddyColor(body.color)) return fail("bad_buddy_color", "Use a colour like #2fb35c.");
    change.color = body.color.toLowerCase();
  }
  return { ok: true, change };
}

/* --- Colour helpers -------------------------------------------------------- */

const clampByte = (value) => Math.min(255, Math.max(0, Math.round(Number(value) || 0)));

export function hexToRgb(hex) {
  if (!isBuddyColor(hex)) return null;
  const n = Number.parseInt(hex.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgbToHex({ r, g, b }) {
  return `#${[r, g, b].map((channel) => clampByte(channel).toString(16).padStart(2, "0")).join("")}`;
}

// Accepts "#abc", "abc", "#aabbcc" or "aabbcc" (any case), as typed into the hex field. Returns "#rrggbb" or null.
export function parseHexInput(value) {
  const text = String(value ?? "").trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(text)) return `#${[...text].map((c) => c + c).join("")}`.toLowerCase();
  if (/^[0-9a-f]{6}$/i.test(text)) return `#${text}`.toLowerCase();
  return null;
}

// Hue (0-360), saturation and value (0-1), for the colour wheel: the wheel's angle is the hue, the distance from its centre the
// saturation, and the brightness slider the value.
export function hexToHsv(hex) {
  const rgb = hexToRgb(hex) ?? hexToRgb(DEFAULT_BUDDY.color);
  const r = rgb.r / 255; const g = rgb.g / 255; const b = rgb.b / 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

export function hsvToHex({ h, s, v }) {
  const hue = ((Number(h) % 360) + 360) % 360;
  const sat = Math.min(1, Math.max(0, Number(s) || 0));
  const val = Math.min(1, Math.max(0, Number(v) || 0));
  const c = val * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = val - c;
  const [r, g, b] = hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x] : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
  return rgbToHex({ r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 });
}

// Mixes the colour toward white (amount > 0) or black (amount < 0), for the clay shading.
export function shadeHex(hex, amount) {
  const rgb = hexToRgb(hex) ?? hexToRgb(DEFAULT_BUDDY.color);
  const target = amount >= 0 ? 255 : 0;
  const t = Math.min(1, Math.abs(amount));
  return rgbToHex({ r: rgb.r + (target - rgb.r) * t, g: rgb.g + (target - rgb.g) * t, b: rgb.b + (target - rgb.b) * t });
}

// WCAG relative luminance, 0 (black) to 1 (white).
export function luminance(hex) {
  const rgb = hexToRgb(hex) ?? hexToRgb(DEFAULT_BUDDY.color);
  const linear = (channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(rgb.r) + 0.7152 * linear(rgb.g) + 0.0722 * linear(rgb.b);
}

// White eyes vanish on a very pale body, so a pale buddy's eyes get a soft dark outline.
export const needsEyeOutline = (hex) => luminance(hex) > 0.6;

export const colorLabel = (hex) => BUDDY_COLORS.find((color) => color.hex === String(hex).toLowerCase())?.label ?? "Custom";
export const shapeLabel = (id) => BUDDY_SHAPES.find((shape) => shape.id === id)?.label ?? BUDDY_SHAPES[0].label;
