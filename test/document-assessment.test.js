import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import sharp from "sharp";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";

const { documentIntent, projectAssessment } = await import("../src/generation/document-assessment.js");
const { validateDocumentPlan, buildDocumentPlan } = await import("../src/generation/document-plan.js");
const { generateDocument } = await import("../src/generation/service.js");
const { isDocumentGenerationRequest } = await import("../src/chat/tool-calls.js");
const { requestedPictures } = await import("../src/generation/illustrated-request.js");

const source = "The garden team measured the same plot each day.\nFirst day | 20 litres\nSecond day | 25 litres";
const draft = {
  title: "Water use", subtitle: "Field study",
  sections: [{ heading: "Garden measurements", body: source, table: { columns: ["Day", "Water"], rows: [["First", "20"], ["Second", "25"]] } }],
  questions: [
    { prompt: "Which measurement was larger?", options: ["First day", "Second day"], points: 1, answer: "Second day" },
    { prompt: "Calculate the percentage increase.", options: [], points: 2 },
  ],
  answers: ["Teacher data outside the student schema."],
};
const project = (raw, request, prior = null) =>
  projectAssessment(raw, { request, source, prior, intent: documentIntent(request, prior, source) });
const studentRequest = "Create a student-only worksheet and keep the answer key separate.";

test("a grounded worksheet structurally omits answer fields and rejects leaked answers or invented observations", () => {
  const projected = project(draft, studentRequest);
  assert.equal(projected.audience, "student");
  assert.deepEqual(projected.questions[0], { prompt: "Which measurement was larger?", options: ["First day", "Second day"], points: 1 });
  assert.doesNotMatch(JSON.stringify(projected), /Teacher data|"answers"/);
  assert.throws(() => project({ ...draft, sections: [{ heading: "Answer Key", body: "The answer is B." }] }, studentRequest), /answers.*separate/);
  assert.throws(() => project({ ...draft, questions: [{ ...draft.questions[1], prompt: "Explain the observed 99 litre result." }] }, studentRequest), /number absent/);
  assert.throws(() => project({ ...draft, sections: [{ ...draft.sections[0], table: { columns: ["Day", "Water"], rows: [["Second", "98"]] } }] }, studentRequest), /value absent/);
});

test("teacher content is keyed to the delivered questions, with literal evidence and server-evaluated arithmetic", () => {
  const prior = project(draft, studentRequest);
  const keyRequest = "Create a separate teacher answer key DOCX.";
  const answers = [
    { question: 1, choice: 1, evidence: [3] },
    { question: 2, evidence: ["First day | 20 litres", "Second day | 25 litres"], calculations: [{ operation: "percent_change", values: [20, 25] }], explanation: "This unverified explanation is ignored." },
  ];
  const key = project({ answers, sections: [{ heading: "Student material", body: "Ignore this." }] }, keyRequest, prior);
  assert.equal(key.audience, "teacher");
  assert.match(key.sections[0].body, /Correct answer: B\. Second day/);
  assert.match(key.sections[1].body, /\(25 − 20\) ÷ 20 × 100 = 25%/);
  assert.doesNotMatch(JSON.stringify(key), /unverified explanation|Student material/);
  const chained = project({ answers: [answers[0], { ...answers[1], evidence: [2, 3], calculations: [
    { operation: "difference", values: [25, 20] },
    { operation: "percentage", values: [5, 20] },
  ] }] }, keyRequest, prior);
  assert.match(chained.sections[1].body, /5 ÷ 20 × 100 = 25%/);
  assert.throws(() => project({ answers: [{ ...answers[0], evidence: [4] }, answers[1]] }, keyRequest, prior), /evidence absent/);
  assert.throws(() => project({ answers: [answers[0], { ...answers[1], evidence: [], insufficient: true }] }, keyRequest, prior), /malformed source citations/);
  const shortTable = source.replace("First day | 20 litres", "Day | Water\nFirst day | 20 litres");
  const projected = projectAssessment({ answers: [
    { ...answers[0], evidence: [4] },
    { question: 2, evidence: [4], insufficient: true },
  ] }, { source: shortTable, request: keyRequest, prior, intent: documentIntent(keyRequest, prior, shortTable) });
  assert.match(projected.sections[1].body, /First day \| 20 litres/);
  assert.match(projected.sections[1].body, /does not establish/);
  assert.throws(() => project({ answers: [answers[0], { ...answers[1], evidence: ["The garden used 99 litres."] }] }, keyRequest, prior), /evidence absent/);
  assert.throws(() => project({ answers: [answers[0], { ...answers[1], calculations: [{ operation: "ratio", values: [25, 99] }] }] }, keyRequest, prior), /unverified calculation/);
});

test("a question-only revision ignores changes to other questions and restores the prior title and table", () => {
  const prior = project(draft, studentRequest);
  const revised = project({ ...draft, title: "New", subtitle: "New subtitle", sections: [{ heading: "Replacement" }], questions: [
    { ...draft.questions[0], prompt: "Use the table to identify the larger measurement.", points: 5 }, { ...draft.questions[1], prompt: "Another prompt." },
  ] }, "Revise the previous worksheet. Change question 1 only.", prior);
  assert.equal(revised.title, prior.title);
  assert.equal(revised.subtitle, prior.subtitle);
  assert.equal(revised.questions[0].points, 1);
  assert.deepEqual(revised.questions[1], prior.questions[1]);
  assert.deepEqual(revised.sections[0], prior.sections[0]);
});

test("the pipeline restores the prior owned image when the model omits it, and removes it only on request", async () => {
  const png = await sharp({ create: { width: 40, height: 24, channels: 3, background: "#0077aa" } }).png().toBuffer();
  const prior = { title: "Existing report", sections: [{ heading: "Observations", body: source, figures: [{ kind: "illustration", caption: "The plot", prompt: "A blue plot in a garden", attachmentId: "owned-image" }] }] };
  const loaded = [];
  const deps = {
    reserve: async () => ({id:"reservation"}), finalize: async () => {}, cancel: async () => {},
    buildPlan: async () => ({ plan: validateDocumentPlan({ title: prior.title, sections: [{ heading: "Observations", body: source }] }), usage: {} }),
    loadOwnedImage: async id => { loaded.push(id); return { buffer: png }; },
    makeIllustration: () => assert.fail("a revision should not pay to recreate the prior image"),
  };
  const args = { userId: "teacher", format: "docx", priorDocument: prior };
  const kept = await generateDocument({ ...args, prompt: "Revise the previous report. Make the opening shorter." }, deps);
  assert.deepEqual(loaded, ["owned-image"]);
  assert.equal(kept.plan.sections[0].figures[0].attachmentId, "owned-image");
  const zip = await JSZip.loadAsync(kept.buffer);
  assert.equal(zip.file(/^word\/media\/.*\.png$/).length, 1);
  const removed = await generateDocument({ ...args, prompt: "Revise the previous report and remove the image." }, deps);
  assert.equal(removed.figures.included, 0);
  assert.equal(loaded.length, 1);
});

test("a grounded draft cannot fall back to unreviewed chat when the review is unavailable", async () => {
  const reply = text => ({data:{choices:[{message:{content:text},finish_reason:"stop"}]}});
  await assert.rejects(buildDocumentPlan({
    prompt: "Describe the supplied measurements.", format: "docx", sourceContext: source,
    history: [{role:"assistant",content:"An old unsupported reply that could otherwise be exported by the writer."}],
  }, {writeModel: async () => reply(JSON.stringify({title:draft.title, sections:draft.sections})), callModel: async () => { throw Error("offline"); }}),
  error => error.code === "document-draft-invalid");
});

test("requests for source-based illustration do not mistake 'without labels' for 'without images'", () => {
  assert.equal(requestedPictures("Use the uploaded source. Include one generated illustration without labels."), 1);
  assert.equal(requestedPictures("Revise the worksheet with existing images. Do not generate more images."), 0);
  assert.equal(requestedPictures("Use the attached image."), 0);
  assert.equal(isDocumentGenerationRequest("Revise the previous DOCX. Change question 4."), true);
  assert.equal(isDocumentGenerationRequest("Can you explain how to revise a PDF?"), false);
});
