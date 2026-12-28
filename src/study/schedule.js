// When each saved card or question comes back. Pure: no database, no clock of its own, no randomness. Every date is a calendar day
// written "YYYY-MM-DD" in the person's own time zone, and day arithmetic is done on those strings, so a clock change can never move a
// review by a day.
//
//   * A miss goes back to step 0 and is due tomorrow.
//   * Right without a hint moves up one step. The steps wait 1, 3, 7, 14, then 30 days, and stay at 30.
//   * Right with a hint keeps the step: it is not yet remembered without help.
//   * Only the first answer of a day can move an entry up, so going over the same cards again and again today does not count as
//     remembering them for longer. A miss counts whenever it happens.
//   * With a target date, nothing waits past the day before it. An entry that would is brought forward to that day.

export const STEP_DAYS = Object.freeze([1, 3, 7, 14, 30]);
export const TOP_STEP = STEP_DAYS.length;

const DAY_MS = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ZONE = /^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/;

/** Whether `value` is a real calendar day written YYYY-MM-DD. */
export function isDate(value) {
  const match = typeof value === "string" ? DATE.exec(value) : null;
  if (!match) return false;
  return new Date(Date.UTC(+match[1], +match[2] - 1, +match[3])).toISOString().slice(0, 10) === value;
}

/** Whether `value` is an IANA time zone name this server knows ("Asia/Kolkata"). */
export function isTimeZone(value) {
  if (typeof value !== "string" || !ZONE.test(value)) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }); return true; } catch { return false; }
}

const toTime = (date) => Date.parse(`${date}T00:00:00Z`);
export const addDays = (date, days) => new Date(toTime(date) + days * DAY_MS).toISOString().slice(0, 10);

/** The calendar day it is in `timeZone` at the moment `instant`. */
export function dayIn(timeZone, instant = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, calendar: "gregory", numberingSystem: "latn", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(instant).map(({ type, value }) => [type, value]));
  return `${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}`;
}

/** Progress after an answer on `today`. `previous` is the entry's progress so far, or null for one never answered. */
export function afterAnswer(previous, { correct, hinted = false }, today) {
  if (!correct) return { step: 0, dueOn: addDays(today, 1), answeredOn: today, lastCorrect: false };
  // Already answered today: remembered for minutes, not days, so nothing moves.
  if (previous && previous.answeredOn >= today) return { ...previous, lastCorrect: true };
  const step = Math.min((previous?.step ?? 0) + (hinted ? 0 : 1), TOP_STEP);
  return { step, dueOn: addDays(today, step ? STEP_DAYS[step - 1] : 1), answeredOn: today, lastCorrect: true };
}

/**
 * The day an entry is due, with its subject's target date applied, or null when nothing more is due before the target. An entry never
 * answered has no due day: it is new, not due. A day that has passed is returned as it is.
 */
export function dueDay(progress, { targetDate = null, today }) {
  if (!progress) return null;
  if (!targetDate || targetDate < today) return progress.dueOn;
  const last = targetDate === today ? today : addDays(targetDate, -1);
  if (progress.dueOn <= last) return progress.dueOn;
  return progress.answeredOn >= last ? null : last;
}

export const isDue = (day, today) => day !== null && day <= today;
