/* ==========================================================================
   "Remember that?" (roadmap 20, 2026-12-23): what a buddy chat may offer to add to the person's buddy preferences.

   - A second opt-in, off by default, that works only while personalization is on (profile.enabled and profile.suggest).
   - It reads only the message the person just typed, on this device, with the fixed patterns below. No model is asked, nothing is sent
     and nothing is counted or scored over time: it notices plain statements ("I love chess", "keep your replies short"), it does not
     guess at what someone is like.
   - It only offers. The preference is saved when the person taps Remember, through the same checked API as Settings, and can be edited or
     deleted there. What they set themselves is never replaced without that tap, and the offer says what it would replace.
   - A message that touches health, relationships, belief, politics, money, substances or distress is left alone entirely.
   - English only for now; anyone can write their preferences in any language in Settings.

   Pure: no DOM, React or network.
   ========================================================================== */
import {
  BUDDY_DETAIL_LEVELS, BUDDY_ENERGY_LEVELS, BUDDY_GOALS_MAX, BUDDY_GOAL_LENGTH, BUDDY_HUMOR_LEVELS, BUDDY_INTERESTS_MAX, BUDDY_INTEREST_LENGTH,
  BUDDY_NOTES_LENGTH, EMPTY_BUDDY_PROFILE, levelLabel, normalizeBuddyProfile, sensitiveProfileText,
} from "./buddy-profile.js";

const PRIVATE_TOPIC = new RegExp(`\\b(?:${[
  // Health, body and distress.
  "health", "depress\\w*", "anxi\\w*", "panic\\w*", "suicid\\w*", "self[- ]?harm\\w*", "die", "dying", "dead", "death", "kill\\w*", "hurt\\w*", "cry(?:ing)?", "cried", "lonely", "alone", "hopeless", "worthless", "abus\\w*", "assault\\w*",
  "adhd", "autis\\w*", "bipolar", "ocd", "ptsd", "diagnos\\w*", "disorder\\w*", "disease\\w*", "illness\\w*", "sick", "cancer", "diabet\\w*", "disab\\w*", "therap\\w*", "medic(?:ation|ine)\\w*", "pregnan\\w*", "surgery", "doctor", "hospital",
  "weight", "calorie\\w*", "diet\\w*", "fasting", "skinny", "fat",
  // People and relationships.
  "mom", "mum", "mother", "dad", "father", "parents?", "brother", "sister", "son", "daughter", "kids?", "wife", "husband", "boyfriend", "girlfriend", "partner", "crush", "ex", "dating", "divorc\\w*", "marriage",
  // Belief, politics and identity.
  "god", "jesus", "allah", "church", "mosque", "bible", "quran", "pray\\w*", "religio\\w*", "christian\\w*", "muslim\\w*", "islam\\w*", "hindu\\w*", "jewish", "judaism", "sikh\\w*", "buddhis\\w*", "atheis\\w*",
  "politic\\w*", "democrats?", "republicans?", "election\\w*", "vot(?:e|ing)", "gay", "lesbian", "bisexual", "queer", "trans", "transgender", "sex\\w*", "porn\\w*", "nudes?", "immigra\\w*", "visa",
  // Money and substances.
  "salary", "debt\\w*", "loans?", "bank\\w*", "broke", "gambl\\w*", "bet(?:ting)?", "drugs?", "weed", "cannabis", "marijuana", "alcohol", "beer", "wine", "vodka", "whisk(?:e)?y", "drunk", "drinking", "smok\\w*", "vap(?:e|ing)", "guns?", "weapons?",
].join("|")})\\b`, "i");

// The statement has to be the person's own and stand at the start of a clause: "I love chess", "...and I love chess", not "people say I love
// chess", "do I love chess" or "if I love chess".
const CLAUSE = "(?:^|[.!?;,:\\n]\\s*|\\b(?:and|also|but|because|btw|well|yeah|haha|honestly|actually)\\s+)";
const ADVERB = "(?:(?:really|absolutely|totally|just|also|still|genuinely|kinda|actually)\\s+)*";
const INTERESTS = [
  new RegExp(`${CLAUSE}i\\s+${ADVERB}(?:love|like|enjoy|adore)\\s+(.+)`, "i"),
  new RegExp(`${CLAUSE}i(?:'m| am)\\s+${ADVERB}(?:into|interested in|obsessed with|passionate about|a (?:big |huge )?fan of)\\s+(.+)`, "i"),
  new RegExp(`${CLAUSE}my (?:favou?rite )?hobb(?:y is|ies are)\\s+(.+)`, "i"),
];
const GOAL_VERBS = "learn|improve|get better at|practi[cs]e|finish|write|read|run|build|start|become|master|grow|make time for|wake up";
const GOALS = [
  [new RegExp(`${CLAUSE}my (?:main |big |biggest )?goal(?: this (?:year|month|summer|week))? is (?:to )?(.+)`, "i"), ""],
  [new RegExp(`${CLAUSE}i(?:'m| am)\\s+${ADVERB}trying to\\s+((?:${GOAL_VERBS})\\b.*)`, "i"), ""],
  [new RegExp(`${CLAUSE}i\\s+${ADVERB}(?:want|plan|hope) to\\s+((?:${GOAL_VERBS})\\b.*)`, "i"), ""],
  [new RegExp(`${CLAUSE}i(?:'m| am)\\s+${ADVERB}learning\\s+(.+)`, "i"), "Learn "],
  [new RegExp(`${CLAUSE}i(?:'m| am)\\s+${ADVERB}training for\\s+(.+)`, "i"), "Train for "],
  [new RegExp(`${CLAUSE}i(?:'m| am)\\s+${ADVERB}studying for\\s+(.+)`, "i"), "Study for "],
  [new RegExp(`${CLAUSE}i(?:'m| am)\\s+${ADVERB}preparing for\\s+(.+)`, "i"), "Prepare for "],
];

const REPLIES = "(?:answers|replies|responses|messages)";
const LEVELS = [
  ["detail", "brief", new RegExp(`\\b(?:keep (?:it|them|your ${REPLIES}) (?:short|shorter|brief)|short(?:er)? ${REPLIES}|be (?:more )?(?:brief|concise)|(?:that(?:'s| was| is)|you(?:'re| are)|your ${REPLIES} (?:are|were)) (?:way |a bit |a little )?too (?:long|wordy))\\b`, "i"), "Keep replies brief from now on?"],
  ["detail", "detailed", new RegExp(`\\b(?:longer ${REPLIES}|more detailed ${REPLIES}|(?:give me|go into) more detail|(?:that(?:'s| was| is)|your ${REPLIES} (?:are|were)) too short)\\b`, "i"), "Give more detailed replies from now on?"],
  ["energy", "calm", /\b(?:tone it down|less energy|be (?:more calm|calmer)|too (?:hyper|energetic))\b/i, "Keep it calm from now on?"],
  ["energy", "lively", /\b(?:more energy|be (?:more )?(?:energetic|lively|livelier))\b/i, "Bring more energy from now on?"],
  ["humor", "gentle", /\b(?:(?:no|fewer|less|stop (?:with )?the) (?:more )?jokes|(?:stop|less) joking|don't joke)\b/i, "Go easy on the jokes from now on?"],
  ["humor", "silly", /\b(?:more jokes|joke more|be (?:funnier|sillier|more silly))\b/i, "Be sillier from now on?"],
];
const LISTS = { detail: BUDDY_DETAIL_LEVELS, energy: BUDDY_ENERGY_LEVELS, humor: BUDDY_HUMOR_LEVELS };

const NAME = /\b(?:(?:[Cc]all me|[Ii] go by)\s+(\p{Lu}[\p{L}'-]{1,23})|[Mm]y name(?:'s| is)\s+(?!(?:not|a|an|the|on|in|so|too|also|just|kind|kinda|really|pretty|hard|long|short|weird|spelled|pronounced)\b)(\p{L}[\p{L}'-]{1,23}))(?=$|[\s.,!?])/u;

// Where a statement stops being about the thing itself.
const INTEREST_END = /[.,!?;:()\n]|\s(?:and|or|but|because|cause|cuz|since|so|when|while|which|that|with|for|if|though|although|than|more|especially|right now|today|tonight|lately|these days|a lot|very much|too|as well|btw|lol|haha)\b.*/i;
const GOAL_END = /[.!?;:()\n]|\s(?:but|because|cause|cuz|so|though|although|and i|which|btw|lol|haha)\b.*/i;
// "I like it", "I love how you...", "I like your hat": about this chat, or nothing that stands on its own.
const POINTS_ELSEWHERE = /\b(?:it|its|this|that|these|those|you|your|yours|he|him|his|she|her|hers|they|them|their|we|us|our|me|my|mine|someone|something|everything|anything|nothing|everyone|one|ones|stuff|things?)\b/i;
const NOT_A_THING = /^(?:about|most|best|least|how|when|what|where|who|why|if|being|having|to be|not)\b/i;
const ABOUT_REPLIES = /\b(?:answers?|repl(?:y|ies)|responses?|messages?|explanations?|jokes?|details?|chats?|talking)\b/i;

const words = (text) => text.split(/\s+/).filter(Boolean).length;
const same = (list, value) => list.some((item) => item.toLowerCase() === value.toLowerCase());
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const keep = (value, max) => Boolean(value) && value.length >= 2 && value.length <= max && /\p{L}{2}/u.test(value) && !/[<>{}[\]\\`"@#]/.test(value) && !sensitiveProfileText(value);

function interestIn(text) {
  for (const pattern of INTERESTS) {
    const value = text.match(pattern)?.[1]?.replace(INTEREST_END, "").trim().replace(/^(?:to|the|a|an|some|all)\s+/i, "").trim();
    if (value && words(value) <= 4 && keep(value, BUDDY_INTEREST_LENGTH) && !POINTS_ELSEWHERE.test(value) && !NOT_A_THING.test(value) && !ABOUT_REPLIES.test(value)) return value;
  }
  return "";
}

function goalIn(text) {
  for (const [pattern, lead] of GOALS) {
    const rest = text.match(pattern)?.[1]?.replace(GOAL_END, "").replace(/,.*$/, "").trim();
    const value = rest ? capital(`${lead}${rest}`) : "";
    if (value && words(value) >= 2 && words(value) <= 12 && keep(value, BUDDY_GOAL_LENGTH) && !/\b(?:it|this|that|you|your)\b/i.test(value)) return value;
  }
  return "";
}

/**
 * What to offer after `message`, or null. One offer at most: how the buddy should talk comes first, then the name, a goal, an interest.
 * { id, field, value, question, replaces } where `replaces` names a choice of the person's own that saying yes would change.
 */
export function suggestBuddyPreference(message, rawProfile, { dismissed = new Set() } = {}) {
  const profile = normalizeBuddyProfile(rawProfile);
  const text = String(message ?? "").replace(/[‘’]/g, "'").trim();
  if (!profile.enabled || !profile.suggest || !text || text.length > 600 || PRIVATE_TOPIC.test(text) || sensitiveProfileText(text)) return null;
  const offers = [];
  for (const [field, value, pattern, question] of LEVELS) {
    if (!pattern.test(text) || profile[field] === value) continue;
    offers.push({ id: `${field}:${value}`, field, value, question, replaces: profile[field] === EMPTY_BUDDY_PROFILE[field] ? "" : levelLabel(LISTS[field], profile[field]) });
  }
  const named = text.match(NAME);
  const name = named?.[1] ?? named?.[2];
  if (name && !/\bcall me\b/i.test(profile.notes)) {
    const value = `Call me ${capital(name)}.`;
    if (keep(value, BUDDY_NOTES_LENGTH) && `${profile.notes} ${value}`.trim().length <= BUDDY_NOTES_LENGTH) offers.push({ id: `notes:${name.toLowerCase()}`, field: "notes", value, question: `Call you ${capital(name)} from now on?`, replaces: "" });
  }
  const goal = goalIn(text);
  if (goal && profile.goals.length < BUDDY_GOALS_MAX && !same(profile.goals, goal)) offers.push({ id: `goals:${goal.toLowerCase()}`, field: "goals", value: goal, question: `Remember this goal: “${goal}”?`, replaces: "" });
  const interest = interestIn(text);
  if (interest && profile.interests.length < BUDDY_INTERESTS_MAX && !same(profile.interests, interest)) offers.push({ id: `interests:${interest.toLowerCase()}`, field: "interests", value: interest, question: `Remember that you like “${interest}”?`, replaces: "" });
  return offers.find((offer) => !dismissed.has(offer.id)) ?? null;
}

/** The change to send for an accepted offer, worked out from the profile as it is now; null when there is nothing left to add. */
export function acceptBuddySuggestion(rawProfile, offer) {
  const profile = normalizeBuddyProfile(rawProfile);
  if (!offer || !profile.enabled || !profile.suggest) return null;
  const { field, value } = offer;
  if (field in LISTS) return profile[field] === value ? null : { [field]: value };
  if (field === "notes") return { notes: `${profile.notes} ${value}`.trim() };
  if (same(profile[field], value) || profile[field].length >= (field === "goals" ? BUDDY_GOALS_MAX : BUDDY_INTERESTS_MAX)) return null;
  return { [field]: [...profile[field], value] };
}
