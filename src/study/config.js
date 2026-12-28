// What one account's Study library can hold. The app shows the same numbers; the server decides, and refuses with words rather than
// quietly keeping part of what was sent.
export const LIMITS = Object.freeze({
  subjects: 100,
  sets: 500,
  entriesPerSet: 200,
  nameLength: 80,
  titleLength: 120,
  goalLength: 300,
  noteLength: 20_000,
  promptLength: 600,
  answerLength: 2000,
  optionsPerQuestion: 8,
  stepsPerExample: 10,
  // A subject's target date (a test, a deadline) can be today up to this many days ahead.
  targetDaysAhead: 730,
  // The library lists the newest files; the response says how many there are in all.
  materialsListed: 200,
  sourcesPerCheck: 60,
});

export const SET_KINDS = Object.freeze(["flashcards", "test", "note"]);
export const ANSWER_MODES = Object.freeze(["choose", "recall", "type"]);
export const LEVELS = Object.freeze(["recognition", "recall", "application"]);
