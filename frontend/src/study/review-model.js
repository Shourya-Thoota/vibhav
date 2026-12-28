// How the Study library asks, marks and sums up (roadmap 28 and 29). Pure: no DOM, network or clock, and any shuffle takes its randomness
// from outside, so every rule here can be tested.
import { gradeTyped, normalizeAnswer, typeable } from "./grade.js";

/* -- From a reply's widget to saved entries -------------------------------- */

const extras = (item) => ({
  ...(item.hint ? { hint: item.hint } : {}), ...(item.steps?.length ? { steps: item.steps } : {}), ...(item.level ? { level: item.level } : {}),
  ...(item.source?.quote ? { source: { name: item.source.name, quote: item.source.quote, ...(item.source.found === undefined ? {} : { found: item.source.found }) } } : {}),
});

/** The cards or questions of a parsed ```flashcards or ```quiz block (study-widgets.js), in the shape the library saves. */
export function widgetEntries(widget) {
  if (widget.kind === "flashcards") return widget.cards.map((card) => ({ kind: "card", prompt: card.front, answer: card.back, ...extras(card) }));
  return widget.questions.map((item) => ({
    ...(item.written ? { kind: "written", prompt: item.question, answer: item.answer, ...(item.accept.length ? { accept: item.accept } : {}) } : { kind: "choice", prompt: item.question, options: item.options, answer: item.answer }),
    ...(item.explanation ? { explanation: item.explanation } : {}), ...extras(item),
  }));
}
export const widgetTitle = (widget) => (widget.title || (widget.kind === "flashcards" ? "Flashcards" : widget.exam ? "Practice exam" : "Quiz")).slice(0, 120);

/** An entry's right answer in words. */
export const answerText = (entry) => (entry.kind === "choice" ? entry.options[entry.answer] : entry.answer);

/* -- How a card is asked ---------------------------------------------------- */

export const CHOICES = 4;
const MAX_CHOICE_LENGTH = 160;

const shuffled = (items, random) => {
  const list = [...items];
  for (let index = list.length - 1; index > 0; index -= 1) { const swap = Math.floor(random() * (index + 1)); [list[index], list[swap]] = [list[swap], list[index]]; }
  return list;
};

/**
 * What the learner does for this entry now. A card is asked in a harder way as it is remembered for longer:
 *   - new, or missed last time: recognise it among answers from the same set ("choose"), when the set has enough others to choose from;
 *   - right once or twice: say it, look, and mark it ("recall");
 *   - right three times or more: type it ("type"), when it is short enough to be marked by its words.
 * A question with its own choices always shows them, since its wording may depend on them ("Which of these..."). A written question is
 * typed, or recalled when its answer is too long to be marked by its words.
 */
export function exerciseFor(entry, siblings = [], random = Math.random) {
  if (entry.kind === "choice") return { mode: "choose", options: entry.options, answer: entry.answer };
  const written = typeable(entry.answer);
  if (entry.kind === "written") return { mode: written ? "type" : "recall" };
  const step = entry.progress && entry.progress.lastCorrect ? entry.progress.step : 0;
  if (step >= 3) return { mode: written ? "type" : "recall" };
  if (step >= 1 || entry.answer.length > MAX_CHOICE_LENGTH) return { mode: "recall" };
  const seen = new Set([normalizeAnswer(entry.answer)]);
  const others = [];
  for (const other of siblings) {
    if (other.kind !== "card" || other.id === entry.id || other.setId !== entry.setId || other.answer.length > MAX_CHOICE_LENGTH) continue;
    const words = normalizeAnswer(other.answer);
    if (!seen.has(words)) { seen.add(words); others.push(other.answer); }
  }
  if (others.length < CHOICES - 1) return { mode: "recall" };
  const options = shuffled([entry.answer, ...shuffled(others, random).slice(0, CHOICES - 1)], random);
  return { mode: "choose", options, answer: options.indexOf(entry.answer) };
}

const LEVEL_ORDER = { recognition: 0, recall: 1, application: 2 };

/** Due entries first, as the server ordered them, then new ones; within a set, new questions go recognition, recall, application. */
export function reviewOrder({ due, fresh }) {
  const sets = [...new Set(fresh.map((entry) => entry.setId))];
  const byLevel = [...fresh].sort((a, b) => sets.indexOf(a.setId) - sets.indexOf(b.setId) || (LEVEL_ORDER[a.level] ?? 0) - (LEVEL_ORDER[b.level] ?? 0));
  return [...due, ...byLevel];
}

/* -- A review session ------------------------------------------------------- */

export function startReview(entries, siblings = entries, random = Math.random) {
  return { turns: entries.map((entry) => ({ entry, exercise: exerciseFor(entry, siblings, random), again: false })), position: 0, phase: "ask", hinted: false, given: null, correct: null, selfMarked: false, results: [], finished: entries.length === 0 };
}

const cleared = { phase: "ask", hinted: false, given: null, correct: null, selfMarked: false };

export function reviewReducer(state, action) {
  const turn = state.turns[state.position];
  if (state.finished && action.type !== "more") return state;
  switch (action.type) {
    case "hint": return state.phase === "ask" ? { ...state, hinted: true } : state;
    case "choose": return state.phase === "ask" ? { ...state, phase: "answered", given: action.option, correct: action.option === turn.exercise.answer } : state;
    case "type": {
      if (state.phase !== "ask") return state;
      const grade = gradeTyped(action.text, turn.entry.answer, turn.entry.accept);
      return { ...state, phase: "answered", given: { text: action.text, grade }, correct: grade === "exact" };
    }
    // Look at the answer before marking it. A typed question can be given up on the same way, which counts as missed.
    case "reveal": return state.phase !== "ask" ? state : turn.exercise.mode === "recall" ? { ...state, phase: "reveal" } : { ...state, phase: "answered", given: null, correct: false };
    case "mark": return state.phase === "reveal" || (state.phase === "answered" && turn.exercise.mode === "type") ? { ...state, phase: "answered", correct: action.correct, selfMarked: true } : state;
    // Moves on. A miss is asked once more at the end, for practice: that second go is not kept (`again`).
    case "next": {
      if (state.phase !== "answered") return state;
      const result = { entry: turn.entry, mode: turn.exercise.mode, correct: state.correct, hinted: state.hinted, selfMarked: state.selfMarked, again: turn.again };
      const turns = !state.correct && !turn.again ? [...state.turns, { ...turn, again: true }] : state.turns;
      const position = state.position + 1;
      return { ...state, ...cleared, turns, position, results: [...state.results, result], finished: position >= turns.length };
    }
    default: return state;
  }
}

/** The end of a session in numbers, from first goes only. */
export function reviewSummary(results) {
  const first = results.filter((result) => !result.again);
  return {
    answered: first.length, unaided: first.filter((result) => result.correct && !result.hinted).length, hinted: first.filter((result) => result.correct && result.hinted).length,
    missed: first.filter((result) => !result.correct).map((result) => result.entry),
  };
}

/* -- A practice exam -------------------------------------------------------- */

export const MAX_EXAM = 40;

export function examRanges(count) {
  return Array.from({ length: Math.ceil(count / MAX_EXAM) }, (_, index) => {
    const start = index * MAX_EXAM;
    const end = Math.min(count, start + MAX_EXAM);
    const label = end === start + 1 ? `Question ${end}` : `Questions ${start + 1}–${end}`;
    return { start, end, label };
  });
}
/** How each entry is asked in an exam: its own choices, a short typed answer, or a longer one the learner marks against the answer. */
export const examMode = (entry) => (entry.kind === "choice" ? "choose" : typeable(entry.answer) ? "type" : "write");

/** One answer marked: { state: "right" | "wrong" | "blank" | "yours" }. "yours" is a longer answer nothing here can mark honestly. */
export function markExam(entry, given) {
  const mode = examMode(entry);
  if (mode === "choose") return { state: given === undefined || given === null ? "blank" : given === entry.answer ? "right" : "wrong" };
  if (!String(given ?? "").trim()) return { state: "blank" };
  if (mode === "write") return { state: "yours" };
  const grade = gradeTyped(given, entry.answer, entry.accept);
  return { state: grade === "exact" ? "right" : "wrong", grade };
}

/** The score: how many are right, wrong, blank, and still waiting for the learner's own mark. `marks` holds those marks by position. */
export function examScore(entries, answers, marks = {}) {
  const score = { total: entries.length, right: 0, wrong: 0, blank: 0, waiting: 0 };
  entries.forEach((entry, index) => {
    const { state } = markExam(entry, answers[index]);
    if (state === "blank") score.blank += 1;
    else if (marks[index] !== undefined) score[marks[index] ? "right" : "wrong"] += 1;
    else if (state === "yours") score.waiting += 1;
    else score[state] += 1;
  });
  return score;
}

export const clock = (seconds) => { const whole = Math.max(0, Math.floor(seconds)); return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`; };

/* -- What the answers show -------------------------------------------------- */

export const EVIDENCE_NEEDED = 8;
export const STRONG_FROM = 0.85;
export const WEAK_BELOW = 0.6;
export const EVIDENCE_RULE = `Counted from your first answer to each card each day, over the last 30 days. “Going well” means at least 85% right without a hint, “Needs work” means under 60%, and there have to be at least ${EVIDENCE_NEEDED} answers before either is said. Only answers given in this library count.`;

/** What can honestly be said about a set of answers: { state, label, detail }. */
export function evidence({ answers = 0, unaided = 0 } = {}) {
  if (!answers) return { state: "none", label: "No answers yet", detail: "" };
  const detail = `${unaided} of ${answers} right without a hint`;
  if (answers < EVIDENCE_NEEDED) return { state: "early", label: "Not enough answers yet", detail };
  const share = unaided / answers;
  return share >= STRONG_FROM ? { state: "strong", label: "Going well", detail } : share < WEAK_BELOW ? { state: "weak", label: "Needs work", detail } : { state: "mixed", label: "Mixed", detail };
}

export const sumRecent = (sets) => sets.reduce((total, set) => ({ answers: total.answers + set.recent.answers, unaided: total.unaided + set.recent.unaided }), { answers: 0, unaided: 0 });

const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
export const plural = (count, one, many = `${one}s`) => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

/**
 * What to do next, each with the reason it is suggested, and only from what is in the library: a subject whose date is near with cards
 * never opened, a set the answers show needs work, then a file nothing has been made from. Due cards are shown separately, first.
 */
export function suggestions(library, limit = 3) {
  const found = [];
  const cards = library.sets.filter((set) => set.kind !== "note");
  for (const subject of library.subjects) {
    if (!subject.targetDate || subject.targetDate < library.today) continue;
    const days = daysBetween(library.today, subject.targetDate);
    const fresh = cards.filter((set) => set.subjectId === subject.id).reduce((total, set) => total + set.fresh, 0);
    if (days <= 14 && fresh) found.push({ id: `subject:${subject.id}`, kind: "review", subjectId: subject.id, title: `Start the new cards in ${subject.name}`, reason: `${plural(fresh, "card")} not opened yet, and your date is ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}.`, weight: 100 - days });
  }
  for (const set of cards) {
    const shown = evidence(set.recent);
    if (shown.state === "weak") found.push({ id: `set:${set.id}`, kind: "set", setId: set.id, title: `Go over ${set.title}`, reason: `${shown.detail} in the last 30 days.`, weight: 60 - (set.recent.unaided / set.recent.answers) * 50 });
  }
  const from = new Set(library.sets.map((set) => set.conversationId).filter(Boolean));
  for (const file of library.materials.files) {
    if (!from.has(file.conversation.id)) found.push({ id: `file:${file.id}`, kind: "file", file, title: `Make cards from ${file.name}`, reason: "Nothing in your library comes from its session yet.", weight: 1 });
  }
  return found.sort((a, b) => b.weight - a.weight).slice(0, limit);
}

/* -- Dates ------------------------------------------------------------------ */

export const localTimeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };
/** "YYYY-MM-DD" in words, without ever passing through the browser's own time zone. */
export const dayText = (date, options = { month: "short", day: "numeric" }, locale) => new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
export function whenText(date, today, locale) {
  const days = daysBetween(today, date);
  return days < 0 ? "now" : days === 0 ? "today" : days === 1 ? "tomorrow" : days < 7 ? `on ${dayText(date, { weekday: "long" }, locale)}` : `on ${dayText(date, undefined, locale)}`;
}
