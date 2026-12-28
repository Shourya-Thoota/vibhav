/* ==========================================================================
   What the buddy knows about how a person likes to talk (Batch 4, #20).

   An opt-in profile, saved as account_preferences.buddy_profile (drizzle/0061) and served by /api/me/preferences:

     { v: 1, enabled, suggest, detail, energy, humor, interests: string[], goals: string[], notes }

   - Off until the person turns it on. A missing record means never set up: off and empty.
   - Only what the person types or picks in Settings, or taps Remember on, is saved. `suggest` (a second opt-in, off by default) lets a
     buddy chat offer to add something the person just said (buddy-suggestions.js); nothing is saved without that tap. The companion chat
     stays a temporary chat (no memories read or written, deleted after 24 hours).
   - It can be seen and edited in full, paused (kept but not used) and reset (deleted) at any time.
   - It reaches the model only in the companion chat, only while on, and only as data in a user message (src/chat/companion.js).

   Shared by the API (validation) and the app (the editor), so it touches no DOM, React or network.
   ========================================================================== */

export const BUDDY_PROFILE_VERSION = 1;

export const BUDDY_DETAIL_LEVELS = [
  { id: "brief", label: "Brief" },
  { id: "balanced", label: "Balanced" },
  { id: "detailed", label: "Detailed" },
];
export const BUDDY_ENERGY_LEVELS = [
  { id: "calm", label: "Calm" },
  { id: "balanced", label: "Balanced" },
  { id: "lively", label: "Lively" },
];
export const BUDDY_HUMOR_LEVELS = [
  { id: "gentle", label: "Gentle" },
  { id: "playful", label: "Playful" },
  { id: "silly", label: "Silly" },
];

export const BUDDY_INTERESTS_MAX = 8;
export const BUDDY_INTEREST_LENGTH = 40;
export const BUDDY_GOALS_MAX = 5;
export const BUDDY_GOAL_LENGTH = 80;
export const BUDDY_NOTES_LENGTH = 280;

export const EMPTY_BUDDY_PROFILE = Object.freeze({
  v: BUDDY_PROFILE_VERSION,
  enabled: false,
  suggest: false,
  detail: "balanced",
  energy: "balanced",
  humor: "playful",
  interests: Object.freeze([]),
  goals: Object.freeze([]),
  notes: "",
});

const ids = (list) => list.map((item) => item.id);
const oneOf = (list, value, fallback) => (ids(list).includes(value) ? value : fallback);

// One line of plain text, the way the buddy's name is kept: no markup, brackets, quotes or line breaks.
function cleanLine(value, max) {
  return String(value ?? "")
    .replace(/[<>{}[\]\\`"]/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

function cleanList(value, max, length) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const line = cleanLine(item, length);
    const key = line.toLowerCase();
    if (!line || seen.has(key)) continue;
    seen.add(key);
    out.push(line);
    if (out.length >= max) break;
  }
  return out;
}

/** Every field re-checked on read: a stored record may come from an older build. */
export function normalizeBuddyProfile(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...EMPTY_BUDDY_PROFILE, interests: [], goals: [] };
  return {
    v: BUDDY_PROFILE_VERSION,
    enabled: raw.enabled === true,
    suggest: raw.suggest === true,
    detail: oneOf(BUDDY_DETAIL_LEVELS, raw.detail, EMPTY_BUDDY_PROFILE.detail),
    energy: oneOf(BUDDY_ENERGY_LEVELS, raw.energy, EMPTY_BUDDY_PROFILE.energy),
    humor: oneOf(BUDDY_HUMOR_LEVELS, raw.humor, EMPTY_BUDDY_PROFILE.humor),
    interests: cleanList(raw.interests, BUDDY_INTERESTS_MAX, BUDDY_INTEREST_LENGTH),
    goals: cleanList(raw.goals, BUDDY_GOALS_MAX, BUDDY_GOAL_LENGTH),
    notes: cleanLine(raw.notes, BUDDY_NOTES_LENGTH),
  };
}

export const buddyProfileHasContent = (profile) => {
  const p = normalizeBuddyProfile(profile);
  return p.interests.length > 0 || p.goals.length > 0 || Boolean(p.notes);
};

/* --- Sensitive details ------------------------------------------------------- */

// The profile is for how someone likes to talk, not for personal records. Contact details, long numbers (card, account, ID or phone
// numbers) and anything about passwords are refused, so they are never kept by mistake.
export const BUDDY_PROFILE_SENSITIVE = "Leave out contact details, long numbers and passwords. Your buddy only needs how you like to talk and what you're into.";
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const URL_LIKE = /(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/i;
const LONG_NUMBER = /(?:\d[\s.-]?){7,}/;
const SECRET_WORDS = /\b(?:password|passcode|passwd|pin code|ssn|social security|aadhaar|pan card|cvv|iban|routing number|account number|api key|secret key)\b/i;

/** "" when the text is fine to keep, or the message to show. */
export function sensitiveProfileText(value) {
  const text = String(value ?? "").normalize("NFKC");
  if (!text.trim()) return "";
  if (EMAIL.test(text) || URL_LIKE.test(text) || LONG_NUMBER.test(text) || SECRET_WORDS.test(text)) return BUDDY_PROFILE_SENSITIVE;
  return "";
}

/* --- Changes sent to the API ------------------------------------------------- */

const FIELDS = ["enabled", "suggest", "detail", "energy", "humor", "interests", "goals", "notes"];

/**
 * A change to the profile: an object with any of FIELDS and nothing else, or null to reset (delete) it.
 * Returns { ok: true, reset: true } | { ok: true, change } | { ok: false, code, error }, with a message fit to show.
 */
export function validateBuddyProfileChange(body) {
  const fail = (code, error) => ({ ok: false, code, error });
  if (body === null) return { ok: true, reset: true };
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("bad_buddy_profile", "Send the profile as an object.");
  if (Object.keys(body).some((key) => !FIELDS.includes(key))) return fail("bad_buddy_profile", "That profile setting is not available.");
  if (!Object.keys(body).length) return fail("bad_buddy_profile", "Nothing to change.");
  const change = {};
  for (const key of ["enabled", "suggest"]) {
    if (!(key in body)) continue;
    if (typeof body[key] !== "boolean") return fail(`bad_buddy_profile_${key}`, "Send true or false.");
    change[key] = body[key];
  }
  for (const [key, list] of [["detail", BUDDY_DETAIL_LEVELS], ["energy", BUDDY_ENERGY_LEVELS], ["humor", BUDDY_HUMOR_LEVELS]]) {
    if (!(key in body)) continue;
    if (!ids(list).includes(body[key])) return fail(`bad_buddy_profile_${key}`, "That choice is not available.");
    change[key] = body[key];
  }
  for (const [key, max, length, noun] of [["interests", BUDDY_INTERESTS_MAX, BUDDY_INTEREST_LENGTH, "interest"], ["goals", BUDDY_GOALS_MAX, BUDDY_GOAL_LENGTH, "goal"]]) {
    if (!(key in body)) continue;
    const value = body[key];
    if (!Array.isArray(value) || value.length > max || value.some((item) => typeof item !== "string" || item.length > length * 2)) {
      return fail(`bad_buddy_profile_${key}`, `Up to ${max} ${noun}s, each up to ${length} characters.`);
    }
    if (value.some((item) => sensitiveProfileText(item))) return fail("buddy_profile_sensitive", BUDDY_PROFILE_SENSITIVE);
    change[key] = cleanList(value, max, length);
  }
  if ("notes" in body) {
    if (typeof body.notes !== "string" || body.notes.length > BUDDY_NOTES_LENGTH * 2) return fail("bad_buddy_profile_notes", `Notes can be up to ${BUDDY_NOTES_LENGTH} characters.`);
    if (sensitiveProfileText(body.notes)) return fail("buddy_profile_sensitive", BUDDY_PROFILE_SENSITIVE);
    change.notes = cleanLine(body.notes, BUDDY_NOTES_LENGTH);
  }
  return { ok: true, change };
}

/** Only the fields that differ, for a save that never writes back what the person did not touch. */
export function buddyProfileChanges(base, next) {
  const from = normalizeBuddyProfile(base);
  const to = normalizeBuddyProfile(next);
  return Object.fromEntries(FIELDS.filter((key) => JSON.stringify(from[key]) !== JSON.stringify(to[key])).map((key) => [key, to[key]]));
}

export const levelLabel = (list, id) => list.find((item) => item.id === id)?.label ?? "";
