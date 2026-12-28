import test from "node:test";
import assert from "node:assert/strict";
import { buildDocumentPlan, validateDocumentPlan } from "../src/generation/document-plan.js";
import { documentFilename } from "../src/generation/document-filename.js";
import { readFile } from "node:fs/promises";

async function generationService() {
  process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
  const { config } = await import("../src/config.js");
  config.databaseUrl ||= process.env.DATABASE_URL;
  return import("../src/generation/service.js");
}

const plan = { title: "Earth and Space Sciences Study Guide", sections: [{ heading: "Contour intervals", body: "A contour interval is the change in elevation between adjacent contour lines. Closely spaced contour lines indicate a steep slope." }] };
const response = (value, finish_reason = "stop") => ({ data: { choices: [{ finish_reason, message: { content: JSON.stringify(value) } }], usage: { prompt_tokens: 10, completion_tokens: 20, cost: 0.001 } } });

test("document filenames use short filesystem-safe titles and topic fallbacks", () => {
  assert.equal(documentFilename(plan), "earth-and-space-sciences-study-guide.docx");
  assert.equal(documentFilename({ title: "../Résumé: Solar Energy / 2026?" }), "resume-solar-energy-2026.docx");
  assert.equal(documentFilename({ title: "CON" }), "document-con.docx");
  const longName = documentFilename({ title: "Long topic ".repeat(30) });
  assert.match(longName, /^[a-z0-9]+(?:-[a-z0-9]+)*\.docx$/);
  assert.ok(longName.length <= 85);
  assert.equal(documentFilename({ title: "Overview", sections: [{ heading: "Contour Maps" }] }), "contour-maps.docx");
  assert.equal(documentFilename({ title: "Document" }, "Create a Word document about photosynthesis"), "photosynthesis.docx");
  assert.equal(documentFilename({ title: "???" }, "save it as a word doc"), "vibhavgpt-document.docx");
  assert.equal(documentFilename(null), "vibhavgpt-document.docx");
});

test("shared generation returns the title filename for Chat, Study and document attachments", async () => {
  const { generateDocument } = await generationService();
  const generated = await generateDocument({ userId: "test", format: "docx", prompt: "Make a study guide" }, {
    reserve: async () => ({ id: "usage" }),
    buildPlan: async () => ({ plan, usage: {} }),
    finalize: async () => {},
  });
  assert.equal(generated.filename, "earth-and-space-sciences-study-guide.docx");
  assert.equal(generated.buffer.subarray(0, 2).toString(), "PK");
  for (const [file, result] of [["../src/chat/router.js", "generated"], ["../src/generation/router.js", "rendered"]]) {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    assert.match(source, new RegExp(`originalName: ${result}\\.filename`));
    assert.doesNotMatch(source, /vibhavgpt-document/);
  }
});

test("plans preserve readable titles and reject missing, coerced, clipped or prompt-only content", () => {
  assert.deepEqual(validateDocumentPlan(plan), plan);
  for (const value of [undefined, { title: "Guide", sections: [] }, { ...plan, sections: [{ heading: "A", body: {} }] },
    { ...plan, sections: [{ heading: "A", body: "a".repeat(20001) }] }]) assert.throws(() => validateDocumentPlan(value));
  assert.throws(() => validateDocumentPlan(plan, plan.sections[0].body));
});

test("additional safe text formats serialize the reviewed content without filename-style corruption", async () => {
  const { renderDocument } = await generationService();
  const formats = ["txt", "csv", "json", "html"];
  for (const format of formats) {
    const rendered = await renderDocument({ format, plan });
    assert.match(rendered.buffer.toString("utf8"), /Contour intervals/);
  }
  assert.equal((await renderDocument({ format: "txt", plan })).extension, ".txt");
  assert.equal((await renderDocument({ format: "csv", plan })).mimeType, "text/csv");
});

test("writer receives conversation and document context and requires a coherent reviewed plan", async () => {
  const calls = [];
  const result = await buildDocumentPlan({ prompt: "Make that a study guide", format: "pdf", history: [{ role: "user", content: "Study contour maps" }], sourceContext: "A is 100 m; B is 200 m." }, {
    callModel: async (_model, messages) => { calls.push(messages); return calls.length === 1 ? response(plan) : response({ valid: true }); },
  });
  assert.equal(calls.length, 2);
  assert.match(calls[0][1].content, /Study contour maps/);
  assert.match(calls[0][1].content, /A is 100 m/);
  assert.equal(result.usage.prompt_tokens, 20);
  assert.equal(result.usage.cost, 0.002);
});

test("truncated generation retries as a fresh whole plan, never exports partial text", async () => {
  let calls = 0;
  const result = await buildDocumentPlan({ prompt: "Study guide", format: "docx" }, {
    callModel: async () => ++calls === 1 ? response(plan, "length") : calls === 2 ? response(plan) : response({ valid: true }),
  });
  assert.equal(calls, 3);
  assert.deepEqual(result.plan, plan);
});

test("incoherent model output cannot become a successful file", async () => {
  let calls = 0;
  await assert.rejects(buildDocumentPlan({ prompt: "Study guide", format: "pdf" }, {
    callModel: async () => ++calls % 2 ? response(plan) : response({ valid: false, reason: "Unrelated content" }),
  }), /could not be generated completely/);
  assert.equal(calls, 4);
});

test("failed document generation refunds its reservation and does not finalize usage", async () => {
  const { generateDocument } = await generationService();
  const events = [];
  await assert.rejects(generateDocument({ userId: "test", prompt: "Study guide", format: "pdf" }, {
    reserve: async () => ({ id: "usage", creditReservationId: "credit" }),
    buildPlan: async () => { throw new Error("malformed output"); },
    render: async () => { events.push("render"); },
    finalize: async () => { events.push("finalize"); },
    cancel: async (...ids) => { events.push(ids); },
  }), /malformed output/);
  assert.deepEqual(events, [["usage", "credit"]]);
});

test("a separate answer key written section by section: every call knows it is the key and has the questions", async () => {
  const priorDocument = { title: "Cells", sections: [{ heading: "Reading", body: "Cells are the unit of life." }], questions: [{ prompt: "What is the unit of life?", options: [], points: 1 }] };
  const calls = [];
  const callModel = async (_model, [system, user]) => {
    const input = JSON.parse(user.content);
    calls.push({ system: system.content, input });
    if (input.document) return response({ valid: true });
    if (input.section) return response({ body: "1. The cell is the unit of life. Accept any sentence that names the cell as the smallest living unit; award 1 point." });
    return response({ title: "Cells: answer key", kind: "general", sections: [{ heading: "Answers", brief: "Answer question 1." }] });
  };
  const request = "Create a worksheet about cells. Do not include answers in the worksheet. Put all answers in a separate document.";
  await buildDocumentPlan({ prompt: request, format: "docx", priorDocument, intent: { audience: "teacher" } }, { callModel });
  assert.equal(calls.length, 3, "outline, section, review");
  for (const { system, input } of calls) {
    assert.equal(input.file.role, "teacher-answer-key");
    assert.match(system, /must include the answers/);
    assert.equal(input.priorDocument.questions[0].prompt, "What is the unit of life?");
  }
  // A document that is not one of a pair is written and reviewed as before.
  calls.length = 0;
  await buildDocumentPlan({ prompt: "Write a short guide to cells.", format: "docx" }, { callModel });
  for (const { system, input } of calls) { assert.equal(input.file, undefined); assert.doesNotMatch(system, /file\.role/); }
});

const SOLAR_PROMPT = "Create an editable Word worksheet about the solar system. Include a short reading passage, exactly 3 illustrations, 8 multiple-choice questions, and 4 short-answer questions. Make every question answerable from the passage or illustrations. Do not include answers in the worksheet. Put all answers in a separate editable Word document.";
const passage = { heading: "Reading passage", body: "The solar system formed about 4.6 billion years ago from a cloud of gas and dust." };
const picture = { kind: "illustration", prompt: "Textbook illustration of the planets, no lettering.", caption: "The planets" };
async function studentDraft(section, { format = "docx", questions = [{ prompt: "How old is the solar system?", options: [], points: 2 }], availableImages = [] } = {}) {
  const feedback = [];
  const callModel = async (_model, [, user]) => {
    const input = JSON.parse(user.content);
    if (input.document) return response({ valid: true });
    feedback.push(input.retryFeedback);
    return response({ title: "The Solar System", kind: "worksheet", sections: [passage, section], questions });
  };
  const result = await buildDocumentPlan({ prompt: SOLAR_PROMPT, format, availableImages, intent: { audience: "student" } }, { callModel }).catch((error) => ({ error }));
  return { ...result, feedback };
}

test("a section without text is accepted when it has something to show", async () => {
  for (const [name, section, options] of [
    ["a figure to be drawn", { heading: "The planets", figures: [picture] }],
    ["a figure and blank text", { heading: "The planets", body: " ", figures: [picture] }],
    ["a table", { heading: "Planet sizes", table: { columns: ["Planet", "Size"], rows: [["Earth", "Small"]] } }],
    ["an image from the conversation", { heading: "Your photo", figures: [{ kind: "existing", ref: "image-1", caption: "Your photo" }] }, { availableImages: [{ ref: "image-1", description: "A photo" }] }],
  ]) {
    const { plan, error, feedback } = await studentDraft(section, options);
    assert.equal(error, undefined, `${name}: ${error?.message}`);
    assert.deepEqual(plan.sections.map(({ heading }) => heading), ["Reading passage", section.heading, "Questions"], name);
    assert.equal(feedback.length, 1, name);
  }
  const { plan } = await studentDraft({ heading: "Multiple-Choice Questions", answerSpace: true });
  assert.deepEqual(plan.sections.map(({ heading }) => heading), ["Reading passage", "Questions"], "a bare question heading is folded into the questions");
});

test("a section with nothing to show is refused, and the retry says so", async () => {
  for (const [name, section, options] of [
    ["no text", { heading: "Fun facts" }],
    ["blank text", { heading: "Fun facts", body: "  " }],
    ["a figure with no description to draw", { heading: "The planets", figures: [{ kind: "illustration", caption: "The planets" }] }],
    ["an image that is not in the conversation", { heading: "Your photo", figures: [{ kind: "existing", ref: "image-7", caption: "Your photo" }] }, { availableImages: [{ ref: "image-1", description: "A photo" }] }],
    ["a table with no rows", { heading: "Planet sizes", table: { columns: ["Planet"], rows: [] } }],
    ["a figure in a format that shows none", { heading: "The planets", figures: [picture] }, { format: "txt" }],
  ]) {
    const { error, feedback } = await studentDraft(section, options);
    assert.equal(error?.code, "document-content-invalid", name);
    assert.deepEqual([error.rejection, error.rejectionCode], ["structure-invalid", "empty-section"], name);
    assert.equal(feedback.length, 3, name);
    assert.match(feedback[1], /A section had a heading with nothing to show under it/, name);
  }
  const bare = await studentDraft({ heading: "Multiple-Choice Questions" }, { questions: [] });
  assert.equal(bare.error?.code, "document-draft-invalid", "a question heading with no questions");
});

test("a picture-only section opens in every format that shows pictures", async () => {
  const { renderDocument } = await import("../src/generation/document-render.js");
  const { validateRenderedDocument } = await import("../src/generation/document-validate.js");
  const { drawFigure, planFigures } = await import("../src/generation/document-figures.js");
  const figure = { kind: "diagram", caption: "Orbit", diagram: { type: "flow", title: "Orbit", nodes: ["Sun", "Earth"] } };
  const only = validateDocumentPlan({ title: "The Solar System", sections: [passage, { heading: "The planets", figures: [figure] }] });
  const asset = await drawFigure(only.sections[1].figures[0]);
  for (const format of ["docx", "pdf", "pptx", "html"]) {
    const rendered = await renderDocument({ format, plan: only, assets: new Map(planFigures(only).map(({ key }) => [key, asset])) });
    await validateRenderedDocument({ format, buffer: rendered.buffer, plan: only, figures: 1 });
  }
});
