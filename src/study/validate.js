import { ANSWER_MODES, LEVELS, LIMITS, SET_KINDS } from "./config.js";
import { addDays, isDate, isTimeZone } from "./schedule.js";

// A problem the person can be told about. `message` is shown as it is, so it never contains what they wrote.
export class StudyError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    Object.assign(this, { name: "StudyError", status, code, extra });
  }
}
export const notFound = (what = "set") => new StudyError(404, "not_found", `That ${what} isn't in your library any more.`);
const bad = (code, message, extra) => new StudyError(400, code, message, extra);
export const tooMany = (what, max) => new StudyError(409, "limit_reached", `You can keep up to ${number.format(max)} ${what}. Delete some to make room.`, { limit: max });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid = (value) => typeof value === "string" && UUID.test(value);
export function uuid(value, field) {
  if (!isUuid(value)) throw bad("bad_request", `${field} must be a UUID.`);
  return value.toLowerCase();
}
export const optionalUuid = (value, field) => (value === undefined || value === null ? null : uuid(value, field));

export function body(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw bad("bad_request", "Send a JSON object.");
  return value;
}

// Tidies text without changing what it says: one kind of line break, no control characters (the database cannot store a NUL), no broken
// half-characters, no space at the ends.
const tidy = (value) => value.toWellFormed().replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
const number = new Intl.NumberFormat("en-US");

function text(value, { what, max, optional = false }) {
  if (value !== undefined && value !== null && typeof value !== "string") throw bad("bad_request", `${what} must be text.`);
  const tidied = tidy(value ?? "");
  if (!tidied) {
    if (optional) return null;
    throw bad("empty", `${what} can't be empty.`);
  }
  if ([...tidied].length > max) throw bad("too_long", `${what} can be up to ${number.format(max)} characters.`);
  return tidied;
}

export const subjectName = (value) => text(value, { what: "The subject's name", max: LIMITS.nameLength }).replace(/\s+/g, " ");
export const subjectGoal = (value) => text(value, { what: "The goal", max: LIMITS.goalLength, optional: true });
export const setTitle = (value) => text(value, { what: "The title", max: LIMITS.titleLength }).replace(/\s+/g, " ");
export const noteBody = (value) => text(value, { what: "A note", max: LIMITS.noteLength });

export function targetDate(value, today) {
  if (value === undefined || value === null || value === "") return null;
  if (!isDate(value)) throw bad("bad_date", "Choose a real date.");
  if (value < today) throw bad("bad_date", "Choose today or a later date.");
  if (value > addDays(today, LIMITS.targetDaysAhead)) throw bad("bad_date", "Choose a date in the next two years.");
  return value;
}

export function timeZone(value) {
  if (!isTimeZone(value)) throw bad("bad_time_zone", "timeZone must be a time zone name, like America/New_York.");
  return value;
}

export function setKind(value) {
  if (!SET_KINDS.includes(value)) throw bad("bad_request", "kind must be flashcards, test or note.");
  return value;
}

const list = (value, max, what) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw bad("bad_request", `${what} must be a list.`);
  if (value.length > max) throw bad("too_many", `${what} can have up to ${max} items.`);
  return value;
};

// One card or question, in the one shape that is stored. The learner's own words and the model's are treated the same: text, never markup.
export function entry(value) {
  const item = body(value);
  const kind = item.kind;
  if (!["card", "choice", "written"].includes(kind)) throw bad("bad_request", "Each entry is a card, a choice or a written question.");
  const content = { prompt: text(item.prompt, { what: "A question", max: LIMITS.promptLength }) };
  if (kind === "choice") {
    const options = list(item.options, LIMITS.optionsPerQuestion, "The options").map((option) => text(option, { what: "An option", max: LIMITS.promptLength }));
    if (options.length < 2 || !Number.isInteger(item.answer) || item.answer < 0 || item.answer >= options.length) throw bad("bad_request", "A choice question needs options and the right one's number.");
    Object.assign(content, { options, answer: item.answer });
  } else {
    content.answer = text(item.answer, { what: "An answer", max: LIMITS.answerLength });
    const accept = list(item.accept, 10, "Accepted answers").map((option) => text(option, { what: "An accepted answer", max: LIMITS.promptLength }));
    if (kind === "written" && accept.length) content.accept = accept;
  }
  const explanation = text(item.explanation, { what: "An explanation", max: LIMITS.answerLength, optional: true });
  const hint = text(item.hint, { what: "A hint", max: LIMITS.promptLength, optional: true });
  const steps = list(item.steps, LIMITS.stepsPerExample, "A worked example").map((step) => text(step, { what: "A step", max: LIMITS.promptLength }));
  if (explanation) content.explanation = explanation;
  if (hint) content.hint = hint;
  if (steps.length) content.steps = steps;
  if (item.level !== undefined && item.level !== null) {
    if (!LEVELS.includes(item.level)) throw bad("bad_request", "level must be recognition, recall or application.");
    content.level = item.level;
  }
  if (item.source) {
    const source = body(item.source);
    const quote = text(source.quote, { what: "A quotation", max: LIMITS.promptLength, optional: true });
    if (quote) content.source = { name: text(source.name, { what: "A source's name", max: 200, optional: true }), quote };
  }
  return { kind, content };
}

export function entries(value, kind) {
  if (kind === "note") return [];
  if (!Array.isArray(value) || !value.length) throw bad("empty", "There is nothing to save yet.");
  if (value.length > LIMITS.entriesPerSet) throw bad("too_many", `A set can have up to ${LIMITS.entriesPerSet} cards or questions. This one has ${number.format(value.length)}.`, { limit: LIMITS.entriesPerSet });
  return value.map(entry);
}

export function answerEvent(value) {
  const event = body(value);
  if (!ANSWER_MODES.includes(event.mode)) throw bad("bad_request", "mode must be choose, recall or type.");
  if (typeof event.correct !== "boolean") throw bad("bad_request", "correct must be true or false.");
  return {
    clientEventId: uuid(event.clientEventId, "clientEventId"), entryId: uuid(event.entryId, "entryId"), mode: event.mode, correct: event.correct,
    hinted: event.hinted === true, selfMarked: event.selfMarked === true,
  };
}

export function sources(value) {
  const items = list(value, LIMITS.sourcesPerCheck, "Sources");
  return items.map((item) => ({ quote: typeof item?.quote === "string" ? tidy(item.quote).slice(0, LIMITS.promptLength) : "" }));
}
