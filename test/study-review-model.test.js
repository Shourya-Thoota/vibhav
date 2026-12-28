import test from "node:test";
import assert from "node:assert/strict";
import { gradeTyped, normalizeAnswer, typeable } from "../frontend/src/study/grade.js";
import {
  answerText, clock, dayText, evidence, examMode, examRanges, examScore, exerciseFor, markExam, reviewOrder, reviewReducer, reviewSummary, startReview, suggestions, whenText, widgetEntries, widgetTitle,
} from "../frontend/src/study/review-model.js";
import { leftOutNote, parseStudyBlock, quizReducer, initialQuiz, quizResult, quizScore } from "../frontend/src/study-widgets.js";
import { studyResultNote } from "../src/chat/study-results.js";
import { entries as checkEntries } from "../src/study/validate.js";

test("typed answers: only the same words are right by themselves; near misses are asked about, and a number is never nearly right", () => {
  const marks = [
    ["ATP", "atp", "exact"], [" The  Mitochondria. ", "mitochondria", "exact"], ["1,000", "1000", "exact"], ["0.50", ".5", "exact"], ["−4", "-4", "exact"], ["it’s", "it's", "exact"],
    ["café", "café", "exact"], ["cafe", "café", "different"], ["mitochondrai", "mitochondria", "close"], ["the mitochondria of a cell", "mitochondria", "close"], ["41", "42", "different"], ["42 cm", "42", "different"],
    ["4", "-4", "different"], ["cat", "car", "different"], ["", "ATP", "empty"], [" . ", "ATP", "empty"], ["increase", "decrease", "different"],
  ];
  for (const [typed, answer, expected] of marks) assert.equal(gradeTyped(typed, answer), expected, `${JSON.stringify(typed)} for ${JSON.stringify(answer)}`);
  assert.equal(gradeTyped("adenosine triphosphate", "ATP", ["Adenosine triphosphate"]), "exact");
  assert.equal(normalizeAnswer("50%"), "50%");
  assert.deepEqual([typeable("ATP"), typeable("It makes most of the energy a cell uses"), typeable("...")], [true, false, false]);
});

const card = (id, answer, extra = {}) => ({ id, setId: "s", kind: "card", prompt: `Q${id}`, answer, progress: null, ...extra });
const deck = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"].map((answer, index) => card(String(index), answer));
const known = (step, lastCorrect = true) => ({ step, lastCorrect, answeredOn: "2027-01-01", dueOn: "2027-01-02" });

test("a card is recognised first, then recalled, then typed; a miss goes back to recognising", () => {
  const first = exerciseFor(deck[0], deck, () => 0.4);
  assert.equal(first.mode, "choose");
  assert.equal(first.options.length, 4);
  assert.equal(new Set(first.options).size, 4);
  assert.equal(first.options[first.answer], "Alpha");
  const mode = (progress, answer = "Alpha") => exerciseFor(card("0", answer, { progress }), deck).mode;
  assert.deepEqual([mode(known(1)), mode(known(2)), mode(known(3)), mode(known(5)), mode(known(0, false))], ["recall", "recall", "type", "type", "choose"]);
  assert.equal(mode(known(4), "A long explanation of why the sky looks blue at noon"), "recall", "too long to mark by its words");
  assert.equal(exerciseFor(deck[0], deck.slice(0, 3)).mode, "recall", "too few others to choose from");
  assert.equal(exerciseFor(deck[0], deck.map((item) => ({ ...item, setId: item.id === "0" ? "s" : "other" }))).mode, "recall", "never mixed up with another set's answers");
  assert.equal(exerciseFor(deck[0], [deck[0], card("8", "alpha"), card("9", "ALPHA."), ...deck.slice(1, 3)]).mode, "recall", "the same answer twice is not a choice");
});

test("a question with its own choices always shows them, in their own order; a written one is typed or recalled", () => {
  const choice = { id: "c", setId: "s", kind: "choice", prompt: "Which of the following?", options: ["A", "B", "All of the above"], answer: 2, progress: known(5) };
  assert.deepEqual(exerciseFor(choice, []), { mode: "choose", options: choice.options, answer: 2 });
  assert.equal(exerciseFor({ kind: "written", answer: "ATP" }).mode, "type");
  assert.equal(exerciseFor({ kind: "written", answer: "Because the resonance keeps the orbit oval" }).mode, "recall");
  assert.equal(answerText(choice), "All of the above");
});

test("a review asks what is due first, then new questions from recognising to applying", () => {
  const fresh = [{ id: "1", setId: "a", level: "application" }, { id: "2", setId: "a", level: "recognition" }, { id: "3", setId: "b" }, { id: "4", setId: "a", level: "recall" }];
  assert.deepEqual(reviewOrder({ due: [{ id: "9" }], fresh }).map((entry) => entry.id), ["9", "2", "4", "1", "3"]);
});

test("a session: a hint is remembered, a miss is asked once more, and the second go does not change the result", () => {
  let state = startReview([deck[0], card("w", "ATP", { kind: "written" })], deck, () => 0.4);
  const go = (action) => { state = reviewReducer(state, action); };
  go({ type: "next" });
  assert.equal(state.position, 0, "nothing moves before an answer");
  go({ type: "hint" });
  go({ type: "choose", option: state.turns[0].exercise.answer });
  go({ type: "choose", option: 9 });
  assert.deepEqual([state.correct, state.hinted], [true, true], "the first choice is final");
  go({ type: "next" });
  go({ type: "type", text: "ADP" });
  assert.deepEqual([state.correct, state.given.grade, state.hinted], [false, "different", false]);
  go({ type: "next" });
  assert.deepEqual([state.finished, state.turns.length, state.turns[2].again], [false, 3, true]);
  go({ type: "type", text: "atp" }); go({ type: "next" });
  assert.equal(state.finished, true);
  assert.deepEqual(reviewSummary(state.results), { answered: 2, unaided: 0, hinted: 1, missed: [state.turns[1].entry] });
});

test("a recalled card shows its answer before it is marked; a typed one can be given up on or counted as right by the learner", () => {
  let state = startReview([card("r", "Alpha", { progress: known(1) }), card("t", "Mitochondria", { progress: known(4) })]);
  state = reviewReducer(state, { type: "mark", correct: true });
  assert.equal(state.phase, "ask", "not before looking");
  state = reviewReducer(reviewReducer(state, { type: "reveal" }), { type: "mark", correct: true });
  assert.deepEqual([state.phase, state.correct, state.selfMarked], ["answered", true, true]);
  state = reviewReducer(state, { type: "next" });
  const given = reviewReducer(state, { type: "type", text: "mitochondrion" });
  assert.deepEqual([given.correct, given.given.grade], [false, "close"]);
  assert.deepEqual([reviewReducer(given, { type: "mark", correct: true }).correct, reviewReducer(given, { type: "mark", correct: true }).selfMarked], [true, true]);
  assert.deepEqual([reviewReducer(state, { type: "reveal" }).phase, reviewReducer(state, { type: "reveal" }).correct], ["answered", false]);
});

test("a practice exam marks what it can, leaves longer answers to the learner, and keeps blanks apart from mistakes", () => {
  const long = { kind: "written", answer: "Because the resonance keeps the orbit oval, so tides heat it" };
  const paper = [{ kind: "choice", options: ["A", "B"], answer: 1 }, { kind: "card", answer: "ATP" }, long, { kind: "choice", options: ["A", "B"], answer: 0 }, { kind: "card", answer: "ATP" }];
  assert.deepEqual(paper.map(examMode), ["choose", "type", "write", "choose", "type"]);
  const answers = { 0: 1, 1: "adp", 2: "tides heat it", 4: "  " };
  assert.deepEqual(markExam(paper[1], "adp"), { state: "wrong", grade: "different" });
  assert.deepEqual(examScore(paper, answers), { total: 5, right: 1, wrong: 1, blank: 2, waiting: 1 });
  assert.deepEqual(examScore(paper, answers, { 1: true, 2: false }), { total: 5, right: 2, wrong: 1, blank: 2, waiting: 0 });
  assert.deepEqual([clock(0), clock(65.9), clock(3600), clock(-4)], ["0:00", "1:05", "60:00", "0:00"]);
});

test("strengths and weak spots are only said when there are enough answers to say them", () => {
  const state = (unaided, answers) => evidence({ unaided, answers }).state;
  assert.deepEqual([state(0, 0), state(7, 7), state(0, 7), state(8, 8), state(17, 20), state(16, 20), state(12, 20), state(11, 20)], ["none", "early", "early", "strong", "strong", "mixed", "mixed", "weak"]);
  assert.equal(evidence({ unaided: 3, answers: 7 }).detail, "3 of 7 right without a hint");
});

test("what is suggested next comes with its reason, and only from what is in the library", () => {
  const set = (id, extra) => ({ id, title: id, kind: "flashcards", subjectId: null, conversationId: null, fresh: 0, recent: { answers: 0, unaided: 0 }, ...extra });
  const library = {
    today: "2027-01-01", subjects: [{ id: "bio", name: "Biology", targetDate: "2027-01-04" }, { id: "old", name: "Old", targetDate: "2026-12-01" }, { id: "far", name: "Far", targetDate: "2027-04-01" }],
    sets: [set("Cells", { subjectId: "bio", fresh: 6 }), set("Tides", { recent: { answers: 10, unaided: 3 } }), set("Few", { recent: { answers: 3, unaided: 0 } }), set("Old set", { subjectId: "old", fresh: 9 }), set("Far set", { subjectId: "far", fresh: 9 }), set("From notes", { conversationId: "used" })],
    materials: { files: [{ id: "f1", name: "Unit 3.pdf", conversation: { id: "unused" } }, { id: "f2", name: "Unit 4.pdf", conversation: { id: "used" } }] },
  };
  assert.deepEqual(suggestions(library).map(({ title, reason }) => [title, reason]), [
    ["Start the new cards in Biology", "6 cards not opened yet, and your date is in 3 days."], ["Go over Tides", "3 of 10 right without a hint in the last 30 days."], ["Make cards from Unit 3.pdf", "Nothing in your library comes from its session yet."],
  ]);
  assert.deepEqual(suggestions({ today: "2027-01-01", subjects: [], sets: [], materials: { files: [] } }), []);
  assert.deepEqual([whenText("2027-01-01", "2027-01-01"), whenText("2027-01-02", "2027-01-01"), whenText("2027-01-04", "2027-01-01", "en-US"), whenText("2027-02-04", "2027-01-01", "en-US")], ["today", "tomorrow", "on Monday", "on Feb 4"]);
  assert.equal(dayText("2027-01-01", undefined, "en-US"), "Jan 1", "never a day off, whatever the browser's time zone");
});

const RICH = JSON.stringify({ title: "Cells", exam: true, minutes: 20, questions: [
  { question: "What makes ATP?", options: ["Nucleus", "Mitochondria"], answer: 1, explanation: "Respiration.", hint: "Energy", level: "Recognition", steps: ["Look for the folds."], source: { name: "Notes.pdf", quote: "the powerhouse of the cell" } },
  { question: "Name the energy molecule.", answer: "ATP", accept: ["adenosine triphosphate"], explanation: "It stores energy." },
  { question: "No answer here" },
] });

test("blocks can carry hints, worked steps, levels, quotations, typed answers and an exam; what cannot be shown is counted", () => {
  const quiz = parseStudyBlock("quiz", RICH);
  assert.deepEqual([quiz.exam, quiz.minutes, quiz.questions.length, quiz.leftOut], [true, 20, 2, 1]);
  assert.deepEqual(quiz.questions[0], { question: "What makes ATP?", options: ["Nucleus", "Mitochondria"], answer: 1, explanation: "Respiration.", hint: "Energy", steps: ["Look for the folds."], level: "recognition", source: { name: "Notes.pdf", quote: "the powerhouse of the cell" } });
  assert.deepEqual(quiz.questions[1], { question: "Name the energy molecule.", written: true, answer: "ATP", accept: ["adenosine triphosphate"], explanation: "It stores energy." });
  assert.equal(leftOutNote(1, "question"), "1 more question in this reply couldn't be shown here. Ask for the rest in a second set.");
  const many = parseStudyBlock("flashcards", JSON.stringify({ cards: Array.from({ length: 90 }, (_, index) => ({ front: `F${index}`, back: "B" })) }));
  assert.deepEqual([many.cards.length, many.leftOut], [60, 30]);
  assert.equal(parseStudyBlock("quiz", '{"minutes": 5, "questions": [{"question":"Q","answer":"A"}]}').minutes, undefined, "a time limit belongs to an exam");
  // What the widget shows is exactly what the library accepts, and an incomplete set of choices is never turned into a typed question.
  assert.equal(checkEntries(widgetEntries(quiz), "test").length, 2);
  assert.deepEqual(widgetEntries(many)[0], { kind: "card", prompt: "F0", answer: "B" });
  assert.equal(parseStudyBlock("quiz", '{"questions": [{"question":"Q","options":["A"],"answer":"A"}]}'), null);
  assert.deepEqual([widgetTitle(quiz), widgetTitle({ kind: "quiz", title: "" }), widgetTitle({ kind: "quiz", title: "", exam: true })], ["Cells", "Quiz", "Practice exam"]);
});

test("a quiz with typed answers scores them, lets the learner correct a mark, and tells the conversation what happened", () => {
  const quiz = parseStudyBlock("quiz", RICH);
  let state = initialQuiz();
  state = quizReducer(state, { type: "hint" });
  state = quizReducer(state, { type: "choose", option: 0 });
  assert.equal(quizReducer(state, { type: "accept", correct: true }), state, "a choice cannot be argued with");
  state = quizReducer(quizReducer(state, { type: "next", count: 2 }), { type: "choose", option: { typed: "adenosine 3-phosphate", correct: false } });
  assert.equal(quizScore(quiz.questions, state.answers), 0);
  const result = quizResult(quiz, state.answers, state.hints);
  assert.deepEqual(result.missed, [{ question: "What makes ATP?", chosen: "Nucleus", correct: "Mitochondria" }, { question: "Name the energy molecule.", chosen: "adenosine 3-phosphate", correct: "ATP" }]);
  assert.equal(studyResultNote(result), 'Practice exam "Cells": 0/2 correct, 1 with a hint. Missed: "What makes ATP?" (chose "Nucleus"; correct: "Mitochondria"); "Name the energy molecule." (chose "adenosine 3-phosphate"; correct: "ATP").');
  state = quizReducer(state, { type: "accept", correct: true });
  assert.equal(quizScore(quiz.questions, state.answers), 1);
});

test("typed quantities keep significant digits and mathematical punctuation", () => {
  for (const [given, expected] of [
    ["9007199254740992", "9007199254740993"], ["0.10000000000000001", "0.1"],
    ["1 mW", "1 MW"], ["1 5 m", "1.5 m"], ["2 5%", "2.5%"], ["1 2", "1:2"], ["1,23", "123"],
    ["(2 + 3) * 4", "2 + 3 * 4"], ["41 cm", "42 cm"], ["1" + "0".repeat(320), "2" + "0".repeat(320)],
  ]) assert.equal(gradeTyped(given, expected), "different", given);
  for (const [given, expected] of [
    ["− 000.50", "-.5"], ["+001,000.00 kg", "1000kg"], ["-0.00", "0"],
    ["0.0000000000000000010", ".000000000000000001"], ["50.0 %", "50%"],
  ]) assert.equal(gradeTyped(given, expected), "exact", given);
});

test("reviews and exams agree on large numbers and keep learner corrections", () => {
  const entry = { kind: "written", id: "n", answer: "9007199254740993", accept: ["9,007,199,254,740,993.0"] };
  const wrong = "9007199254740992";
  const result = reviewReducer(startReview([entry]), { type: "type", text: wrong });
  assert.equal(result.correct, false);
  assert.equal(reviewReducer(result, { type: "mark", correct: true }).selfMarked, true);
  assert.equal(markExam(entry, wrong).state, "wrong");
  assert.equal(markExam(entry, "9,007,199,254,740,993").state, "right");
  assert.equal(examScore([entry], [wrong]).wrong, 1);
  assert.equal(examScore([entry], [wrong], { 0: true }).right, 1);
});

test("practice exam ranges cover every saved question exactly once, including the last partial range", () => {
  for (const count of [0, 1, 39, 40, 41, 80, 81, 199, 200]) {
    const ids = Array.from({ length: count }, (_, i) => i);
    const ranges = examRanges(count);
    assert.deepEqual(ranges.flatMap(({ start, end }) => ids.slice(start, end)), ids);
    assert.ok(ranges.every(({ start, end }) => end > start && end - start <= 40));
  }
  assert.equal(examRanges(41)[1].label, "Question 41");
});

test("exam drafts follow the account and the exact questions, including edits and blocked storage", async (t) => {
  const { storeExamDraft, loadExamDraft, clearExamDrafts, claimExamDrafts } = await import("../frontend/src/study/exam-drafts.js");
  const old = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const items = new Map([["unrelated", "keep"]]);
  const storage = {
    get length() { return items.size; },
    key: i => [...items.keys()][i],
    getItem: k => items.get(k) ?? null,
    setItem: (k, v) => items.set(k, v),
    removeItem: k => items.delete(k),
  };
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: storage });
  t.after(() => {
    claimExamDrafts(null);
    if (old) Object.defineProperty(globalThis, "sessionStorage", old);
    else delete globalThis.sessionStorage;
  });
  const key = "vibhavgpt:study-exam:cells";
  const questions = [{ id: "a", kind: "choice", options: ["One", "Two"] }];
  const draft = { count: 1, entryIds: ["a"], answers: { 0: 0 }, position: 0, startedAt: Date.now(), limit: null };
  items.set(key, JSON.stringify(draft));
  claimExamDrafts("first");
  assert.deepEqual(loadExamDraft(key, questions), draft);
  assert.equal(loadExamDraft(key, [card("b", "other")]), null);
  for (const patch of [{ position: 2 }, { answers: { 0: 2 } }, { answers: { 1: 0 } }, { startedAt: 0 }, { limit: -1 }]) {
    storeExamDraft(key, { ...draft, ...patch });
    assert.equal(loadExamDraft(key, questions), null);
  }
  storeExamDraft(key, draft);
  storeExamDraft(key + ":2", { ...draft, entryIds: ["b"] });
  clearExamDrafts("cells", "b");
  assert.equal(items.has(key + ":2"), false);
  assert.equal(loadExamDraft(key, questions).owner, "first");
  const previous = items.get(key);
  claimExamDrafts("second");
  assert.equal(items.has(key), false);
  items.set(key, previous);
  assert.equal(loadExamDraft(key, questions), null);
  storage.setItem = () => { throw new Error("quota"); };
  assert.equal(storeExamDraft(key, draft), false);
  assert.equal(items.has(key), false);
  claimExamDrafts(null);
  assert.deepEqual([...items.keys()], ["unrelated"]);
});
