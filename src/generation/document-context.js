import { and, desc, eq, inArray, isNotNull, like } from "drizzle-orm";
import { db } from "../db/client.js";
import { attachments } from "../db/schema.js";
import { hasHistoricalVesperUse } from "../chat/repository.js";
import { normalizeModelKey } from "../chat/model-keys.js";
import { loadPreferences } from "../profile/preferences.js";
import { getCurrentUsage } from "../usage/service.js";
import { IMAGE_MODELS, imageModelOpen } from "./image-models.js";
import { authorizeImageGeneration } from "./image-engine.js";
import { IMAGE_FORMATS } from "./document-figures.js";
import { illustrationPolicy } from "./illustrated-request.js";
import { brandForImage, brandedImage } from "./brand-image.js";
import { composeImagePrompt, createStoredAttachment, generateImage, getOwnedAttachment } from "./service.js";
import { readStoredImage } from "./document-pipeline.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// The images of this conversation a document may place ("put that image in my report"), oldest first as image-1, image-2, ...: the
// person's own generated and uploaded images only, read with both the owner and the conversation in the query. The writer sees each
// one's ref and its prompt or name, never its pixels; a figure that names a ref is read again, as the person's own, before use.
export async function conversationImagesFor(userId, conversationId, requestedIds = [], dbClient = db) {
  const attachmentIds = requestedIds.filter((id) => typeof id === "string" && UUID_PATTERN.test(id));
  const rows = [];
  if (conversationId) {
    rows.push(...await dbClient.select({ id: attachments.id, prompt: attachments.prompt, originalName: attachments.originalName, displayName: attachments.displayName, conversationId: attachments.conversationId })
      .from(attachments)
      .where(and(eq(attachments.userId, userId), eq(attachments.conversationId, conversationId), isNotNull(attachments.messageId), like(attachments.mimeType, "image/%")))
      .orderBy(desc(attachments.createdAt), desc(attachments.id))
      .limit(12));
    rows.reverse();
  }
  if (attachmentIds.length) {
    const uploaded = await dbClient.select({ id: attachments.id, prompt: attachments.prompt, originalName: attachments.originalName, displayName: attachments.displayName, conversationId: attachments.conversationId })
      .from(attachments)
      .where(and(eq(attachments.userId, userId), inArray(attachments.id, attachmentIds), like(attachments.mimeType, "image/%")));
    for (const row of uploaded) if (!rows.some((existing) => existing.id === row.id)) rows.push(row);
  }
  return rows.slice(-12).map((row, index) => ({
    ref: `image-${index + 1}`,
    attachmentId: row.id,
    description: String(row.prompt || row.displayName || row.originalName || "image").slice(0, 300),
  }));
}

// Whether a document in this conversation may have illustrations made by the image model, and if not, why (OMITTED_REASONS). Charts and
// diagrams are drawn on the server and need none of this. Every gate the image shortcut applies is applied here too:
//   a Vulcan conversation's content never goes to the image model; the account's "Use this conversation for images" switch is honoured
//   (the illustration prompts are written from the conversation); the plan's image allowance is checked now and again for each image
//   (generateImage reserves one allowance per illustration); and the image model must be open.
export async function documentImagePolicy({ userId, conversationId, modelKey, format }) {
  // `reason` stays "images-off" for every way pictures are off (the code callers and saved figure notes know); `detail` says which, so the
  // reply can name the cause and what to do about it (IMAGES_OFF_DETAIL in document-pipeline.js).
  const off = (detail) => ({ illustrations: false, reason: "images-off", detail });
  if (!IMAGE_FORMATS.has(format)) return off("format");
  let isProtected = normalizeModelKey(modelKey) === "vesper";
  let lookupFailed = false;
  if (!isProtected && conversationId) isProtected = await hasHistoricalVesperUse(userId, conversationId).catch(() => { lookupFailed = true; return true; });
  if (isProtected) return off(lookupFailed ? "unverified" : "protected");
  const useContext = await loadPreferences(userId).then((row) => row?.imageContext !== false, () => null);
  if (useContext === null) return off("unverified");
  if (!useContext) return off("setting");
  if (!imageModelOpen(IMAGE_MODELS.prism)) return off("unavailable");
  const usage = await getCurrentUsage(userId).catch(() => null);
  return illustrationPolicy({ modelKey: normalizeModelKey(modelKey), privateHistory: isProtected, contextEnabled: useContext,
    providerOpen: imageModelOpen(IMAGE_MODELS.prism),
    allowance: usage && authorizeImageGeneration(usage.tier, usage.imageGenerationsThisPeriod ?? 0) });
}

export async function revisionContext({userId, conversationId, requestText, sourceContext = ""}) {
  let prior = null;
  if (conversationId && /\b(?:revis(?:e|ed|ion)|edit|update|modify|correct|fix|change|remove|replace|add|shorten|expand|make|answer key|teacher key|teacher copy|marking guide)\b/i.test(requestText)) {
    const rows = await db.select({ meta: attachments.generationMeta }).from(attachments)
      .where(and(eq(attachments.userId, userId), eq(attachments.conversationId, conversationId),
        eq(attachments.kind, "generated-file"), isNotNull(attachments.messageId)))
      .orderBy(desc(attachments.createdAt), desc(attachments.id)).limit(12);
    prior = rows.map(row => row.meta?.documentPlan).find(plan => plan?.sections?.length && plan.audience !== "teacher") ?? null;
  }
  if (prior && sourceContext.length + JSON.stringify(prior).length > 60000) {
    throw Object.assign(new Error("The previous document and sources are too long to revise together. Please select a shorter section."), {status:422, code:"document-context-limit"});
  }
  return { sourceContext, priorDocument: prior };
}

export function documentFigureHandlers({ userId, conversationId, attachmentIds = [], requestText, style = "", singleImageAttempt = false }) {
  return {
    singleImageAttempt,
    // Each illustration is one image generation on the person's own allowance, made as on the Image page (composeImagePrompt adds the
    // craft brief and redacts again), with the document's deadline.
    makeIllustration: ({ prompt: figurePrompt, signal: figureSignal }) => brandedImage(generateImage, { userId, prompt: figurePrompt, aspectRatio: "landscape", preparePrompt: async (request) => composeImagePrompt(request, style), signal: figureSignal }, brandForImage(figurePrompt, requestText)),
    // Stored the moment it exists, as the person's own image with a stable id; linked to the reply once it is saved.
    storeIllustration: ({ buffer, prompt: figurePrompt, caption }) => createStoredAttachment({ userId, conversationId, originalName: "vibhavgpt-figure.png", mimeType: "image/png", kind: "generated-image", buffer, prompt: figurePrompt, generationMeta: { source: "document", caption: caption || null } }),
    // Read again as the person's own, and only from this conversation or this message's uploads.
    loadOwnedImage: async (attachmentId) => {
      const record = await getOwnedAttachment(userId, attachmentId);
      if (!record || (!(conversationId && record.conversationId === conversationId) && !attachmentIds.includes(record.id))) return null;
      return readStoredImage(record);
    },
  };
}
