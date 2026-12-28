import { calendar } from "./research.js";

// The period a question asks about, as real dates. Production, 2026-12-15: "What major discoveries has NASA announced in the past seven
// days?" was searched with no date limit, so news directories and older articles were cited; its follow-up "What about the week before
// that?" was answered for whichever weekly recap a page happened to contain. A period is now worked out here, from the server's own
// date, and a follow-up that steps back ("the week before that") steps back from the period the conversation already asked about.

const DAY_MS = 86_400_000;
const NUMBER_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, twenty: 20, thirty: 30, few: 3, couple: 2 };
const COUNT = String.raw`(\d{1,2}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty|thirty|few|couple(?:\s+of)?)`;
// A rolling window ending today: "in the past seven days", "over the last 2 weeks", "the past month".
const ROLLING = new RegExp(String.raw`\b(?:past|last|previous)\s+(?:${COUNT}\s+)?(days?|weeks?|months?)\b(?!\s+of\b)`, "i");
// "Today" is left to the live-information path: scoreboards, quotes and schedules are current but often carry no date of their own.
const CALENDAR = /\b(yesterday|this\s+(?:week|month))\b/i;
// "the week before that", "the month before", "a week earlier": one step back from the period already asked about.
const STEP_BACK = /\b(?:the\s+)?(day|week|month)\s+(?:before|prior(?:\s+to)?|earlier(?:\s+than)?)(?:\s+(?:that|then|it|this))?\b|\b(?:a|one)\s+(day|week|month)\s+earlier\b/gi;

// Only skip a prior turn if the entire question is a date adjustment.
// A new topic mentioning "the week before" must stop the lookup.
const STEP_ONLY = new RegExp(String.raw`^(?:(?:and|what about|how about)\s+)?(?:${STEP_BACK.source})[?!.]*$`, "i");
export const DATE_HISTORY_LIMIT = 6;
const PERIOD_ONLY = new RegExp(String.raw`^(?:(?:and|what about|how about|instead|check)\s+)?(?:for\s+)?(?:the\s+)?(${ROLLING.source}|${CALENDAR.source}|today|tonight|last night|(?:last|this|past) year)\s*[?!.]*$`, "i");

export function followUpPeriod(message) {
  return String(message ?? "").trim().match(PERIOD_ONLY)?.[1] ?? null;
}

export const isStepOnly = message => STEP_ONLY.test(String(message ?? "").trim());

export function stepBackTopic(message, history) {
  if (!isStepOnly(message)) return null;
  let remaining = DATE_HISTORY_LIMIT;
  let adjusted = false;
  for (let i = history.length - 1; i >= 0 && remaining; i--) {
    const item = history[i];
    if (item?.role !== "user" || typeof item.content !== "string") continue;
    remaining--;
    const text = item.content.trim();
    if (STEP_ONLY.test(text)) continue;
    if (followUpPeriod(text)) {
      adjusted = true;
      continue;
    }
    return adjusted || ROLLING.test(text) || CALENDAR.test(text) ? text : null;
  }
  return null;
}

const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (value) => Date.parse(`${value}T00:00:00Z`);
const countOf = (word) => {
  if (!word) return 1;
  const key = word.toLowerCase().replace(/\s+of$/, "");
  return /^\d+$/.test(key) ? Number(key) : NUMBER_WORDS[key] ?? 1;
};
const unitDays = (unit) => (/^day/i.test(unit) ? 1 : /^week/i.test(unit) ? 7 : 30);

/** The period one message names, relative to `today` (YYYY-MM-DD): { from, to } or null. Ranges of something else ("the last three months
 * of World War II") are not periods. */
export function windowIn(text, today) {
  const value = String(text ?? "");
  const end = dayMs(today);
  if (!Number.isFinite(end)) return null;
  const rolling = value.match(ROLLING);
  if (rolling) {
    if (countOf(rolling[1]) === 0) return null;
    // "Last month" names a calendar month. "Past month" and counted
    // intervals (e.g. "last 2 weeks") retain the rolling-window behavior.
    if (/^(?:last|previous)\s+(week|month)$/i.test(rolling[0])) {
      const date = new Date(end);
      const month = rolling[2].toLowerCase() === "month";
      const boundary = month ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
        : end - ((date.getUTCDay() + 6) % 7) * DAY_MS;
      const from = month ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1) : boundary - 7 * DAY_MS;
      return { from: iso(from), to: iso(boundary - DAY_MS), days: (boundary - from) / DAY_MS, at: rolling.index + rolling[0].length };
    }
    const days = Math.min(366, countOf(rolling[1]) * unitDays(rolling[2]));
    return { from: iso(end - (days - 1) * DAY_MS), to: today, days, at: rolling.index + rolling[0].length };
  }
  const calendarMatch = value.match(CALENDAR);
  if (!calendarMatch) return null;
  const word = calendarMatch[1].toLowerCase().replace(/\s+/g, " ");
  const at = calendarMatch.index + calendarMatch[0].length;
  if (word === "yesterday") return { from: iso(end - DAY_MS), to: iso(end - DAY_MS), days: 1, at };
  const date = new Date(end);
  const from = word === "this week" ? end - ((date.getUTCDay() + 6) % 7) * DAY_MS : Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  return { from: iso(from), to: today, days: Math.round((end - from) / DAY_MS) + 1, at };
}

function stepsIn(text, after = 0) {
  const steps = [];
  for (const match of String(text ?? "").slice(after).matchAll(STEP_BACK)) steps.push((match[1] || match[2]).toLowerCase());
  return steps;
}

function stepBack(window, unit) {
  const to = dayMs(window.from) - DAY_MS;
  if (unit === "month" && window.from.endsWith("-01")) {
    return { from: iso(to).slice(0, 7) + "-01", to: iso(to) };
  }
  const days = unitDays(unit);
  return { from: iso(to - (days - 1) * DAY_MS), to: iso(to), days };
}

const dayOf = (value) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10)
  : value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : null);

/**
 * The period this turn asks about, worked out from the message and, for a follow-up that steps back, from the earlier questions it
 * continues: { from, to } (inclusive YYYY-MM-DD) or null. A period an earlier question named keeps the date it was asked on.
 */
export function conversationWindow(message, history = [], today, zone = "UTC") {
  const own = windowIn(message, today);
  if (own) return finish(own, stepsIn(message, own.at));
  let steps = stepsIn(message);
  if (!steps.length || (!isStepOnly(message) && !/\b(?:before|prior to|earlier than)\s+(?:that|then|it|this)\b/i.test(message))) return null;
  const earlier = (Array.isArray(history) ? history : []).filter((item) => item?.role === "user" && typeof item.content === "string").slice(-DATE_HISTORY_LIMIT).reverse();
  for (const item of earlier) {
    // Use the same local calendar as the current turn. A date-only value
    // already represents a calendar day and must not be shifted again.
    const stamp = item.createdAt;
    const instant = stamp instanceof Date || (typeof stamp === "string" && /^\d{4}-\d{2}-\d{2}T/.test(stamp)) ? new Date(stamp) : null;
    const day = instant && Number.isFinite(instant.getTime()) ? calendar(instant, zone).day : dayOf(stamp) ?? today;
    const base = windowIn(item.content, day);
    if (base) return finish(base, [...stepsIn(item.content, base.at), ...steps]);
    const more = stepsIn(item.content);
    // A question that neither names a period nor steps back from one changes the subject: nothing to step back from.
    if (!more.length || !isStepOnly(item.content)) return null;
    steps = [...more, ...steps];
  }
  return null;
}

function finish(window, steps) {
  let current = { from: window.from, to: window.to };
  for (const unit of steps.slice(0, 12)) current = stepBack(current, unit);
  return { from: current.from, to: current.to };
}

/** Removes the words that name a period from search terms: the dates are sent as a filter instead, so a page about "the week before"
 * something else is not matched on those words. */
export function withoutPeriodWords(text) {
  return String(text ?? "")
    .replace(new RegExp(ROLLING.source, "gi"), " ")
    .replace(/\b(?:yesterday|this\s+(?:week|month))\b(?:['’]s\b)?/gi, " ")
    .replace(STEP_BACK, " ")
    .replace(/\b(?:what|how)\s+about\b|\b(?:in|over|during|for|from)\s+(?:the\s+)?(?=[?.!,]|\s*$)/gi, " ")
    .replace(/\s+([?.!,])/g, "$1").replace(/([?.!,])\1+/g, "$1").replace(/\s{2,}/g, " ").trim();
}

/** True when a page's date falls inside the period (a day of slack either side for time zones). Undated pages are not inside. */
export function datedWithin(published, window) {
  const day = dayOf(published) ?? (typeof published === "string" && Number.isFinite(Date.parse(published)) ? iso(Date.parse(published)) : null);
  if (!day || !window) return false;
  const at = dayMs(day);
  return at >= dayMs(window.from) - DAY_MS && at <= dayMs(window.to) + DAY_MS;
}

// A listing of many articles (a newsroom index, a "news releases" page) is not evidence for any one announcement or its date.
const DIRECTORY_PATH = /^\/(?:[\w-]+\/){0,2}(?:news|newsroom|news-releases|press|press-releases|releases|media|blog|blogs|updates|stories|articles|news-and-events|latest|recently-published|all-news|archive|archives)\/?$/i;
const DIRECTORY_TITLE = /^(?:(?:latest|recent|all|top|breaking)\s+)?(?:recently\s+published|news(?:\s+(?:releases|and\s+features|&\s+features|and\s+events|archive|center))?|press\s+releases|newsroom|releases|blog|stories|updates)\b(?:\s*[|\-–—:]|$)/i;
export function isDirectoryPage({ url, title } = {}) {
  try {
    const parsed = new URL(url);
    if (parsed.pathname === "/" || DIRECTORY_PATH.test(parsed.pathname) || /(?:^|[?&])(?:page|p)=\d+/i.test(parsed.search)) return true;
  } catch { return true; }
  return DIRECTORY_TITLE.test(String(title ?? "").trim());
}

/** What the model is told about the period, with the dates spelled out. */
export function windowRule(window, today) {
  if (!window) return "";
  const span = window.from === window.to ? window.from : `${window.from} to ${window.to}`;
  return `This question asks about ${span} (inclusive; today is ${today}). Report only announcements, discoveries or events that a numbered source itself dates within that period, and give each one's date. A page dated outside that period, or with no date, is not evidence for it, and an older discovery must not be described as recent. Cite each item only to the source that reports that item. If no source reports something within the period, say you could not confirm any for those dates instead of filling the gap from memory.`;
}
