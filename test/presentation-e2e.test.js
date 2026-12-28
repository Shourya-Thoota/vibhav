// The five-slide deck from production's request, end to end: the real planner, pipeline, renderer and file check, with the writer model
// and the image model as stand-ins. The finished file is opened and followed part by part, the way PowerPoint reads it: the slide list,
// each slide's pictures, and each slide's own notes page. What the live writer and image model return is not shown here.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import JSZip from "jszip";
import sharp from "sharp";

const { runDocumentPipeline } = await import("../src/generation/document-pipeline.js");
const { buildDocumentPlan, validateDocumentPlan } = await import("../src/generation/document-plan.js");
const { renderDocument } = await import("../src/generation/document-render.js");
const { requestedSlides } = await import("../src/generation/illustrated-request.js");

const PROMPT = "Create a five-slide PowerPoint presentation about ocean pollution with two original illustrations, speaker notes and a concluding discussion question.";
const QUESTION = "Which single change could our school make this month to keep plastic out of the ocean?";
const deck = () => ({
  title: "Ocean Pollution", subtitle: "Where it starts and what helps", kind: "presentation",
  notes: "COVER-NOTE Welcome everyone and ask who has visited a beach this year.",
  sections: [
    { heading: "Where the plastic comes from", body: "- Most ocean plastic starts on land\n- Rain and rivers carry it to the coast", notes: "SOURCES-NOTE Trace one bottle from a street drain to the sea.",
      figures: [{ kind: "illustration", caption: "A river carrying litter to the sea", alt: "A river mouth with floating litter", prompt: "A river mouth carrying floating litter toward the open sea" }] },
    { heading: "What it does to wildlife", body: "- Animals mistake plastic for food\n- Lost nets trap fish and turtles", notes: "WILDLIFE-NOTE Pause on the turtle and ask what it might think the bag is.",
      figures: [{ kind: "illustration", caption: "A turtle near a drifting bag", alt: "A sea turtle beside a plastic bag", prompt: "A sea turtle swimming beside a drifting plastic bag" }] },
    { heading: "What helps", body: "- Use less single-use plastic\n- Stop litter before it reaches a drain", notes: "ACTIONS-NOTE Link each action back to the river picture." },
    { heading: "Discussion", body: QUESTION, notes: "DISCUSSION-NOTE Give pairs two minutes, then collect three ideas." },
  ],
});
const NOTES = ["COVER-NOTE", "SOURCES-NOTE", "WILDLIFE-NOTE", "ACTIONS-NOTE", "DISCUSSION-NOTE"];

const reply = (value) => ({ data: { choices: [{ message: { content: JSON.stringify(value) }, finish_reason: "stop" }], usage: {} } });

// `outline` is the writer's draft; a list gives one draft for each attempt, the last repeated. `log` receives what happened even when the
// deck is refused.
async function makeDeck(outline = deck(), { contentSafety = false, prompt = PROMPT, log = {}, repeatImage = false } = {}) {
  const drafts = [outline].flat();
  const calls = [];
  const events = [];
  const checked = [];
  const pictures = [];
  Object.assign(log, { calls, events, checked, pictures });
  const colors = ["#1d4e89", "#0c6a7d", "#c2410c"];
  const result = await runDocumentPipeline({ userId: "u1", conversationId: "c1", format: "pptx", prompt, imagePolicy: { illustrations: true, remaining: 5 } }, {
    reserve: async () => { events.push("reserve"); return { id: "deck", creditReservationId: null }; },
    finalize: async () => { events.push("finalize"); },
    cancel: async () => { events.push("cancel"); },
    buildPlan: (args, options) => buildDocumentPlan(args, { ...options, callModel: async (_model, messages) => {
      const system = messages[0].content;
      const review = system.startsWith("Review this document");
      calls.push({ system, review, input: JSON.parse(messages[1].content) });
      return reply(review ? { valid: true } : drafts[Math.min(calls.filter((call) => !call.review).length, drafts.length) - 1]);
    } }),
    makeIllustration: async ({ prompt }) => {
      pictures.push(prompt);
      const background = colors[repeatImage ? 0 : pictures.length - 1];
      return { buffer: await sharp({ create: { width: 1024, height: 576, channels: 3, background } }).png().toBuffer() };
    },
    storeIllustration: async () => ({ id: `img-${pictures.length}` }),
    contentSafety,
    safetyCheck: async (text) => { checked.push(text); return { ok: true }; },
  });
  return { result, calls, events, checked, pictures };
}

// Follows the package's own links from the presentation to its slides, and from each slide to its pictures and notes page.
async function openDeck(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const read = (name) => { assert.ok(zip.file(name), `${name} is in the file`); return zip.file(name).async("string"); };
  const links = async (part) => {
    const xml = await read(`${path.posix.dirname(part)}/_rels/${path.posix.basename(part)}.rels`);
    return [...xml.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => ({ id: tag.match(/\bId="([^"]+)"/)[1], type: tag.match(/\bType="[^"]*\/([^"/]+)"/)[1], target: path.posix.join(path.posix.dirname(part), tag.match(/\bTarget="([^"]+)"/)[1]) }));
  };
  const words = (xml) => [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((match) => match[1]).join(" ");
  const types = await read("[Content_Types].xml");
  const presentation = await read("ppt/presentation.xml");
  const byId = new Map((await links("ppt/presentation.xml")).map((link) => [link.id, link.target]));
  const slides = [];
  for (const [, id] of presentation.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)) {
    const name = byId.get(id);
    const xml = await read(name);
    const rels = await links(name);
    const pictures = [];
    for (const [pic] of xml.matchAll(/<p:pic>[\s\S]*?<\/p:pic>/g)) {
      const media = rels.find((link) => link.id === pic.match(/r:embed="([^"]+)"/)[1]).target;
      const [, width, height] = pic.match(/<a:ext cx="(\d+)" cy="(\d+)"/).map(Number);
      const bytes = await zip.file(media).async("nodebuffer");
      pictures.push({ media, width, height, alt: pic.match(/descr="([^"]*)"/)?.[1], hash: createHash("sha256").update(bytes).digest("hex"), format: (await sharp(bytes).metadata()).format });
    }
    const notes = [];
    for (const link of rels.filter((entry) => entry.type === "notesSlide")) {
      assert.ok(types.includes(`PartName="/${link.target}"`), `${link.target} is declared as a notes page`);
      const back = (await links(link.target)).filter((entry) => entry.type === "slide").map((entry) => entry.target);
      notes.push({ name: link.target, back, text: words(await read(link.target)) });
    }
    slides.push({ name, text: words(xml), pictures, notes });
  }
  return { zip, slides };
}

test("the five-slide deck: a cover and four body slides, two pictures on separate slides, notes on all five, and the question last", async () => {
  const { result, events, pictures } = await makeDeck();
  const { zip, slides } = await openDeck(result.buffer);

  assert.equal(slides.length, 5, "exactly five slides");
  assert.equal(Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).length, 5, "and no slide outside the list");
  assert.equal(result.validation.pages, 5);
  assert.match(slides[0].text, /Ocean Pollution/);
  assert.deepEqual(slides.slice(1).map((slide) => deck().sections.findIndex((section) => slide.text.startsWith(section.heading))), [0, 1, 2, 3], "the body slides in order");

  assert.deepEqual(slides.map((slide) => slide.pictures.length), [0, 1, 1, 0, 0], "two placed pictures, on separate slides");
  const placed = slides.flatMap((slide) => slide.pictures);
  assert.equal(new Set(placed.map((picture) => picture.hash)).size, 2, "two different pictures");
  for (const picture of placed) {
    assert.equal(picture.format, "png");
    assert.ok(picture.width > 0 && picture.height > 0 && Math.abs(picture.width / picture.height - 16 / 9) < 0.01, "shown at its own proportions");
  }
  assert.deepEqual(placed.map((picture) => picture.alt), ["A river mouth with floating litter", "A sea turtle beside a plastic bag"]);
  assert.equal(pictures.length, 2, "each picture was made once");

  assert.deepEqual(slides.map((slide) => slide.notes.length), [1, 1, 1, 1, 1], "one notes page for every slide");
  assert.equal(new Set(slides.map((slide) => slide.notes[0].name)).size, 5, "five notes parts");
  for (const [index, slide] of slides.entries()) {
    assert.deepEqual(slide.notes[0].back, [slide.name], `slide ${index + 1}: its notes page links back to it`);
    assert.deepEqual(NOTES.filter((note) => slide.notes[0].text.includes(note)), [NOTES[index]], `slide ${index + 1} has its own notes and no other slide's`);
    assert.doesNotMatch(slide.text, /-NOTE/, `slide ${index + 1} does not show its notes`);
  }

  assert.ok(slides[4].text.includes(QUESTION), "the discussion question is on slide five");
  assert.equal(slides.filter((slide) => slide.text.includes(QUESTION)).length, 1, "and only there");
  assert.deepEqual(events, ["reserve", "finalize"], "settled once, for a delivered file");
});

test("a picture the writer left out goes on a body slide without one, so the deck stays at five slides", async () => {
  const outline = deck();
  delete outline.sections[1].figures;
  const { slides } = await openDeck((await makeDeck(outline)).result.buffer);
  assert.deepEqual(slides.map((slide) => slide.pictures.length), [0, 1, 1, 0, 0]);
});

test("the writer is told that the cover counts as a slide, has notes of its own, and that a slide holds one figure", async () => {
  const { calls } = await makeDeck();
  const { system, input } = calls[0];
  assert.equal(input.request.startsWith(PROMPT), true);
  assert.match(system, /title slide is made from "title" and "subtitle"/);
  assert.match(system, /five-slide deck has four sections/);
  assert.match(system, /top-level "notes"/);
  assert.match(system, /at most one figure in each section/);
});

test("speaker notes and the subtitle pass the content check before the file is made", async () => {
  const { checked } = await makeDeck(deck(), { contentSafety: true });
  for (const text of [...NOTES, "Where it starts and what helps"]) assert.ok(checked.some((entry) => entry.includes(text)), `${text} was checked`);
});

test("a six-slide draft of a five-slide deck is refused, the writer is told why, and the corrected deck is delivered whole", async () => {
  const long = deck();
  long.sections.splice(3, 0, { heading: "One more thing", body: "- A fifth body slide nobody asked for", notes: "EXTRA-NOTE" });
  const { result, calls, events, pictures } = await makeDeck([long, deck()]);
  const { slides } = await openDeck(result.buffer);
  assert.equal(slides.length, 5);
  assert.ok(slides[4].text.includes(QUESTION));
  const writes = calls.filter((call) => !call.review);
  assert.equal(writes.length, 2, "one retry");
  assert.match(writes[1].input.retryFeedback, /It came to 6 slides and must be exactly 5: the title slide and 4 more\./);
  assert.equal(pictures.length, 2, "no picture was made for the refused draft");
  assert.deepEqual(events, ["reserve", "finalize"]);
});

for (const [name, change, count] of [
  ["too many sections", (draft) => { draft.sections.splice(3, 0, { heading: "One more thing", body: "- A fifth body slide nobody asked for" }); }, 6],
  ["too few sections", (draft) => { draft.sections.splice(2, 1); }, 4],
  ["both pictures in one section, which takes two slides more", (draft) => { draft.sections[0].figures.push(...draft.sections[1].figures); delete draft.sections[1].figures; }, 7],
  ["a table too long for its slide", (draft) => { draft.sections[2].table = { columns: ["Action", "Effect"], rows: Array.from({ length: 40 }, (_, row) => [`Action ${row + 1}`, "Less plastic in the water"]) }; }, null],
]) {
  test(`a deck that keeps the wrong length is not created: ${name}`, async () => {
    const draft = deck();
    change(draft);
    const log = {};
    await assert.rejects(makeDeck(draft, { log }), (error) => {
      assert.equal(error.code, "document-draft-invalid", "answered as a plain reply, not an error");
      assert.equal(error.rejectionCode, "slide-count");
      assert.match(error.message, /could not be made with exactly 5 slides, counting the cover\..*No document was delivered\./);
      return true;
    });
    const writes = log.calls.filter((call) => !call.review);
    assert.equal(writes.length, 2, "the retries are bounded");
    if (count) assert.match(writes[1].input.retryFeedback, new RegExp(`It came to ${count} slides`));
    assert.equal(log.pictures.length, 0, "no picture was made");
    assert.deepEqual(log.events, ["reserve", "cancel"], "and nothing was charged");
  });
}

test("a request that gives no exact length takes the writer's", async () => {
  const draft = deck();
  draft.sections.splice(3, 0, { heading: "One more thing", body: "- A fifth body slide" });
  const { result } = await makeDeck(draft, { prompt: "Create a PowerPoint presentation about ocean pollution with two original illustrations." });
  assert.equal((await openDeck(result.buffer)).slides.length, 6);
});

test("the length is read only from a request that gives one for the whole deck", () => {
  for (const [text, count] of [
    [PROMPT, 5], ["Make a 10 slide deck on volcanoes", 10], ["a presentation with exactly five slides", 5], ["Create 8 slides about Rome", 8],
    ["A 12-slide presentation with two slides on causes", 12], ["four slides plus a title slide", 5], ["Make 5 slides including the cover", 5],
    ["Make a presentation about Rome", null], ["about 5 slides on Rome", null], ["5-7 slides", null], ["5 to 7 slides", null], ["at least six slides", null],
    ["a deck with two slides on causes", null], ["add two slides about turtles", null], ["put the question on slide five", null], ["the first three slides", null], ["a 5-page report", null],
  ]) assert.equal(requestedSlides(text), count, text);
});

// Every part the package declares or links to exists, and the chain each slide depends on (slide, layout, master, theme) is complete.
async function checkPackage(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const parts = Object.keys(zip.files).filter((name) => !zip.files[name].dir);
  const types = await zip.file("[Content_Types].xml").async("string");
  const declared = [...types.matchAll(/<Override PartName="\/([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(declared.filter((name) => !parts.includes(name)), [], "no declared part is missing");
  const of = (name, type) => links.filter((link) => link.from === name && link.type === type).map((link) => link.target);
  const links = [];
  for (const name of parts.filter((part) => part.endsWith(".rels"))) {
    const from = path.posix.join(path.posix.dirname(path.posix.dirname(name)), path.posix.basename(name, ".rels"));
    for (const [tag] of (await zip.file(name).async("string")).matchAll(/<Relationship\b[^>]*>/g)) {
      if (/TargetMode="External"/.test(tag)) continue;
      const target = tag.match(/\bTarget="([^"]+)"/)[1];
      links.push({ from, type: tag.match(/\bType="[^"]*\/([^"/]+)"/)[1], target: target.startsWith("/") ? target.slice(1) : path.posix.join(path.posix.dirname(from), target) });
    }
  }
  assert.deepEqual(links.filter((link) => !parts.includes(link.target)), [], "every internal relationship leads to a real part");
  const masters = parts.filter((name) => /^ppt\/slideMasters\/[^/]+\.xml$/.test(name));
  const layouts = parts.filter((name) => /^ppt\/slideLayouts\/[^/]+\.xml$/.test(name));
  assert.ok(masters.length >= 1 && layouts.length >= 1);
  for (const name of [...masters, ...layouts]) assert.ok(declared.includes(name), `${name} is declared`);
  assert.deepEqual(of("ppt/presentation.xml", "slideMaster").sort(), masters.sort(), "the presentation lists every master");
  for (const slide of parts.filter((name) => /^ppt\/slides\/[^/]+\.xml$/.test(name))) assert.equal(of(slide, "slideLayout").length, 1, `${slide} has its layout`);
  for (const layout of layouts) {
    const [master, ...more] = of(layout, "slideMaster");
    assert.equal(more.length, 0);
    assert.ok(of(master, "slideLayout").includes(layout), `${layout} and its master link to each other`);
  }
  for (const master of masters) assert.equal(of(master, "theme").length, 1, `${master} has its theme`);
}

test("every slide master, layout and other internal link in the file leads to a real part", async () => {
  await checkPackage((await makeDeck()).result.buffer);
  const single = await renderDocument({ format: "pptx", plan: validateDocumentPlan({ title: "One table", sections: [{ heading: "Numbers", body: "The numbers for each month are listed in the table below.", table: { columns: ["Month", "Count"], rows: Array.from({ length: 40 }, (_, row) => [`Month ${row + 1}`, String(row)]) } }] }) });
  await checkPackage(single.buffer);
});

test("requested speaker notes and distinct picture prompts are checked before making pictures", async () => {
  for (const change of [
    draft => delete draft.notes,
    draft => { draft.sections[1].notes = draft.sections[1].body; },
    draft => { draft.sections[1].figures[0].prompt = draft.sections[0].figures[0].prompt.toUpperCase(); },
  ]) {
    const bad = deck();
    change(bad);
    const log = {};
    await assert.rejects(makeDeck(bad, { log }), { code: "document-draft-invalid" });
    assert.equal(log.pictures.length, 0);
    assert.deepEqual(log.events, ["reserve", "cancel"]);
  }
  const missing = deck();
  delete missing.sections[2].notes;
  const fixed = await makeDeck([missing, deck()], { prompt: PROMPT.replace("five-slide ", "") });
  assert.match(fixed.calls.filter(call => !call.review)[1].input.retryFeedback, /speaker notes/);
  assert.equal(fixed.pictures.length, 2);
  assert.deepEqual(fixed.events, ["reserve", "finalize"]);
});

test("a deck without requested notes can still be delivered", async () => {
  const draft = deck();
  delete draft.notes;
  for (const instruction of ["no speaker notes", "don't include any speaker notes", "do not add presenter notes"]) {
    const { events } = await makeDeck(draft, { prompt: PROMPT.replace("speaker notes", instruction) });
    assert.deepEqual(events, ["reserve", "finalize"]);
  }
});

test("the file check follows slide order and notes relationships instead of counting loose parts", async () => {
  const { validateRenderedDocument } = await import("../src/generation/document-validate.js");
  const { result } = await makeDeck();
  for (const [part, pattern, replacement] of [
    ["ppt/presentation.xml", /<p:sldId\b[^>]+\/>/, ""],
    ["ppt/slides/_rels/slide2.xml.rels", "notesSlide2.xml", "notesSlide3.xml"],
    ["ppt/notesSlides/notesSlide1.xml", "COVER-NOTE", "WRONG"],
  ]) {
    const zip = await JSZip.loadAsync(result.buffer);
    const xml = await zip.file(part).async("string");
    assert.notEqual(xml.replace(pattern, replacement), xml);
    zip.file(part, xml.replace(pattern, replacement));
    const buffer = await zip.generateAsync({ type: "nodebuffer" });
    await assert.rejects(validateRenderedDocument({ format: "pptx", buffer, plan: result.plan, requireNotes: true }), { code: "document-validation-failed" });
  }
});

test("two identical pictures under different slide filenames cannot finalize a deck", async () => {
  const log = {};
  await assert.rejects(makeDeck(deck(), { repeatImage: true, log }), { code: "illustration-validation" });
  assert.equal(log.pictures.length, 2);
  assert.deepEqual(log.events, ["reserve", "cancel"]);
});
