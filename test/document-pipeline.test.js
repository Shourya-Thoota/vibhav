// One request, several tools: documents whose figures are made in the same turn and embedded in the file (src/generation/document-pipeline.js).
// The real planner (with a scripted model), real figure drawing, real renderers and the real file checks run here; only the providers
// (the writer model and the image model) are stand-ins. These tests open the produced files: they do not judge image quality.
import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import sharp from "sharp";
import { PDFParse } from "pdf-parse";

const { runDocumentPipeline } = await import("../src/generation/document-pipeline.js");
const { buildDocumentPlan } = await import("../src/generation/document-plan.js");
const { validateFigure } = await import("../src/generation/document-figures.js");
const { validateRenderedDocument } = await import("../src/generation/document-validate.js");

const reply = (value, finish = "stop") => ({ data: { choices: [{ message: { content: typeof value === "string" ? value : JSON.stringify(value) }, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 10, cost: 0.001 } } });
const png = (color, width = 1024, height = 576) => sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();

const examOutline = {
  title: "Biochemistry Practice Exam",
  kind: "exam",
  sections: [
    { heading: "Multiple Choice", body: "1. Which molecule is the main product of glycolysis?\nA) Acetyl-CoA\nB) Pyruvate\nC) Citrate\nD) Lactate\n2. Based on Figure 1, at which temperature is the enzyme most active?\nA) 20 C\nB) 37 C\nC) 60 C",
      figures: [{ kind: "chart", caption: "Enzyme activity by temperature", chart: { type: "bar", labels: ["20 C", "37 C", "60 C"], series: [{ name: "Rate", values: [20, 70, 5] }] } }] },
    { heading: "Short Answer", answerSpace: true, body: "3. Using Figure 2, explain where the electron transport chain is found.\n4. Describe one step of Figure 3.",
      figures: [
        { kind: "illustration", caption: "A mitochondrion", prompt: "A clean textbook illustration of a mitochondrion cut in half on a white background" },
        { kind: "diagram", caption: "Glycolysis to ATP", diagram: { type: "flow", nodes: ["Glucose", "Pyruvate", "Acetyl-CoA", "ATP"] } },
      ] },
    { heading: "Answer Key", newPage: true, body: "1. B) Pyruvate\n2. B) 37 C\n3. The inner mitochondrial membrane.\n4. Glucose is split into two pyruvate molecules." },
  ],
};

function scriptedWriter(outline, { sections = {}, onCall = () => {} } = {}) {
  return async (_model, messages) => {
    const system = messages[0].content;
    const payload = JSON.parse(messages[1].content);
    onCall({ system, payload });
    if (system.startsWith("Review this document")) return reply({ valid: true });
    if (system.startsWith("You are writing one section")) {
      const body = sections[payload.section.heading];
      if (typeof body === "function") return body(payload);
      return reply({ body: body ?? `Complete text for ${payload.section.heading}, written in full sentences for the reader.` });
    }
    return reply(outline);
  };
}

function harness({ outline = examOutline, illustration, store, policy = { illustrations: true }, availableImages = [], loadOwnedImage = null, contentSafety = false, safetyCheck, writer } = {}) {
  const events = [];
  const stored = [];
  const stages = [];
  const illustrationCalls = [];
  const deps = {
    reserve: async () => { events.push("reserve"); return { id: "doc-res", creditReservationId: "doc-credit" }; },
    finalize: async (id) => { events.push(["finalize", id]); },
    cancel: async (...ids) => { events.push(["cancel", ...ids]); },
    buildPlan: (args, options) => buildDocumentPlan(args, { ...options, callModel: writer ?? scriptedWriter(outline) }),
    makeIllustration: async (request) => { illustrationCalls.push(request); return (illustration ?? (async () => ({ buffer: await png("#3b82f6") })))(request); },
    storeIllustration: store ?? (async ({ buffer, prompt, caption }) => { stored.push({ buffer, prompt, caption }); return { id: `img-${stored.length}` }; }),
    loadOwnedImage,
    contentSafety,
    safetyCheck: safetyCheck ?? (async () => ({ ok: true })),
  };
  const run = (format, extra = {}) => runDocumentPipeline({
    userId: "u1", conversationId: "c1", format, prompt: "Make an illustrated biochemistry practice exam", imagePolicy: policy, availableImages,
    onStage: (stage, details) => stages.push([stage, details]), ...extra,
  }, deps);
  return { run, events, stored, stages, illustrationCalls };
}

async function pdfText(buffer) {
  const parser = new PDFParse({ data: buffer });
  try { return (await parser.getText()).text; } finally { await parser.destroy(); }
}

test("REGRESSION (de0b1224): an illustrated exam becomes one PDF with its chart, diagram and generated illustration embedded", async () => {
  const h = harness();
  const result = await h.run("pdf");
  assert.equal(result.mimeType, "application/pdf");
  assert.equal(result.figures.included, 3);
  assert.deepEqual(result.figures.omitted, []);
  assert.equal(result.validation.images, 3, "three image objects are embedded in the PDF");
  // The illustration was made once, from the writer's prompt, and stored as the person's own image with a stable id.
  assert.equal(h.illustrationCalls.length, 1);
  assert.match(h.illustrationCalls[0].prompt, /mitochondrion/);
  assert.equal(h.stored.length, 1);
  assert.deepEqual(result.illustrations, [{ id: "img-1", caption: "A mitochondrion" }]);
  assert.equal(result.plan.sections[1].figures[0].attachmentId, "img-1", "the plan keeps the durable image id, not a URL");
  const text = await pdfText(result.buffer);
  for (const expected of ["Biochemistry Practice Exam", "Answer Key", "Figure 1.", "Figure 2.", "Figure 3.", "Name"]) assert.ok(text.includes(expected), expected);
  assert.deepEqual(h.events, ["reserve", ["finalize", "doc-res"]], "charged once, after the file was checked");
});

test("a Word document embeds every figure as a real image file, with alt text", async () => {
  const result = await harness().run("docx");
  const zip = await JSZip.loadAsync(result.buffer);
  const media = Object.keys(zip.files).filter((name) => name.startsWith("word/media/") && !zip.files[name].dir);
  assert.equal(media.length, 3);
  for (const name of media) {
    const meta = await sharp(await zip.file(name).async("nodebuffer")).metadata();
    assert.equal(meta.format, "png");
    assert.ok(meta.width >= 1000, `${name} is a full-resolution image, not a thumbnail`);
  }
  const xml = await zip.file("word/document.xml").async("string");
  assert.match(xml, /descr="A mitochondrion"/);
  assert.match(xml, /Figure 3\./);
  assert.match(xml, /<w:pageBreakBefore\/>/, "the answer key starts a new page");
});

test("a presentation keeps editable text and places the figures as pictures on slides", async () => {
  const result = await harness().run("pptx");
  const zip = await JSZip.loadAsync(result.buffer);
  assert.equal(Object.keys(zip.files).filter((name) => name.startsWith("ppt/media/") && !zip.files[name].dir).length, 3);
  const slides = Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
  const text = (await Promise.all(slides.map((name) => zip.file(name).async("string")))).join(" ");
  assert.match(text, /<a:t>Multiple Choice<\/a:t>/, "headings are text, not pictures of text");
  assert.match(text, /Which molecule is the main product of glycolysis/);
});

test("an image already in the conversation can be placed by its ref; a ref that was never offered is left out with a note", async () => {
  const outline = {
    title: "Pottery Report",
    sections: [{ heading: "The Bowl", body: "Figure 1 shows the repaired bowl from our conversation. Figure 2 was requested but does not exist in the list.",
      figures: [{ kind: "existing", ref: "image-1", caption: "The repaired bowl" }, { kind: "existing", ref: "image-9", caption: "Missing" }] }],
  };
  const reads = [];
  const h = harness({
    outline,
    availableImages: [{ ref: "image-1", attachmentId: "att-own", description: "woman repairing a ceramic bowl" }],
    loadOwnedImage: async (id) => { reads.push(id); return { buffer: await png("#c2410c", 800, 800), mimeType: "image/png" }; },
  });
  const result = await h.run("pdf");
  assert.deepEqual(reads, ["att-own"], "only an offered image is read, by its attachment id");
  assert.equal(result.figures.included, 1);
  assert.deepEqual(result.figures.omitted, [{ number: 2, caption: "Missing", reason: "missing" }]);
  assert.equal(result.plan.sections[0].figures[0].attachmentId, "att-own");
  assert.match(await pdfText(result.buffer), /Figure 2 is not included: the image it refers to is no longer available\./);
  assert.equal(h.illustrationCalls.length, 0, "placing an existing image costs no generation");
});

test("figures can only name an offered ref: an attachment id or path written by the model is not a figure", () => {
  assert.equal(validateFigure({ kind: "existing", ref: "8a1f2c9e-1111-4222-8333-944455556666" }), null);
  assert.equal(validateFigure({ kind: "existing", ref: "../../uploads/secret.png" }), null);
  assert.deepEqual(validateFigure({ kind: "existing", ref: "image-2", caption: "x" }), { kind: "existing", caption: "x", alt: "x", ref: "image-2" });
});

test("the document waits for its figures: illustrations start from the outline, before the sections are written, and finish before rendering", async () => {
  const order = [];
  const outline = { ...examOutline, sections: examOutline.sections.map((section) => (section.heading === "Answer Key" ? section : { ...section, body: undefined, brief: `Write the ${section.heading} questions.` })) };
  let releaseSection;
  const sectionGate = new Promise((resolve) => { releaseSection = resolve; });
  const writer = scriptedWriter(outline, {
    sections: {
      "Multiple Choice": async () => { order.push("section:mc"); await sectionGate; return reply({ body: examOutline.sections[0].body }); },
      "Short Answer": async () => { order.push("section:sa"); await sectionGate; return reply({ body: examOutline.sections[1].body }); },
    },
  });
  const h = harness({
    outline,
    writer,
    illustration: async () => {
      order.push("illustration:start");
      releaseSection();
      await new Promise((resolve) => setTimeout(resolve, 30));
      order.push("illustration:end");
      return { buffer: await png("#15803d") };
    },
  });
  const result = await h.run("pdf");
  assert.ok(order.indexOf("illustration:start") < order.indexOf("illustration:end"));
  assert.ok(order.includes("section:mc") && order.indexOf("illustration:start") >= 0, "the illustration ran while sections were being written");
  assert.equal(result.figures.included, 3, "every figure was embedded: rendering waited for the illustration");
  const stages = h.stages.map(([stage]) => stage);
  assert.equal(stages[0], "planning");
  assert.ok(stages.indexOf("composing") > stages.lastIndexOf("illustrating"), "formatting starts after the last figure");
  assert.deepEqual(stages.slice(-2), ["composing", "validating"]);
});

test("a failed illustration is retried once, then left out with a note; the document is still delivered and says so", async () => {
  const h = harness({ illustration: async () => { throw Object.assign(new Error("provider down"), { status: 503 }); } });
  const result = await h.run("pdf");
  assert.equal(h.illustrationCalls.length, 2, "one retry, no more");
  assert.equal(result.figures.included, 2);
  assert.deepEqual(result.figures.omitted, [{ number: 2, caption: "A mitochondrion", reason: "failed" }]);
  assert.match(await pdfText(result.buffer), /Figure 2 is not included: the image could not be created\./);
  assert.equal(h.stored.length, 0, "nothing is stored for an image that was never made");
});

test("an exhausted image allowance is not retried and not bypassed; charts and diagrams are still drawn", async () => {
  const h = harness({ illustration: async () => { throw Object.assign(new Error("quota"), { status: 429, code: "image_quota_exhausted" }); } });
  const result = await h.run("pdf");
  assert.equal(h.illustrationCalls.length, 1);
  assert.deepEqual(result.figures.omitted.map((item) => item.reason), ["allowance"]);
  assert.equal(result.figures.included, 2);
});

test("when pictures are off for the conversation (privacy tier or the account's switch), no illustration is requested at all", async () => {
  const h = harness({ policy: { illustrations: false, reason: "images-off" } });
  const result = await h.run("docx");
  assert.equal(h.illustrationCalls.length, 0);
  assert.deepEqual(result.figures.omitted, [{ number: 2, caption: "A mitochondrion", reason: "images-off" }]);
  assert.equal(result.figures.included, 2, "charts and diagrams are drawn on the server and still appear");
});

test("formats that cannot hold images get no figures, so nothing is made or charged for them", async () => {
  const h = harness();
  const result = await h.run("md");
  assert.equal(h.illustrationCalls.length, 0);
  assert.equal(result.figures.included, 0);
  assert.ok(result.plan.sections.every((section) => !section.figures));
  assert.match(result.buffer.toString("utf8"), /^# Biochemistry Practice Exam/);
});

test("illustration prompts pass the content rules before they go anywhere, and the whole document is checked with its captions", async () => {
  const checked = [];
  // The stand-in rule refuses the illustration's prompt checked on its own, and passes the full document (its text has "Answer Key").
  const h = harness({ contentSafety: true, safetyCheck: async (text) => { checked.push(text); return { ok: text.includes("Answer Key") || !text.includes("cut in half") }; } });
  const result = await h.run("pdf");
  assert.equal(h.illustrationCalls.length, 0, "the refused prompt never reached the image model");
  assert.deepEqual(result.figures.omitted.map((item) => item.reason), ["failed"]);
  assert.ok(checked.some((text) => text.includes("Enzyme activity by temperature") && text.includes("Answer Key")), "the full text and captions were checked");
});

test("a long document is written section by section, several at once; a section that cannot be written fails the whole document", async () => {
  const outline = { title: "Long Report", kind: "report", sections: Array.from({ length: 6 }, (_, index) => ({ heading: `Part ${index + 1}`, brief: `Cover topic ${index + 1}.` })) };
  let active = 0;
  let peak = 0;
  const writer = scriptedWriter(outline, {
    sections: Object.fromEntries(outline.sections.map((section) => [section.heading, async () => { active += 1; peak = Math.max(peak, active); await new Promise((resolve) => setTimeout(resolve, 15)); active -= 1; return reply({ body: `${section.heading} explained in complete sentences for the reader.` }); }])),
  });
  const ok = await harness({ outline, writer }).run("pdf");
  assert.equal(ok.plan.sections.length, 6);
  assert.ok(peak > 1 && peak <= 4, `sections were written in parallel, at most 4 at once (peak ${peak})`);

  const failing = scriptedWriter(outline, { sections: { "Part 3": async () => { throw Object.assign(new Error("stalled"), { stageCode: "provider-timeout" }); } } });
  const h = harness({ outline, writer: failing });
  const error = await h.run("pdf").then(() => null, (failure) => failure);
  assert.equal(error?.code, "document-timeout", "a section that timed out twice is reported as a timeout");
  assert.deepEqual(h.events.at(-1), ["cancel", "doc-res", "doc-credit"], "an undelivered document is not charged");
});

test("a rendered file that does not open is never delivered as finished, and its reservation is refunded", async () => {
  const h = harness();
  const deps = {
    reserve: async () => ({ id: "r", creditReservationId: null }),
    finalize: async () => { throw new Error("must not finalize"); },
    cancel: async (...ids) => { h.events.push(["cancel", ...ids]); },
    buildPlan: (args, options) => buildDocumentPlan(args, { ...options, callModel: scriptedWriter(examOutline) }),
    render: async () => ({ buffer: Buffer.from("%PDF-1.7\ntruncated"), extension: ".pdf", mimeType: "application/pdf" }),
    makeIllustration: async () => ({ buffer: await png("#000") }),
    contentSafety: false,
  };
  const error = await runDocumentPipeline({ userId: "u", format: "pdf", prompt: "exam", imagePolicy: { illustrations: true } }, deps).then(() => null, (failure) => failure);
  assert.equal(error?.code, "document-validation-failed");
  assert.deepEqual(h.events, [["cancel", "r", null]]);
});

test("the file check finds missing images and missing text", async () => {
  const plan = { title: "Checked", sections: [{ heading: "One", body: "Some text that is long enough to count as a document body." }] };
  const { renderDocument } = await import("../src/generation/document-render.js");
  const docx = await renderDocument({ format: "docx", plan });
  await assert.rejects(validateRenderedDocument({ format: "docx", buffer: docx.buffer, plan, figures: 1 }), (error) => error.code === "document-validation-failed" && /1 of 1 figures are not embedded/.test(error.problems.join(" ")));
  await assert.rejects(validateRenderedDocument({ format: "docx", buffer: docx.buffer, plan: { ...plan, sections: [{ heading: "A heading that is not there", body: "x" }] } }), /could not be checked/);
  const html = Buffer.from("<!doctype html><title>Checked</title><h2>One</h2><img src=x onerror=alert(1)>");
  await assert.rejects(validateRenderedDocument({ format: "html", buffer: html, plan, figures: 1 }), (error) => /active content/.test(error.problems.join(" ")));
});

test("layout: questions follow the table and figures they ask about; slides are numbered by PowerPoint's own field", async () => {
  const { renderDocument } = await import("../src/generation/document-render.js");
  const { validateDocumentPlan } = await import("../src/generation/document-plan.js");
  const chart = await png("#0c6a7d", 800, 500);
  const plan = validateDocumentPlan({
    title: "Data exam", kind: "exam",
    sections: [
      { heading: "Part A", body: "1. Which is largest?\nA) One\nB) Two" },
      { heading: "Part C: Data Analysis", answerSpace: true, body: "7. The table shows the yield. Calculate the share.\n8. Using Figure 1, explain the trend.",
        table: { caption: "Yield per stage", columns: ["Stage", "Yield"], rows: [["One", "2"], ["Two", "28"]] },
        figures: [{ kind: "chart", caption: "Trend.", chart: { type: "bar", labels: ["a", "b"], series: [{ name: "s", values: [1, 2] }] } }] },
    ],
  });
  const assets = new Map([["fig-1", { buffer: chart, mimeType: "image/png", width: 800, height: 500 }]]);
  const pdf = await renderDocument({ format: "pdf", plan, assets });
  const text = await pdfText(pdf.buffer);
  assert.ok(text.indexOf("Yield per stage") < text.indexOf("The table shows"), "PDF: table before its questions");
  assert.ok(text.indexOf("Figure 1.") < text.indexOf("The table shows"), "PDF: figure before its questions");
  const docx = await JSZip.loadAsync((await renderDocument({ format: "docx", plan, assets })).buffer);
  const xml = await docx.file("word/document.xml").async("string");
  assert.ok(xml.indexOf("Yield per stage") < xml.indexOf("The table shows"), "DOCX: table before its questions");
  assert.ok(xml.indexOf("Which is largest?") < xml.indexOf("A) One"), "DOCX: options under their question");
  const pptx = await JSZip.loadAsync((await renderDocument({ format: "pptx", plan, assets })).buffer);
  const slides = Object.keys(pptx.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  assert.ok(slides.length >= 4);
  for (const name of slides.slice(1)) assert.match(await pptx.file(name).async("string"), /type="slidenum"/, `${name} carries the slide-number field`);
  const tableSlide = await Promise.all(slides.map((name) => pptx.file(name).async("string"))).then((xmls) => xmls.find((x) => x.includes("<a:tbl>")));
  assert.match(tableSlide, /Yield per stage/, "the table's title is on its slide");
});

test("a presentation's speaker notes go into each slide's notes pane, not onto the slide, and an image is embedded", async () => {
  const { renderDocument } = await import("../src/generation/document-render.js");
  const { validateDocumentPlan } = await import("../src/generation/document-plan.js");
  const picture = await png("#1d4e89", 900, 600);
  const plan = validateDocumentPlan({
    title: "Ocean pollution", kind: "presentation",
    sections: [
      { heading: "Where plastic goes", body: "- Rivers carry most plastic to the sea\n- Currents gather it in gyres", notes: "Start with the river map. Ask who has seen litter at a beach.",
        figures: [{ kind: "illustration", caption: "A plastic-strewn shoreline.", prompt: "a shoreline with plastic litter" }] },
      { heading: "Discussion", body: "What one change could our school make this month?", notes: "Give two minutes in pairs, then collect three ideas." },
      { heading: "No notes here", body: "A slide the plan gave no notes." },
    ],
  });
  assert.equal(plan.sections[0].notes, "Start with the river map. Ask who has seen litter at a beach.");
  assert.equal(plan.sections[2].notes, undefined);
  const assets = new Map([["fig-1", { buffer: picture, mimeType: "image/png", width: 900, height: 600 }]]);
  const pptx = await JSZip.loadAsync((await renderDocument({ format: "pptx", plan, assets })).buffer);
  const order = (name) => Number(name.match(/(\d+)\.xml$/)[1]);
  const slides = Object.keys(pptx.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).sort((a, b) => order(a) - order(b));
  const xmls = await Promise.all(slides.map((name) => pptx.file(name).async("string")));
  const notesFor = async (heading) => {
    const at = xmls.findIndex((xml) => xml.includes(heading));
    assert.ok(at > 0, `a slide for ${heading}`);
    const rels = await pptx.file(`ppt/slides/_rels/slide${order(slides[at])}.xml.rels`).async("string");
    const target = rels.match(/Target="\.\.\/notesSlides\/(notesSlide\d+\.xml)"/)?.[1];
    assert.ok(target, `${heading} has a notes page`);
    return { slide: xmls[at], notes: await pptx.file(`ppt/notesSlides/${target}`).async("string") };
  };
  const first = await notesFor("Where plastic goes");
  assert.match(first.notes, /Start with the river map\. Ask who has seen litter at a beach\./);
  assert.doesNotMatch(first.slide, /river map/, "the notes are not printed on the slide");
  assert.match(first.slide, /<p:pic>/, "the picture is embedded on the slide");
  assert.ok(Object.keys(pptx.files).some((name) => /^ppt\/media\/image/.test(name)), "the picture is stored in the file");
  assert.match((await notesFor("Discussion")).notes, /Give two minutes in pairs/);
  assert.doesNotMatch((await notesFor("No notes here")).notes, /river map|two minutes/);
});

test("a library write failure still embeds the paid illustration without a second generation", async () => {
  let writes = 0;
  const h = harness({ store: async () => { writes++; throw new Error("storage unavailable"); } });
  const result = await h.run("pdf");
  assert.equal(writes, 1);
  assert.equal(h.illustrationCalls.length, 1);
  assert.equal(result.figures.included, 3);
  assert.deepEqual(result.illustrations, []);
  assert.equal(result.validation.images, 3);
});

test("a local decoding failure never starts a second paid generation", async () => {
  const h = harness({ illustration: async () => ({ buffer: Buffer.from("invalid image") }) });
  const result = await h.run("docx");
  assert.equal(h.illustrationCalls.length, 1);
  assert.equal(result.figures.included, 2);
  assert.deepEqual(result.figures.omitted.map((f) => f.reason), ["failed"]);
});

import { HOUSE_MODEL_IDS, THIRD_PARTY_MODELS } from "../frontend/src/model-marketplace.js";
import { documentFormatFromRequest, isDocumentGenerationRequest } from "../src/chat/tool-calls.js";
import { illustrationPolicy } from "../src/generation/illustrated-request.js";
import { checkAnswer } from "../src/search/research.js";

const incident = "generate bio images, and add them into a document with cluster style problems";
for (const modelKey of [...HOUSE_MODEL_IDS, "study", ...THIRD_PARTY_MODELS.map(m => m.id)]) {
  test("biology cluster delivery policy and DOCX contents for " + modelKey, async () => {
    assert.equal(isDocumentGenerationRequest(incident), true);
    const format = documentFormatFromRequest(incident);
    assert.equal(format, "docx");
    const policy = illustrationPolicy({modelKey, contextEnabled:true, providerOpen:true, allowance:{authorized:true,remaining:2}});
    const h = harness({policy, illustration: async ({prompt}) => ({buffer:await png(prompt.includes("cross-section") ? "#344422" : "#bada55")})});
    const result = h.run(format, {prompt:incident});
    if (modelKey === "vesper") {
      await assert.rejects(result, {code:"illustration-images-off"});
      assert.deepEqual(h.events, []);
      return;
    }
    const file = await result;
    const zip = await JSZip.loadAsync(file.buffer);
    const xml = await zip.file("word/document.xml").async("string");
    assert.match(xml, /6 g/);
    assert.match(xml, /2 g/);
    assert.match(xml.replace(/<[^>]+>/g, ""), /4\.\s+Predict/);
    assert.equal(h.illustrationCalls.length, 2);
    assert.equal(file.figures.included, 2);
    assert.equal((xml.match(/r:embed=/g)||[]).length, 2);
    const media = zip.file(/^word\/media\/.*png$/);
    assert.equal(media.length, 2);
    for (const image of media) assert.equal((await sharp(await image.async("nodebuffer")).metadata()).format, "png");
  });
}

test("required images fail closed on allowance, provider and decode failures", async () => {
  for (const policy of [{illustrations:false,reason:"allowance"}, {illustrations:true,remaining:1}]) {
    const h = harness({policy});
    await assert.rejects(h.run("docx",{prompt:incident}),{code:"illustration-allowance"});
    assert.deepEqual(h.events, []);
  }
  for (const illustration of [async()=>{throw Error("offline");}, async()=>({buffer:Buffer.from("broken")})]) {
    const h = harness({illustration});
    await assert.rejects(h.run("docx",{prompt:incident}),{code:"illustration-failed"});
    assert.ok(h.events.some(e=>e[0]==="cancel"));
    assert.ok(!h.events.some(e=>e[0]==="finalize"));
  }
});

test("chat text cannot substitute for a validated attachment", () => {
  for (const text of ["[Generating DOCX: bio.docx]", "[Download](sandbox:/bio.docx)", "I created your biology document."]) {
    assert.match(checkAnswer(text,{question:incident}), /No generated file/);
  }
  for (const q of ["How do I add images into a document?", "Explain how to generate a document", "Don't create a document"]) assert.equal(isDocumentGenerationRequest(q),false);
});

test("a writer omitting requested images cannot silently deliver text only", async () => {
  const h = harness({outline:{title:"Orchards", sections:[{heading:"Apples",body:"An orchard provides shelter and food for many local birds."}]}});
  const file = await h.run("docx", {prompt:"Generate an image of an orchard and add it into a document"});
  assert.equal(h.illustrationCalls.length,1);
  assert.equal(file.figures.included,1);
  assert.equal((await JSZip.loadAsync(file.buffer)).file(/^word\/media\/.*png$/).length,1);
});

test("duplicate provider output fails DOCX validation before finalization", async () => {
  const h = harness();
  await assert.rejects(h.run("docx",{prompt:incident}),{code:"illustration-validation"});
  assert.ok(h.events.some(e=>e[0]==="cancel"));
  assert.ok(!h.events.some(e=>e[0]==="finalize"));
});

test("document instructions remain answerable while receipt-like claims are withheld", () => {
  const text = "Creating a document in Word starts with the File menu.";
  assert.equal(checkAnswer(text,{question:"How do I create a document?"}),text);
  for (const response of ["Filename: Biology.docx","Generating DOCX…","[Worksheet](https://example.test/fake.docx)"]) {
    assert.match(checkAnswer(response,{question:incident}),/No generated file/);
  }
});

test("document-first requests and explicit formats take priority, explanations remain in chat", () => {
  assert.equal(documentFormatFromRequest("Make a biology document with images"),"docx");
  assert.equal(documentFormatFromRequest(incident + " as a PDF"),"pdf");
  assert.equal(isDocumentGenerationRequest("How can I generate a document with images?"),false);
  assert.equal(isDocumentGenerationRequest("Don't generate a PDF"),false);
  assert.equal(isDocumentGenerationRequest("Add a comment to the existing PDF"),false);
  assert.equal(isDocumentGenerationRequest("Generate bio images and add them to a document. Keep it in chat."),false);
});

for (const format of ["docx", "pptx"]) test(format + " rejects an unlinked picture even when the media file remains", async () => {
  const { renderDocument } = await import("../src/generation/document-render.js");
  const plan = { title: "Workshop", sections: [{ heading: "Setup", body: "Gather the items shown before preparing the workbench.", figures: [{ kind: "illustration", prompt: "A wooden workbench", caption: "Workbench" }] }] };
  const assets = new Map([["fig-1", { buffer: await png("#1d4e89", 900, 600), mimeType: "image/png", width: 900, height: 600 }]]);
  const { buffer } = await renderDocument({ format, plan, assets });
  await validateRenderedDocument({ format, plan, buffer, figures: 1 });
  const zip = await JSZip.loadAsync(buffer);
  const part = format === "docx" ? "word/document.xml" : "ppt/slides/slide2.xml";
  const xml = await zip.file(part).async("string");
  assert.match(xml, /r:embed=/);
  zip.file(part, xml.replace(/r:embed="[^"]+"/, 'r:embed="missing"'));
  const broken = await zip.generateAsync({ type: "nodebuffer" });
  await assert.rejects(validateRenderedDocument({ format, plan, buffer: broken, figures: 1 }), { code: "document-validation-failed" });
});
