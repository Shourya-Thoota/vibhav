// What a request asks to be made: its files (deliverables.js), how many new pictures (requestedPictures), and whether it asks at all
// (request-intent.js discussesSoftware). Wording decides only what was asked for; policies decide what is allowed.
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
const { planDeliverables, mayHaveMissedKey } = await import("../src/generation/deliverables.js");
const { requestedPictures } = await import("../src/generation/illustrated-request.js");
const { discussesSoftware } = await import("../src/chat/request-intent.js");
const { isDocumentGenerationRequest, isImageGenerationRequest } = await import("../src/chat/tool-calls.js");

const shape = (text, format = "docx") => planDeliverables(text, format).map((step) => [step.id, step.format, step.audience]);

test("a separate answer key is its own file, made after the packet; a key inside the document or no key is one file", () => {
  assert.deepEqual(shape("Create an illustrated biology review packet with two original generated images embedded in an editable DOCX, plus a separate teacher answer key."),
    [["main", "docx", "student"], ["key", "docx", "teacher"]]);
  assert.deepEqual(shape("Make a quiz as a DOCX and a separate PDF answer key"), [["main", "docx", "student"], ["key", "pdf", "teacher"]]);
  assert.deepEqual(shape("Write a chemistry test, along with the teacher copy", "pdf"), [["main", "pdf", "student"], ["key", "pdf", "teacher"]]);
  assert.deepEqual(shape("Make a worksheet with an answer key"), [["main", "docx", null]]);
  assert.deepEqual(shape("Make a worksheet without an answer key"), [["main", "docx", null]]);
  assert.deepEqual(shape("Make a student-only worksheet; keep the answer key separate"), [["main", "docx", null]]);
  assert.deepEqual(shape("Create the answer key"), [["main", "docx", null]], "a key for an earlier packet stays the existing follow-up");
  const [, key] = planDeliverables("Make a quiz plus a separate answer key", "docx");
  assert.equal(key.pictures, 0, "the key never makes pictures");
  assert.equal(key.from, "main");
});

test("new pictures are counted however they are worded; pictures that already exist never are", () => {
  const cases = [
    ["Create an illustrated biology review packet with two original generated images embedded in an editable DOCX, plus a separate teacher answer key.", 2],
    ["Make a biology review packet as an editable DOCX containing two original generated images", 2],
    ["Make a DOCX worksheet with 3 labelled illustrations of cells", 3],
    ["Write an illustrated guide to tides as a PDF", 1],
    ["Generate two images of a cell and embed them in a DOCX", 2],
    ["Make a PDF with an image of a volcano", 1],
    ["Use the uploaded source. Include one generated illustration without labels.", 1],
    ["Use the attached image.", 0],
    ["Revise the worksheet with existing images. Do not generate more images.", 0],
    ["Make a doc comparing the two images I uploaded", 0],
    ["Make a DOCX that explains two pictures I attached", 0],
    ["Create a slide deck with two images from my last upload", 0],
    ["Write a report about images in medieval art", 0],
    ["Make a PDF report on the history of photography", 0],
  ];
  for (const [text, count] of cases) assert.equal(requestedPictures(text), count, text);
});

test("a message about building software is not a request to make a file, a picture or a search", () => {
  for (const text of [
    "Implement document creation in our API so users can create a DOCX",
    "Review this PR: adds createDocx() to generate a DOCX for the user",
    "Fix the bug where users can generate an image of a fox twice",
    "P0: make web search native. Remove toggles from the composer and add regression tests for the router.",
  ]) {
    assert.equal(discussesSoftware(text), true, text);
    assert.equal(isDocumentGenerationRequest(text), false, text);
    assert.equal(isImageGenerationRequest(text), false, text);
  }
  for (const text of ["Please make me a PDF report on bees", "Make a PDF report on our API", "Create a DOCX summarizing this pull request",
    "Create an illustrated biology review packet with two original generated images embedded in an editable DOCX, plus a separate teacher answer key."]) {
    assert.equal(discussesSoftware(text), false, text);
    assert.equal(isDocumentGenerationRequest(text), true, text);
  }
  assert.equal(isImageGenerationRequest("Generate an image of a red fox"), true);
  assert.equal(discussesSoftware("What's the latest news on the Mars mission today?"), false);
});

test("a key asked for an existing document is one file; a key alongside a new document is two", () => {
  for (const text of ["Create a separate teacher answer key DOCX for the previous biology review packet with explanations and scoring.",
    "Make an answer key for my worksheet as a separate file.", "Create a separate answer key for the existing quiz."]) {
    assert.deepEqual(planDeliverables(text, "docx").map((step) => step.id), ["main"], text);
  }
  for (const text of ["Make a quiz on cells and a separate answer key for the quiz.", "Create a biology packet as a DOCX and a separate answer key."]) {
    assert.deepEqual(planDeliverables(text, "docx").map((step) => step.id), ["main", "key"], text);
  }
});

// Production, 2026-12-15: this sentence returned the worksheet alone, and the reply did not say the answers were missing.
test("answers or solutions sent to a separate file are an answer key, without the word key", () => {
  const worksheet = "Create an editable Word worksheet about the solar system for seventh graders. Include three original illustrations, eight multiple-choice questions and four short-answer questions.";
  const both = [["main", "docx", "student"], ["key", "docx", "teacher"]];
  for (const sentence of ["Put all answers in a separate editable Word document.", "Put all answers in a separate editable Word document",
    "Deliver the solutions in a separate Word document.", "Put the answers into their own separate file.", "Also make a separate document with all the answers.",
    "Give me a second Word file containing the solutions."]) {
    assert.deepEqual(shape(`${worksheet} ${sentence}`), both, sentence);
  }
  assert.deepEqual(shape("Make a fractions quiz as a Word document and put the answers in a separate PDF."), [["main", "docx", "student"], ["key", "pdf", "teacher"]]);
});

test("answers that stay put, answers to existing work, and solutions that are not to questions are one file", () => {
  for (const text of [
    "Make a worksheet as a Word document with the answers at the end.",
    "Make a worksheet as a Word document with the answers at the end, not in a separate document.",
    "Make a quiz as a Word document. Don't put the answers in a separate document.",
    "Put the answers to the previous worksheet in a separate Word document.",
    "Put the answers for my quiz in a separate Word document.",
    "Write a report on city traffic as a Word document. Put the proposed solutions in a separate Word document.",
    "Write up my interview as a Word document and put her answers in a separate document.",
    "Make a separate Word document for the worksheet.",
  ]) assert.deepEqual(shape(text), [["main", "docx", null]], text);
});

// Production, 2026-12-15, word for word: "Do not include answers in the worksheet." cancelled the key the next sentence asks for.
const EXACT_PROMPT = "Create an editable Word worksheet about the solar system. Include a short reading passage, exactly 3 illustrations, 8 multiple-choice questions, and 4 short-answer questions. Make every question answerable from the passage or illustrations. Do not include answers in the worksheet. Put all answers in a separate editable Word document.";
const BOTH = [["main", "docx", "student"], ["key", "docx", "teacher"]];

test("keeping answers out of the worksheet is not a refusal of a separate key", () => {
  assert.deepEqual(shape(EXACT_PROMPT), BOTH);
  const quiz = "Create a fractions quiz as an editable Word document.";
  for (const text of [
    "Do not include answers in the quiz, put the answers in a separate document.",
    "Do not include answers in the quiz and put all answers in a separate Word document.",
    "Don't put the answers in the quiz but in a separate Word document.",
    "Don’t show any answers on the quiz; provide the answers in a separate file.",
    "Put all answers in a separate Word document. Do not include the answers in the quiz.",
    "Put all answers in a separate Word document, not in the quiz.",
    "Do not include answers in the quiz. Put them in a separate Word document.",
    "Do not include an answer key in the quiz. Put it in a separate Word document.",
    "No answer key in the quiz. Put all answers in a separate Word document.",
    "Put all answers in a separate, editable Word document.",
    "Put all answers, with short explanations, in a separate, editable Word document.",
    "Return two editable Word documents: the quiz and an answer key.",
    "Return two Word files, one with the quiz and one with the answers.",
    "Do not include answers in the quiz. Return 2 separate Word files.",
  ]) {
    assert.deepEqual(shape(`${quiz} ${text}`), BOTH, text);
    assert.equal(mayHaveMissedKey(`${quiz} ${text}`), false, text);
  }
});

test("a refusal of the separate file is one file, with no warning about a missing key", () => {
  for (const text of [
    "Don't put the answers in a separate document.",
    "Do not put any of the answers in a separate Word document.",
    "Never put the solutions into another file.",
    "Put the answers at the end rather than in a separate document.",
    "Put the answers at the end instead of in a separate document.",
    "Do not create a separate answer key.",
    "No separate answer key, please.",
    "Answers in a separate document are not needed.",
    "Do not return two Word documents, put the answers at the end.",
    "Put the answers in a separate document. Actually, do not make a separate answer key.",
    "Do not put the answers in the quiz or in a separate document.",
  ]) {
    const request = `Create a fractions quiz as an editable Word document. ${text}`;
    assert.deepEqual(shape(request), [["main", "docx", null]], text);
    assert.equal(mayHaveMissedKey(request), false, text);
  }
});

test("two files that already exist, or answers that stay inside, are not a request for a key", () => {
  for (const text of ["Use my two Word documents to create a quiz with answers.", "Make a quiz from these two documents with the answers at the end.",
    "Create two Word documents, each a short quiz with the answers at the end."]) {
    assert.deepEqual(shape(text), [["main", "docx", null]], text);
    assert.equal(mayHaveMissedKey(text), false, text);
  }
});

test("a request for separate answers that the planner does not recognise is noticed; ordinary requests are not", () => {
  for (const text of ["Make a quiz as a Word document and supply the answers separately.", "Make a quiz in Word. The answers belong to a different printed file."]) {
    assert.deepEqual(shape(text), [["main", "docx", null]], text);
    assert.equal(mayHaveMissedKey(text), true, text);
  }
  for (const text of ["Make a worksheet with an answer key", "Make a worksheet as a Word document with the answers at the end.", "Put the answers for my quiz in a separate Word document.",
    "Create a separate answer key for the existing quiz.", "Make a quiz and leave separate lines for the answers.", "Write a report on city traffic. Put the proposed solutions in a separate Word document."]) {
    assert.equal(mayHaveMissedKey(text), false, text);
  }
});
