import { rejectTransientPersistence } from "../chat/transient-context.js";
import { redactForImagePrompt } from "./image-privacy.js";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/client.js";
import { attachments } from "../db/schema.js";
import { config } from "../config.js";
import { logUpstreamFailure } from "../chat/upstream-telemetry.js";
import { routeAllowed } from "../chat/route-inventory.js";
import { accessError } from "../../frontend/src/access-status.js";
import { uploadRoot, ensureUploadDirectories, removeFiles } from "../uploads/service.js";
import {
  cancelUsageReservation,
  finalizeUsage,
  recordShadowCostEvent,
  reserveDocumentGeneration,
  reserveImageGeneration,
} from "../usage/service.js";
import { buildDocumentPlan } from "./document-plan.js";
import { runDocumentPipeline } from "./document-pipeline.js";
import { renderDocument } from "./document-render.js";
import { IMAGE_MODELS, imageModelOpen, imageUserHash } from "./image-models.js";
import { noteArtifact } from "../chat/run-store.js";

export const IMAGE_CREDIT_COST = 3;

export const DOCUMENT_TYPE_DETAILS = {
  docx: { label: "Word document", extension: ".docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  pptx: { label: "PowerPoint presentation", extension: ".pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  pdf: { label: "PDF", extension: ".pdf", mimeType: "application/pdf" },
  md: { label: "Markdown file", extension: ".md", mimeType: "text/markdown" },
  txt: { label: "text file", extension: ".txt", mimeType: "text/plain" },
  csv: { label: "CSV spreadsheet", extension: ".csv", mimeType: "text/csv" },
  json: { label: "JSON file", extension: ".json", mimeType: "application/json" },
  html: { label: "HTML file", extension: ".html", mimeType: "text/html" },
};

export function documentLabel(format) {
  return DOCUMENT_TYPE_DETAILS[format]?.label ?? "file";
}

export const IMAGE_ASPECT_RATIOS = {
  square: "1:1",
  portrait: "9:16",
  landscape: "16:9",
};

// The Image page's style presets, written as art direction rather than a
// bare word: "watercolor" alone gets a generic wash, while the medium's
// actual traits (paper, edges, light) get a believable one. A style string
// that is not a preset id still works and is used as written.
export const IMAGE_STYLES = {
  photo: "a natural photograph with true-to-life color, soft natural light, realistic textures and a shallow depth of field",
  cinematic: "a cinematic film still with motivated dramatic lighting, wide framing, a rich color grade and atmospheric depth",
  illustration: "a polished editorial illustration with confident shapes, clean linework and a harmonious limited palette",
  watercolor: "a watercolor painting with soft layered washes, visible paper grain and gently bleeding edges",
  "3d": "a finely crafted 3D render with physically based materials, soft global illumination and subtle ambient occlusion",
  anime: "anime key art with clean cel shading, expressive faces and vivid but balanced color",
  "line-art": "minimal line art in precise, even ink strokes on a plain background with generous negative space",
  "pixel-art": "detailed pixel art with crisp square pixels, a limited palette and no smoothing or blur",
};

// Applied to every generation, from the Image page and from chat. It names
// the failure modes image models fall into most (muddled focus, broken hands
// and perspective, stray lettering) instead of stacking vague praise words.
// It is prompt text only: the image endpoint takes no extra parameters.
const IMAGE_CRAFT_BRIEF = "Render it with fine detail, one clear focal point, a balanced composition, and natural proportions, well-formed hands and coherent perspective. No watermark, signature, frame or border.";
const ASKS_FOR_TEXT = /\b(text|words?|titled?|caption|lettering|typography|typographic|logo|wordmark|poster|labels?|labell?ed|vocab|vocabulary|sign(?:age)?|quote|headline|banner|says|reads|written)\b/i;

// `context` is what an image request points back at in its conversation
// (see image-handoff.js); only the request itself decides whether the image
// may carry text.
// `textRequest` is what the user asked for when `prompt` is a rewrite of it;
// either one asking for words lets the image carry them.
// The longest prompt sent to the image model (2026-11-29). Over it, the conversation context is cut first, then the request.
export const MAX_IMAGE_PROMPT_CHARS = 2400;
const clip = (text, limit) => {
  if (text.length <= limit) return text;
  const cut = text.slice(0, Math.max(0, limit));
  const space = cut.lastIndexOf(" ");
  return (space > limit * 0.6 ? cut.slice(0, space) : cut).trim();
};

export function composeImagePrompt(prompt, style = "", { context = "", textRequest = "", visual = "" } = {}) {
  const key = String(style ?? "").trim().toLowerCase();
  const direction = IMAGE_STYLES[key] ?? (key ? `${String(style).trim()} style` : "");
  // The fixed parts (style, craft brief, the no-text line) always fit; the request and the conversation share what is left.
  const fixed = visual.length + (direction ? direction.length + 10 : 0) + IMAGE_CRAFT_BRIEF.length + 60;
  const subject = clip(String(prompt ?? "").trim().replace(/[\s.]+$/, ""), Math.min(1500, MAX_IMAGE_PROMPT_CHARS - fixed));
  // What came from the conversation is redacted again here, the last step before the image model (image-privacy.js).
  const room = MAX_IMAGE_PROMPT_CHARS - fixed - subject.length - 70;
  const reference = clip(redactForImagePrompt(String(context ?? "").trim()).replace(/[\s.]+$/, ""), Math.max(0, room));
  return [
    `${subject}.`,
    visual,
    reference ? `The request refers to this, from the conversation just before it: ${reference}.` : "",
    direction ? `Style: ${direction}.` : "",
    IMAGE_CRAFT_BRIEF,
    ASKS_FOR_TEXT.test(subject) || ASKS_FOR_TEXT.test(String(textRequest ?? "")) ? "" : "Do not add any text, letters or numbers to the image.",
  ].filter(Boolean).join(" ");
}

function imageUnavailableError() {
  return accessError("service", { feature: "Image generation", code: "service-unavailable" });
}

export const IMAGE_CONTENT_BLOCKED_MESSAGE = "This image request was blocked by the image provider's content filter. Try describing it differently.";

// Not an access error: those are announced as "Temporarily unavailable" with a Try again button, and sending the same words again is
// refused again. The status stays the 503 every image failure has.
function imageContentBlockedError() {
  return Object.assign(new Error(IMAGE_CONTENT_BLOCKED_MESSAGE), { status: 503, code: "image-content-blocked" });
}

// A moderation refusal names itself in the provider's error (Azure MAI: "Azure MAI blocked this request through content
// moderation."). Only a 400 whose error says so counts; every other upstream failure keeps the generic message.
export function isModerationRefusal(status, record) {
  if (status !== 400) return false;
  const detail = [record?.error?.message, record?.error?.raw, record?.error?.code].filter(Boolean).join(" ");
  return /moderation|content (?:filter|policy)|blocked this request/i.test(detail);
}

// `preparePrompt`, when given, turns `prompt` into the one actually sent. It
// runs only once the plan check has passed, so a request the plan refuses
// does no work first, and anything it throws refunds the reservation.
export async function generateImage(
  { userId, prompt, userPrompt, aspectRatio, size, referenceImage, referenceImages, preparePrompt, imageModel = IMAGE_MODELS.prism, signal },
  {
    reserve = reserveImageGeneration,
    finalize = finalizeUsage,
    cancel = cancelUsageReservation,
    fetchImpl = fetch,
    apiKey = config.providerKeys.paid,
  } = {},
) {
  const baseUrl = config.providerBaseUrls.paid;
  // The model chosen when Generate was pressed (image-models.js): its own engine and route, never another model's.
  const engine = imageModel.engine();
  if (!apiKey || !baseUrl || !engine || !imageModelOpen(imageModel)) throw imageUnavailableError();
  // Source images go to the model as images, never as a description of them. A request with more than this model takes is refused, not
  // trimmed: dropping a source would silently change what the edit is based on.
  const references = (Array.isArray(referenceImages) ? referenceImages : referenceImage ? [referenceImage] : []).filter((item) => item?.buffer && item?.mimeType);
  if (references.length > (imageModel.maxReferences ?? 1)) {
    throw Object.assign(new Error(`${imageModel.name} can use at most ${imageModel.maxReferences ?? 1} source image${(imageModel.maxReferences ?? 1) === 1 ? "" : "s"} at once.`), { status: 422, code: "image-too-many-references" });
  }
  const reservation = await reserve(userId);
  // Which step failed, for the log below: every failure reaches the person as the same "temporarily unavailable", so without this a
  // refused request, a dropped connection and an empty response look alike.
  let step = "prepare";
  try {
    const selectedAspectRatio = IMAGE_ASPECT_RATIOS[aspectRatio] ?? IMAGE_ASPECT_RATIOS.square;
    const userHash = imageModel.sendsUserId ? imageUserHash(imageModel.id, userId) : null;
    const sentPrompt = preparePrompt ? await preparePrompt(prompt) : prompt;
    // The person's own words, before anything this code added around them (style direction, the craft brief, conversation
    // context, web snippets, edit scaffolding, brand direction). With preparePrompt the argument itself is the request as
    // asked; otherwise the caller names it (userPrompt), and without either there is no bare form to fall back to.
    const barePrompt = clip(String(userPrompt ?? (preparePrompt ? prompt : "") ?? "").trim(), MAX_IMAGE_PROMPT_CHARS);
    const hasAdditions = Boolean(barePrompt) && String(sentPrompt ?? "").trim() !== barePrompt;
    const send = (promptText) => fetchImpl(`${baseUrl}/images`, {
      method: "POST",
      ...(signal ? { signal } : {}),
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "HTTP-Referer": "https://vibhavgpt.com", "X-Title": "VibhavGPT" },
      body: JSON.stringify({
        model: engine,
        ...(imageModel.providerRouting ? { provider: { ...imageModel.providerRouting } } : {}),
        ...(userHash ? { user: userHash } : {}),
        prompt: promptText,
        n: 1,
        aspect_ratio: selectedAspectRatio,
        output_format: "png",
        ...(typeof size === "string" && /^\d{3,4}x\d{3,4}$/.test(size) ? { size } : {}),
        ...(references.length ? {
          input_references: references.map((item) => ({
            type: "image_url",
            image_url: { url: `data:${item.mimeType};base64,${item.buffer.toString("base64")}` },
          })),
        } : {}),
      }),
    });
    step = "request";
    let request = { model: engine, prompt: sentPrompt };
    let response = await send(sentPrompt);
    if (!response.ok) {
      step = "refused";
      const record = await logUpstreamFailure({ route: "image_generation", model: engine, response, anyStatus: true, requestBody: { messages: [{ content: String(sentPrompt ?? "") }] } });
      if (!isModerationRefusal(response.status, record)) throw imageUnavailableError();
      // A refusal of a request that carried only the person's own words is final: never rewrite or disguise what they asked
      // for. A refusal of a request we added text to gets exactly one retry with their words alone, on this same reservation,
      // so a successful retry is charged once and a failed one is refunded once, exactly as a single attempt today.
      if (!hasAdditions) throw imageContentBlockedError();
      console.warn(JSON.stringify({ event: "image_generation_retry_bare", model: engine }));
      request = { model: engine, prompt: barePrompt };
      response = await send(barePrompt);
      if (!response.ok) {
        const retryRecord = await logUpstreamFailure({ route: "image_generation", model: engine, response, anyStatus: true, requestBody: { messages: [{ content: barePrompt }] } });
        throw isModerationRefusal(response.status, retryRecord) ? imageContentBlockedError() : imageUnavailableError();
      }
    }
    step = "response";
    const payload = await response.json().catch(() => ({}));
    const encoded = payload?.data?.[0]?.b64_json;
    if (!encoded) {
      console.warn(JSON.stringify({ event: "image_generation_failed", step, model: engine, reason: "no-image-data", fields: Object.keys(payload?.data?.[0] ?? payload ?? {}).slice(0, 8) }));
      step = "logged";
      throw imageUnavailableError();
    }
    step = "finalize";
    const delivered = Buffer.from(encoded, "base64");
    const usage = payload?.usage || {};
    await finalize(reservation.id, { prompt_tokens: Number(usage.prompt_tokens) || 0, completion_tokens: Number(usage.completion_tokens) || 0, cost: usage.cost });
    void recordShadowCostEvent({
      userId,
      requestId: randomUUID(),
      attemptNumber: 1,
      operation: "image_generation",
      modality: "image",
      modelKey: engine || "__image__",
      modelIdentifier: engine,
      provider: "paid",
      costUsd: usage.cost,
      metadata: {
        reservationId: reservation.id,
        aspectRatio: selectedAspectRatio,
        size: typeof size === "string" ? size : undefined,
        imageModel: engine,
      },
    }).catch(() => {});
    return { buffer: delivered, cost: usage.cost ?? null, reservation, referenceApplied: references.length > 0, referenceCount: references.length };
  } catch (error) {
    // The refusal itself was logged above with its status and the provider's error; any other failure is logged here by step and type
    // only (never the prompt, the key or the error text, which can quote either).
    if (step !== "refused" && step !== "logged") {
      console.warn(JSON.stringify({ event: "image_generation_failed", step, model: engine, errorType: error?.name ?? "Error",
        code: typeof error?.code === "string" ? error.code : null, cause: typeof error?.cause?.code === "string" ? error.cause.code : null, aborted: Boolean(signal?.aborted) }));
    }
    await cancel(reservation.id, reservation.creditReservationId).catch(() => {});
    // A moderation refusal keeps its own message and code, so the person is told to describe it differently instead of
    // "temporarily unavailable". The reservation above was already refunded, exactly as for any failed generation.
    if (error?.code === "image-content-blocked") throw error;
    throw imageUnavailableError();
  }
}

// Rendering lives in document-render.js (every format, with embedded figures and tables); it is re-exported here for existing callers.
export { renderDocument };

// One document request: plan, figures, content check, render, validate, settle (document-pipeline.js). `deps` replaces stages in tests.
// `imagePolicy`, `availableImages` and `onStage` come from the caller; without them a document has charts and diagrams but no
// illustrations, exactly as a caller that never asked for pictures expects.
export async function generateDocument({ userId, conversationId = null, format, prompt, history = [], sourceContext = "", requestText = prompt, reuseLastReply = true, requestId, signal, imagePolicy, availableImages = [], priorDocument = null, onStage, skillGuidance = [], audience = null, pictures = null }, {
  reserve = reserveDocumentGeneration, finalize = finalizeUsage, cancel = cancelUsageReservation,
  buildPlan = buildDocumentPlan, render = renderDocument, validate, makeIllustration, loadOwnedImage, storeIllustration, safetyCheck, singleImageAttempt = false,
} = {}) {
  return runDocumentPipeline(
    { userId, conversationId, format, prompt, history, sourceContext, requestText, reuseLastReply, requestId, signal, imagePolicy, availableImages, priorDocument, onStage, skillGuidance, audience, pictures },
    { reserve, finalize, cancel, buildPlan, render, ...(validate ? { validate } : {}), makeIllustration, loadOwnedImage, storeIllustration, singleImageAttempt, ...(safetyCheck ? { safetyCheck } : {}) },
  );
}

// A document that was made but could not be saved or stored was never delivered, so its purchased credit goes back. An included document
// has no debit (creditReservationId is null) and nothing happens. Safe to call more than once: the refund is one row per reservation.
// The usage row is kept (confirmedZeroUsage: false): the provider was used, and past the included number the row no longer matters.
export async function releaseDocumentCharge(reservation, cancel = cancelUsageReservation) {
  if (!reservation?.creditReservationId) return;
  await cancel(reservation.id, reservation.creditReservationId, db, { confirmedZeroUsage: false });
}

// Files made for a reply that was cancelled or never saved: removed with their stored bytes, so nothing is left that no reply points to.
// Owner-scoped, and only generated files that no message holds yet.
export async function discardGeneratedFiles(userId, ids) {
  for (const id of ids) {
    const [row] = await db.delete(attachments)
      .where(and(eq(attachments.id, id), eq(attachments.userId, userId), eq(attachments.kind, "generated-file"), isNull(attachments.messageId)))
      .returning({ id: attachments.id, storedName: attachments.storedName });
    if (row) await removeFiles([row]).catch(() => {});
  }
}

export async function createStoredAttachment(options) {
  rejectTransientPersistence();
  try {
    return await persistAttachment(options);
  } catch (error) {
    if (["empty-artifact", "invalid-image-output"].includes(error.code)) throw error;
    throw Object.assign(new Error("The generated file could not be stored and verified. No file was attached."), {status:503, code:"artifact-storage-failed"});
  }
}

async function persistAttachment({ userId, conversationId, originalName, mimeType, kind, buffer, prompt = null, parentAttachmentId = null, generationMeta = {} }) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw Object.assign(new Error("The provider returned an empty file."), {status:502, code:"empty-artifact"});
  if (kind === "generated-image") {
    try {
      const sharp = (await import("sharp")).default;
      const image = sharp(buffer, {failOn:"warning",limitInputPixels:4096*4096});
      const {format,width,height} = await image.metadata();
      if (mimeType !== "image/" + format || !width || !height) throw new Error("Wrong image type");
      await image.stats();
    } catch {
      throw Object.assign(new Error("The image provider returned an unreadable image. No image was attached."), {status:502,code:"invalid-image-output"});
    }
  }
  await ensureUploadDirectories();
  const storedName = `${randomUUID()}${path.extname(originalName)}`;
  await writeFile(path.join(uploadRoot, storedName), buffer, { flag: "wx" });
  try {
    if (!(await readFile(path.join(uploadRoot, storedName))).equals(buffer)) throw new Error("Stored file verification failed.");
    const [record] = await db.insert(attachments).values({ userId, conversationId, originalName, storedName, mimeType, kind, sizeBytes: buffer.byteLength, extractionStatus: "ready", prompt, parentAttachmentId, generationMeta }).returning();
    // Inside a streamed reply, the file is recorded against its run: kept and linked to the reply even if the run is interrupted.
    noteArtifact(record);
    return record;
  } catch (error) {
    await import("node:fs/promises").then(({ rm }) => rm(path.join(uploadRoot, storedName), { force: true }));
    throw error;
  }
}

export async function getOwnedAttachment(userId, id) {
  const [record] = await db.select().from(attachments).where(and(eq(attachments.id, id), eq(attachments.userId, userId))).limit(1);
  return record ?? null;
}
