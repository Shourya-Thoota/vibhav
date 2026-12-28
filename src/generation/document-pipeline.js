// One request, several tools: a document whose figures are made in the same turn and embedded in the file.
//
//   plan (document-plan.js)            outline first; its figures are known before any section is written
//     ├─ figures, alongside the writing:
//     │    chart / diagram              drawn here in code (document-figures.js): exact labels and numbers, no provider, no cost
//     │    existing                     an image already in this conversation, re-checked as the person's own before it is read
//     │    illustration                 the image model, one image allowance each (generation/service.js generateImage), with its own
//     │                                 deadline and one retry; refused when this conversation's images may not use the conversation
//     ├─ content check of the finished text and the figure prompts (chat/output-safety.js)
//     ├─ render (document-render.js)    the real image files embedded in PDF, Word, PowerPoint or HTML
//     └─ validate (document-validate.js) the file opens, holds its text, and every figure that was made is embedded
//
// Every illustration is stored as the person's own image (a "generated-image" attachment with a stable id) the moment it exists, so
// the document refers to durable files, never to a URL that expires, and the images stay in the library even if the document fails.
// A figure that could not be made is left out with a short note in its place (never a broken image) and the reply names it.
// The document's own reservation is settled once, after validation: refunded on any failure, finalized only for a delivered file.
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { config } from "../config.js";
import { checkGeneratedText, generatedTextRefusal } from "../chat/output-safety.js";
import { cancelUsageReservation, finalizeUsage, reserveDocumentGeneration } from "../usage/service.js";
import { uploadRoot } from "../uploads/service.js";
import { requestedPictures, requestedSlides, defaultCluster, biologyCluster, leafCluster } from "./illustrated-request.js";
import { validateDocumentPlan, buildDocumentPlan, DOCUMENT_FORMATS, figuresWithinLimits } from "./document-plan.js";
import { validateFigure, MAX_FIGURES_PER_DOCUMENT, IMAGE_FORMATS, OMITTED_REASONS, drawFigure, planFigures } from "./document-figures.js";
import { renderDocument } from "./document-render.js";
import { validateRenderedDocument } from "./document-validate.js";
import { artifactFilename, requestedFilename } from "./document-filename.js";
import { documentIntent, hasStudentAnswerLeak } from "./document-assessment.js";
import { redactForImagePrompt } from "./image-privacy.js";

const FIGURE_CONCURRENCY = 2;
const ILLUSTRATION_TIMEOUT_MS = 90_000;
const MAX_SOURCE_PIXELS = 2048;
const shownSections = (plan) => plan.sections.filter((section) => section.body || section.table || section.figures?.length);
// Stands in for every picture while a deck's slides are counted: where a figure goes does not depend on what it shows or its size.
const BLANK_PICTURE = { buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"), mimeType: "image/png", width: 16, height: 9 };

export { OMITTED_REASONS };

function createLimiter(max) {
  let active = 0;
  const waiting = [];
  const pump = () => {
    if (active >= max || !waiting.length) return;
    active += 1;
    const { task, resolve, reject } = waiting.shift();
    Promise.resolve().then(task).then(resolve, reject).finally(() => { active -= 1; pump(); });
  };
  return (task) => new Promise((resolve, reject) => { waiting.push({ task, resolve, reject }); pump(); });
}

// A figure is one picture whatever section it lands in, so a corrected draft that moves it reuses the picture already made.
const figureKey = (_sectionIndex, figure) => JSON.stringify(figure);

async function normalizedImage(buffer) {
  const image = sharp(buffer, { failOn: "error" }).rotate().resize({ width: MAX_SOURCE_PIXELS, height: MAX_SOURCE_PIXELS, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" });
  const { data, info } = await image.png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true });
  return { buffer: data, mimeType: "image/png", width: info.width, height: info.height };
}

/**
 * Runs one document request end to end. `deps` replaces any stage for tests; the defaults are the real ones.
 *   imagePolicy: { illustrations: boolean, reason?: keyof OMITTED_REASONS } — decided by the caller from the plan, the conversation's
 *     privacy tier and the account's image setting; when false, illustrations are left out (charts and diagrams still are drawn).
 *   availableImages: [{ ref, attachmentId, description }] — images of this conversation the caller has already found to be the
 *     person's own; a figure can only name one of these refs.
 *   audience / pictures: set by a multi-file request for each of its files (deliverables.js); otherwise read from requestText.
 *   onStage(stage, details): "planning" | "writing" {done,total} | "illustrating" {done,total} | "composing" | "validating".
 */
// Why pictures are off, and what the person can do about it. Never a guess: `detail` comes from documentImagePolicy.
export const IMAGES_OFF_DETAIL = Object.freeze({
  protected: "This conversation uses Vulcan, whose messages never go to the image model, so the pictures can't be made here. Start a new conversation with another model to include them, or ask for the document without pictures.",
  setting: "Pictures can't be made because \"Use this conversation for images\" is off in Settings → Personalization. Turn it on and ask again, or ask for the document without pictures.",
  unavailable: "The image model isn't available right now. Try again in a few minutes, or ask for the document without pictures.",
  unverified: "This conversation's privacy settings couldn't be checked, so no pictures were made. Try again in a moment.",
});

export async function runDocumentPipeline({
  userId, conversationId = null, format, prompt, history = [], sourceContext = "", requestText = prompt, reuseLastReply = true,
  requestId, signal, imagePolicy = { illustrations: false, reason: "images-off" }, availableImages = [], priorDocument = null, onStage = () => {}, skillGuidance = [],
  audience = null, pictures = null,
}, deps = {}) {
  const {
    reserve = reserveDocumentGeneration, finalize = finalizeUsage, cancel = cancelUsageReservation,
    buildPlan = buildDocumentPlan, render = renderDocument, validate = validateRenderedDocument,
    singleImageAttempt = false, makeIllustration = null, loadOwnedImage = null, storeIllustration = null, safetyCheck = defaultSafetyCheck,
    contentSafety = config.contentSafetyEnforcement,
  } = deps;
  if (!DOCUMENT_FORMATS.has(format)) throw Object.assign(new Error("Choose a supported document type."), { status: 400 });
  const withFigures = IMAGE_FORMATS.has(format);
  // A multi-file request (generation/deliverables.js) states each file's audience and picture count itself, so one request can make a
  // student packet with pictures and its separate key without the key re-reading the packet's wording.
  const required = pictures ?? requestedPictures(requestText);
  const slides = format === "pptx" ? requestedSlides(requestText) : null;
  const requireNotes = format === "pptx" && /\b(?:speaker|presenter)(?:'s)?\s+notes\b/i.test(requestText)
    && !/\b(?:without|no|omit|skip|remove|exclude|(?:do not|don['’]t)\s+(?:add|include|write|provide|generate))\s+(?:(?:the|any)\s+)?(?:speaker|presenter)(?:'s)?\s+notes\b/i.test(requestText);
  const intent = audience
    ? { ...documentIntent(requestText, priorDocument, sourceContext), audience, revision: false, target: null }
    : documentIntent(requestText, priorDocument, sourceContext);
  const previous = intent.revision || intent.audience === "teacher" ? priorDocument : null;
  const preserveImage = intent.revision && !intent.removeFigures && previous.sections.some(section => section.figures?.length);
  const explicitReuse = !intent.removeFigures && /\b(?:preserve|reuse|keep)\s+(?:the |my )?existing (?:picture|image|illustration|diagram)\b/i.test(requestText);
  // A source failure or rejected student draft must not spend an image allowance.
  const deferFigures = required || slides || requireNotes || preserveImage || explicitReuse || intent.audience || sourceContext.trim() || /\b(?:curriculum|uploaded|attached|source material)\b/i.test(requestText);
  function rejectDraft(message) {
    throw Object.assign(new Error(message + " No document was delivered."), {status:422, code:"document-draft-invalid"});
  }
  function wrongLength(count) {
    throw Object.assign(new Error(`The presentation could not be made with exactly ${slides} slides, counting the cover. Please try again. No document was delivered.`), {
      status: 422, code: "document-draft-invalid", rejection: "slide-count", rejectionCode: "slide-count",
      retryDetail: `It came to ${count} slides and must be exactly ${slides}: the title slide and ${slides - 1} more.`,
    });
  }
  function incomplete(reason) {
    const [status, message] = ({
      allowance: [403, "Your image allowance does not cover the requested illustrations. More are included when your plan renews, or you can ask for the document without pictures."],
      "images-off": [403, IMAGES_OFF_DETAIL[imagePolicy.detail] ?? IMAGES_OFF_DETAIL.unavailable],
      format: [400, "This format cannot embed images. Choose DOCX, PDF, PPTX or HTML."],
      policy: [422, "An illustration did not pass the safety check."],
      validation: [502, "The completed file failed document validation."],
      usage: [503, "Image allowance could not be verified."],
    })[reason] || [502, "The requested illustrations could not be generated or validated."];
    throw Object.assign(new Error(message + " No document was delivered."), { status, code: "illustration-" + reason });
  }
  if ((required || preserveImage || explicitReuse) && !withFigures) incomplete("format");
  if (required && (!imagePolicy.illustrations || !makeIllustration)) incomplete(imagePolicy.reason || "images-off");
  if (required && imagePolicy.remaining < required) incomplete("allowance");
  const reservation = await reserve(userId);
  const jobs = new Map();
  const illustrations = [];
  let figureDone = 0;
  let figureTotal = 0;
  const refs = new Map(availableImages.map((image) => [image.ref, image]));

  // Content rules apply to an illustration's prompt before it goes anywhere (the full text is checked again before the file is made).
  async function illustrationAllowed(figure) {
    if (!contentSafety) return true;
    const verdict = await safetyCheck(`${figure.prompt}\n${figure.caption}`, { userId, requestId });
    return verdict.ok;
  }

  async function makeFigure(figure) {
    if (figure.kind === "chart" || figure.kind === "diagram") return { asset: await drawFigure(figure) };
    if (figure.kind === "existing") {
      const known = refs.get(figure.ref);
      const record = known && loadOwnedImage ? await loadOwnedImage(known.attachmentId).catch(() => null) : null;
      if (!record) return { omitted: "missing" };
      return { asset: await normalizedImage(record.buffer), attachmentId: known.attachmentId };
    }
    if (!imagePolicy.illustrations || !makeIllustration) return { omitted: imagePolicy.reason || "images-off" };
    if (!(await illustrationAllowed(figure))) return { omitted: required ? "policy" : "failed" };
    // A successful generation has already settled its reservation. Never repeat it
    // because local decoding or saving the separate library copy failed.
    let generated;
    for (let attempt = 0; attempt < (singleImageAttempt ? 1 : 2); attempt += 1) {
      if (signal?.aborted) return { omitted: "failed" };
      try {
        const deadline = AbortSignal.timeout(ILLUSTRATION_TIMEOUT_MS);
        generated = await makeIllustration({ prompt: redactForImagePrompt(figure.prompt), signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
        break;
      } catch (error) {
        // The plan's image allowance or credits ran out (usage/service.js reserveGeneration): retrying cannot help, and nothing was charged.
        if ([402, 403, 429].includes(error?.status) || /quota|credits|blockade|plan-required/i.test(String(error?.code ?? ""))) return { omitted: "allowance" };
      }
    }
    if (!generated) return { omitted: "failed" };
    const asset = await normalizedImage(generated.buffer);
    if (!storeIllustration) return { asset };
    try {
      const stored = await storeIllustration({ buffer: generated.buffer, prompt: figure.prompt, caption: figure.caption });
      if (stored?.id) illustrations.push({ id: stored.id, caption: figure.caption });
      return { asset, attachmentId: stored?.id ?? null };
    } catch {
      // The document can still deliver the picture without a library reference.
      return { asset };
    }
  }

  // At most FIGURE_CONCURRENCY figures are made at once (charts and diagrams finish instantly; illustrations wait for the image model).
  const limit = createLimiter(FIGURE_CONCURRENCY);
  function startFigures(outline) {
    if (!withFigures) return;
    for (const [sectionIndex, figures] of figuresWithinLimits(outline.sections).entries()) {
      for (const figure of figures) {
        const key = figureKey(sectionIndex, figure);
        if (jobs.has(key)) continue;
        figureTotal += 1;
        jobs.set(key, limit(() => makeFigure(figure)).catch(() => ({ omitted: "failed" })).then((result) => {
          figureDone += 1;
          onStage("illustrating", { done: figureDone, total: figureTotal });
          return result;
        }));
      }
    }
  }

  // Requested pictures: at most the number asked for, and the ones the writer left out are added.
  function placeRequested(plan) {
    let count = 0;
    for (const section of plan.sections) {
      if (section.figures) section.figures = section.figures.filter(f => f.kind !== "illustration" || ++count <= required);
    }
    const missing = required - count;
    // On a slide deck a second figure, or one beside a table, takes a slide of its own: an added picture goes where there is room first.
    const roomy = format === "pptx" ? plan.sections.filter((section) => !section.figures?.length && !section.table) : [];
    const places = roomy.length ? roomy : plan.sections;
    for (let i = 0; i < missing; i++) {
      const section = places[i % places.length];
      (section.figures ??= []).push(validateFigure({ kind: "illustration", caption: section.heading,
        prompt: "Illustrate " + plan.title + ", " + section.heading + ". " + ["Overview.", "Detailed close-up.", "Side view.", "Wide view."][i] }));
    }
  }

  // The deck is rendered with blank pictures and its slides counted, so a draft of the wrong length is refused before a picture is paid for.
  async function checkLength(plan) {
    if (!slides && !requireNotes && !(format === "pptx" && required > 1)) return;
    if (format === "pptx" && required > 1) {
      const prompts = planFigures(plan).filter(({ figure }) => figure.kind === "illustration")
        .map(({ figure }) => redactForImagePrompt(figure.prompt).trim().replace(/\s+/g, " ").toLowerCase());
      if (new Set(prompts).size !== prompts.length) rejectDraft("Give each requested illustration a distinct scene and prompt.");
    }
    if (!slides && !requireNotes) return;
    const shown = (figure) => figure.kind === "existing" ? refs.has(figure.ref) : figure.kind !== "illustration" || (imagePolicy.illustrations && makeIllustration);
    const assets = new Map(planFigures(plan).filter(({ figure }) => shown(figure)).map(({ key }) => [key, BLANK_PICTURE]));
    const { pages } = await validate({ format, plan, buffer: (await render({ format, plan, assets })).buffer });
    if (slides && pages !== slides) wrongLength(pages);
    if (requireNotes) {
      const clean = value => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
      const cards = [{ heading: plan.title, body: plan.subtitle, notes: plan.notes }, ...plan.sections];
      if (pages !== cards.length || cards.some(({ heading, body, notes }) =>
        !clean(notes) || clean(notes) === clean(heading) || clean(notes) === clean(body))) {
        rejectDraft("Include original speaker notes for the cover and every slide. Keep each section on one slide.");
      }
    }
  }
  async function checkDraft(draft) {
    const plan = structuredClone(draft);
    if (required) placeRequested(plan);
    plan.sections = shownSections(plan);
    await checkLength(plan);
  }

  try {
    const useDefault = defaultCluster(requestText) && !sourceContext?.trim() && !skillGuidance.length && !availableImages.length;
    if (useDefault) onStage("planning");
    const brief = biologyCluster(requestText) ? "Use shared biology passages, diagrams and numerical data with related evidence questions, never a mind map." : "";
    const { plan, usage } = useDefault ? { plan: validateDocumentPlan(leafCluster()), usage: {} } : await buildPlan({
      prompt: prompt + (required ? "\nInclude " + required + " relevant illustration figures with distinct prompts. " + brief : "")
        + (slides ? `\nThe presentation must have exactly ${slides} slides: the title slide and ${slides - 1} more.` : ""),
      format, history, sourceContext, requestText, priorDocument: previous, intent, reuseLastReply: !required && reuseLastReply, requestId, signal, skillGuidance,
      availableImages: withFigures ? availableImages.map(({ ref, description }) => ({ ref, description })) : [],
    }, { onStage, onOutline: deferFigures ? () => {} : startFigures, ...((slides || requireNotes || (format === "pptx" && required > 1)) && !intent.revision ? { checkDraft } : {}) });
    if (intent.audience === "student" && (!plan.questions?.length || plan.audience !== "student" || hasStudentAnswerLeak(plan))) {
      rejectDraft("The student draft included answers or did not separate its questions from solutions.");
    }
    if (intent.audience === "teacher") {
      delete plan.kind;
      for (const section of plan.sections) delete section.figures;
    }
    if (intent.revision && (preserveImage || intent.removeFigures)) {
      // Only the owning document's persisted attachment IDs are eligible.
      // Ignore the writer's placement/ref decisions for inherited figures.
      for (const section of plan.sections) {
        section.figures = required ? section.figures?.filter(figure => figure.kind === "illustration") : undefined;
      }
      if (preserveImage) {
        let inherited = 0;
        for (const [index, section] of previous.sections.entries()) {
          const target = plan.sections.find(item => item.heading === section.heading) ?? plan.sections[Math.min(index, plan.sections.length - 1)];
          for (const old of section.figures ?? []) {
            if (old.kind === "chart" || old.kind === "diagram") {
              (target.figures ??= []).push(validateFigure(old));
              continue;
            }
            if (!old.attachmentId) rejectDraft("An existing illustration could not be located.");
            const ref = `image-${20 + inherited++}`;
            refs.set(ref, { attachmentId: old.attachmentId });
            (target.figures ??= []).push(validateFigure({ kind: "existing", ref, caption: old.caption, alt: old.alt }));
          }
        }
      }
    }
    if (required) {
      // Image calls have waited for the final plan.
      placeRequested(plan);
      if (planFigures(plan).length > MAX_FIGURES_PER_DOCUMENT) incomplete("layout");
    }
    // Formats that cannot carry images get none: no figure is made or charged for them.
    if (!withFigures) for (const section of plan.sections) delete section.figures;
    // Removing a figure above (over the requested count, or a file that shows none) can take the only thing a section without text had.
    plan.sections = shownSections(plan);
    const entries = planFigures(plan);
    await checkLength(plan);
    if (explicitReuse && !entries.some(entry => entry.figure.kind === "existing")) {
      rejectDraft("I couldn’t verify reuse of the existing image.");
    }
    const written = `${plan?.title || ""}\n${(plan?.sections || []).map((section) => `${section.heading || ""}\n${section.body || ""}`).join("\n")}`;
    if (/unable to access|could not (?:read|access)|wasn't able to (?:read|access)|was not read/i.test(written)) {
      throw Object.assign(new Error("The source was not read, so no file was created."), { status: 422, code: "source-not-read" });
    }
    // Content safety (src/chat/output-safety.js): the document's text, its captions and its figure prompts are judged before a file is
    // made, and never altered. A refusal is thrown like any other undelivered document, so its reservation is cancelled.
    if (contentSafety) {
      // Speaker notes are part of a presentation, though not of its slides.
      const spoken = format === "pptx" ? [plan.notes, ...plan.sections.map((section) => section.notes)] : [];
      const material = plan.sections.flatMap(section => [section.table?.caption, ...(section.table?.columns ?? []), ...(section.table?.rows ?? []).flat()]);
      const figureText = entries.flatMap(({ figure }) => [figure.caption, figure.prompt, figure.alt, ...(figure.diagram?.nodes ?? []), ...(figure.chart?.labels ?? [])]);
      const verdict = await safetyCheck([written, plan.subtitle, ...spoken, ...material, ...figureText].filter(Boolean).join("\n"), { userId, requestId });
      if (!verdict.ok) throw Object.assign(new Error(generatedTextRefusal(verdict.reason)), { status: 422, code: "content-policy" });
    }
    // Figures the outline did not announce (a conversion plan, or a writer that changed them) start now.
    if (withFigures && entries.length) {
      const known = entries.every(({ sectionIndex, figure }) => jobs.has(figureKey(sectionIndex, figure)));
      if (!known) startFigures(plan);
      if (figureDone < figureTotal) onStage("illustrating", { done: figureDone, total: figureTotal });
    }
    const assets = new Map();
    const omitted = new Map();
    for (const entry of entries) {
      const result = await (jobs.get(figureKey(entry.sectionIndex, entry.figure)) ?? Promise.resolve({ omitted: "failed" }));
      if (result?.asset) {
        assets.set(entry.key, result.asset);
        if (result.attachmentId) entry.figure.attachmentId = result.attachmentId;
      } else {
        if ((preserveImage || explicitReuse) && entry.figure.kind === "existing") rejectDraft("The existing image could not be loaded.");
        if (required && entry.figure.kind === "illustration") incomplete(result?.omitted || "failed");
        omitted.set(entry.key, result?.omitted ?? "failed");
      }
    }
    if (format === "pptx" && required > 1) {
      // PowerPoint stores identical bytes under different names. Check the
      // normalized images themselves, without retrying a completed image call.
      const pictures = entries.filter(entry => entry.figure.kind === "illustration")
        .map(entry => assets.get(entry.key).buffer);
      if (pictures.some((picture, i) => pictures.slice(0, i).some(other => picture.equals(other)))) incomplete("validation");
    }
    onStage("composing");
    const rendered = await render({ format, plan, assets, omitted });
    onStage("validating");
    const checked = await validate({ format, buffer: rendered.buffer, plan, requireNotes, figures: withFigures ? assets.size : 0 });
    if (slides && checked.pages !== slides) wrongLength(checked.pages);
    await finalize(reservation.id, usage);
    return {
      ...rendered,
      plan,
      reservation,
      validation: checked,
      illustrations,
      figures: {
        included: assets.size,
        omitted: entries.filter((entry) => omitted.has(entry.key)).map((entry) => ({ number: entry.number, caption: entry.figure.caption, reason: omitted.get(entry.key) })),
      },
      // One name rule for every format; an explicit name in the request wins, then the title, then the subject. No extra model call.
      filename: artifactFilename({ plan, prompt, extension: rendered.extension, requestedName: requestedFilename(requestText) ?? requestedFilename(prompt) }),
    };
  } catch (error) {
    await cancel(reservation.id, reservation.creditReservationId).catch(() => {});
    if (required && error.code === "document-validation-failed") incomplete("validation");
    throw error;
  }
}

async function defaultSafetyCheck(text, { userId, requestId }) {
  // Read here rather than through src/profile/preferences.js, which would load the session middleware (and the auth client) with this module.
  const [{ db }, { accountPreferences }, { eq }] = await Promise.all([import("../db/client.js"), import("../db/schema.js"), import("drizzle-orm")]);
  const [preferences] = await db.select({ matureContent: accountPreferences.matureContent }).from(accountPreferences).where(eq(accountPreferences.userId, userId)).limit(1).catch(() => []);
  return checkGeneratedText(text, { matureContent: preferences?.matureContent === true, userId, requestId });
}

/** Reads a stored image file of an attachment record (already verified as the person's own by the caller). */
export async function readStoredImage(record) {
  if (!record?.storedName || !/^image\//.test(record.mimeType ?? "")) return null;
  const file = path.join(uploadRoot, path.basename(record.storedName));
  return { buffer: await readFile(file), mimeType: record.mimeType };
}
