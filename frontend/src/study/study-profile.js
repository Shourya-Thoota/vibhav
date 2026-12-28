/* ==========================================================================
   The learning profile (roadmap 27): how a person wants Study to teach them.

     { v: 1, enabled, goals, knowledge, pace, explanations, feedback: { too_fast, too_basic, too_long, more_examples } }

   - Off until the person turns it on. A missing record means never set up: off and empty.
   - Everything the model is told is something the person typed or picked. `feedback` counts what they tapped under Study replies while
     the profile was on; two of the same become a suggestion ("Go slower?") that changes nothing until they accept it, and a choice they
     already made is never second-guessed. There are no "learning styles", and nothing is inferred from what they write or get wrong.
   - It can be seen and edited in full, turned off (kept, but not used or added to), and deleted, at any time.
   - It reaches the model only in Study, never in a temporary chat, and only as data in a user message (src/study/profile.js).

   Shared by the API (validation) and the app (the editor), so it touches no DOM, React or network.
   ========================================================================== */
import { sensitiveProfileText } from "../buddy/buddy-profile.js";

export const STUDY_PROFILE_VERSION = 1;
export const PACES = Object.freeze([
  { id: "slower", label: "Slower", says: "Take it slowly: one idea at a time, checking each before the next." },
  { id: "standard", label: "Steady", says: "A steady pace." },
  { id: "faster", label: "Faster", says: "Move quickly: skip what they already know and go to the harder part." },
]);
export const EXPLANATIONS = Object.freeze([
  { id: "short", label: "Short first", says: "A short answer first, with more only when asked." },
  { id: "steps", label: "Step by step", says: "Worked through step by step." },
  { id: "examples", label: "Examples first", says: "Start from a worked example, then the rule." },
]);
export const GOALS_LENGTH = 300;
export const KNOWLEDGE_LENGTH = 300;

/** What a person can tap under a Study reply. `asks` goes into the message box, unsent; `leads` is what two taps suggest. */
export const FEEDBACK = Object.freeze([
  { id: "too_fast", label: "Too fast", asks: "Can you go through that again, more slowly, one step at a time?", leads: { pace: "slower" }, suggestion: "Go slower in Study?" },
  { id: "too_basic", label: "Too basic", asks: "I know this part already. Can you go further?", leads: { pace: "faster" }, suggestion: "Go faster in Study?" },
  { id: "too_long", label: "Too long", asks: "Can you say that in a few sentences?", leads: { explanations: "short" }, suggestion: "Give short answers first in Study?" },
  { id: "more_examples", label: "Show an example", asks: "Can you show me a worked example of that?", leads: { explanations: "examples" }, suggestion: "Start from examples in Study?" },
]);
export const FEEDBACK_IDS = Object.freeze(FEEDBACK.map((item) => item.id));
export const FEEDBACK_NEEDED = 2;
const FEEDBACK_MAX = 999;

const ids = (list) => list.map((item) => item.id);
const cleanLine = (value, max) => String(value ?? "").replace(/[<>{}[\]\\`"]/g, "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
const noFeedback = () => Object.fromEntries(FEEDBACK_IDS.map((id) => [id, 0]));

/** Every field re-checked on read: a stored record may come from an older build. */
export function normalizeStudyProfile(raw) {
  const from = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const feedback = noFeedback();
  for (const id of FEEDBACK_IDS) { const count = from.feedback?.[id]; if (Number.isInteger(count) && count > 0) feedback[id] = Math.min(count, FEEDBACK_MAX); }
  return {
    v: STUDY_PROFILE_VERSION,
    enabled: from.enabled === true,
    goals: cleanLine(from.goals, GOALS_LENGTH),
    knowledge: cleanLine(from.knowledge, KNOWLEDGE_LENGTH),
    pace: ids(PACES).includes(from.pace) ? from.pace : null,
    explanations: ids(EXPLANATIONS).includes(from.explanations) ? from.explanations : null,
    feedback,
  };
}

/** The changes their own feedback points to, strongest first. A field they already chose is never suggested over. */
export function profileSuggestions(raw) {
  const profile = normalizeStudyProfile(raw);
  if (!profile.enabled) return [];
  const taken = new Set();
  return FEEDBACK
    .map((item) => ({ ...item, count: profile.feedback[item.id], field: Object.keys(item.leads)[0] }))
    .filter((item) => item.count >= FEEDBACK_NEEDED && profile[item.field] === null)
    .sort((a, b) => b.count - a.count)
    // "Too fast" and "Too basic" pull the same setting two ways: only the one they said more often is offered, and neither when even.
    .filter((item, _index, all) => !all.some((other) => other !== item && other.field === item.field && other.count === item.count))
    .filter((item) => (taken.has(item.field) ? false : taken.add(item.field)));
}

const FIELDS = ["enabled", "goals", "knowledge", "pace", "explanations", "clearFeedback"];

/** A change to the profile: any of FIELDS and nothing else. { ok: true, change, clear } | { ok: false, code, error }, fit to show. */
export function validateStudyProfileChange(body) {
  const fail = (code, error) => ({ ok: false, code, error });
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length) return fail("bad_study_profile", "Nothing to change.");
  if (Object.keys(body).some((key) => !FIELDS.includes(key))) return fail("bad_study_profile", "That learning setting is not available.");
  const change = {};
  if ("enabled" in body) {
    if (typeof body.enabled !== "boolean") return fail("bad_study_profile", "Send true or false.");
    change.enabled = body.enabled;
  }
  for (const [key, max, what] of [["goals", GOALS_LENGTH, "Goals"], ["knowledge", KNOWLEDGE_LENGTH, "What you know already"]]) {
    if (!(key in body)) continue;
    if (typeof body[key] !== "string") return fail("bad_study_profile", `${what} must be text.`);
    if (cleanLine(body[key], Infinity).length > max) return fail("too_long", `${what} can be up to ${max} characters.`);
    if (sensitiveProfileText(body[key])) return fail("sensitive", "Leave out contact details, long numbers and passwords. Study only needs what you're learning.");
    change[key] = cleanLine(body[key], max);
  }
  for (const [key, list] of [["pace", PACES], ["explanations", EXPLANATIONS]]) {
    if (!(key in body)) continue;
    if (body[key] !== null && !ids(list).includes(body[key])) return fail("bad_study_profile", "That choice is not available.");
    change[key] = body[key];
  }
  let clear = [];
  if ("clearFeedback" in body) {
    clear = body.clearFeedback === "all" ? [...FEEDBACK_IDS] : Array.isArray(body.clearFeedback) ? body.clearFeedback : [null];
    if (clear.some((id) => !FEEDBACK_IDS.includes(id))) return fail("bad_study_profile", "That feedback is not available.");
  }
  return { ok: true, change, clear };
}
