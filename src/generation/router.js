import { documentImagePolicy, conversationImagesFor, documentFigureHandlers, revisionContext } from "./document-context.js";
import { requestedPictures } from "./illustrated-request.js";
import { IMAGE_FORMATS } from "./document-figures.js";
import { normalizeModelKey } from "../chat/model-keys.js";
import { brandForImage, brandedImage } from "./brand-image.js";
import { researchArtifact, researchContext } from "../search/artifacts.js";
import { canonicalModelKey } from "../../frontend/src/token-quotas.js";
import { loadAvatar } from "../avatars/avatars.js";
import { sendStoredFile } from "../library/delivery.js";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import path from "node:path";
import { and, asc, eq, or, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { attachments } from "../db/schema.js";
import { config } from "../config.js";
import { requireSession } from "../middleware/require-session.js";
import { generateDocument, releaseDocumentCharge, generateImage, createStoredAttachment, getOwnedAttachment, documentLabel, IMAGE_ASPECT_RATIOS, composeImagePrompt } from "./service.js";
import { imageAttachmentView } from "./image-library.js";
import { createImageLibraryRouter } from "./image-library-router.js";
import { saveExchange, addAssistantReply, loadConversation, hasHistoricalVesperUse } from "../chat/repository.js";
import { uploadRoot, findConversationDocuments, attachmentContext } from "../uploads/service.js";
import { readFile } from "node:fs/promises";
import { getCurrentUsage } from "../usage/service.js";
import { authorizeImageGeneration } from "./image-engine.js";
import { accessError, accessPayload } from "../../frontend/src/access-status.js";
import { ImageModelError, availableImageModels, resolveImageModel } from "./image-models.js";

export const GENERATION_RATE_LIMIT = Object.freeze({ windowMs: 60 * 1000, limit: 30 });

const generationLimiter = rateLimit({
  windowMs: GENERATION_RATE_LIMIT.windowMs,
  limit: GENERATION_RATE_LIMIT.limit,
  skip: (req) => req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS",
  keyGenerator: (req) => `generation:${req.authSession.user.id}`,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Please wait a moment before creating another file.", code: "rate_limited" },
});

export const generationRouter = Router();
generationRouter.use(requireSession);
generationRouter.use(generationLimiter);
generationRouter.use(createImageLibraryRouter(db));

// The image models the person can choose now (image-models.js). A model that is off (Aura, until approved) is not listed.
generationRouter.get("/image-models", (_req, res) => {
  res.set("Cache-Control", "private, no-store");
  res.json({ models: availableImageModels() });
});

function baseUrl(req) {
  return config.clientOrigins.includes(req.headers.origin) ? req.headers.origin : config.clientOrigins[0];
}

function generationFailure(error, res, next) {
  if (error?.code?.startsWith?.("illustration-") || ["document-context-limit", "document-draft-invalid", "source-not-read", "brand-asset-missing", "artifact-link-failed", "empty-artifact", "invalid-image-output", "image-edit-failed", "image-content-blocked", "artifact-storage-failed"].includes(error?.code)) {
    return res.status(error.status || 502).json({error:error.message, code:error.code});
  }
  return next(error);
}

generationRouter.post("/document", async (req, res, next) => {
  try {
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    const format = String(req.body?.format || "md").toLowerCase();
    if (!prompt || prompt.length > 20_000) return res.status(400).json({ error: "Describe the document you want to create." });
    const userId = req.authSession.user.id;
    const conversationId = req.body?.conversationId || null;
    if (conversationId && (typeof conversationId !== "string" || !/^[0-9a-f-]{36}$/i.test(conversationId))) return res.status(400).json({ error: "Invalid conversation." });
    const existing = conversationId ? await loadConversation(userId, conversationId) : null;
    if (conversationId && !existing) return res.status(404).json({ error: "Conversation not found." });
    const modelKey = normalizeModelKey(req.body?.model || "lumen");
    const protectedChat = modelKey === "vesper" || Boolean(conversationId &&
      await hasHistoricalVesperUse(userId, conversationId).catch(() => true));
    const documents = await findConversationDocuments(userId, conversationId);
    // Only explicit user requests can authorize an image debit on this route.
    // A supplied plan, policy or figure list is never authoritative.
    const imagePolicy = !protectedChat && requestedPictures(prompt)
      ? await documentImagePolicy({ userId, conversationId, modelKey, format })
      : { illustrations: false, reason: "images-off" };
    const availableImages = conversationId && IMAGE_FORMATS.has(format)
      ? await conversationImagesFor(userId, conversationId) : [];
    const evidence = await researchArtifact(prompt, { userId, conversationId, explicit: req.body?.webSearch === true, automatic: true, protectedChat });
    const { sourceContext, priorDocument } = await revisionContext({
      userId, conversationId, requestText: prompt,
      sourceContext: researchContext(evidence.context, attachmentContext(documents)),
    });
    const rendered = await generateDocument({
      userId, conversationId, format, prompt, history: existing?.history ?? [],
      reuseLastReply: !evidence.sources.length, sourceContext, imagePolicy, availableImages, priorDocument,
    }, documentFigureHandlers({ userId, conversationId, requestText: prompt, singleImageAttempt: true }));
    // Past the included number this document took a purchased credit; if saving or storing it fails it was never delivered, so give it back.
    try {
      const label = documentLabel(format);
      const figures = await Promise.all((rendered.illustrations ?? []).map(item => getOwnedAttachment(userId, item.id)));
      const attachment = await createStoredAttachment({
        userId, conversationId, originalName: rendered.filename, mimeType: rendered.mimeType,
        kind: "generated-file", buffer: rendered.buffer,
        generationMeta: {
          source: "document", format, version: 1, documentPlan: rendered.plan,
          figureAttachmentIds: figures.map(file => file.id), validation: rendered.validation ?? null,
        },
      });
      const saved = await saveExchange({
        outputs: [attachment, ...figures], sources: evidence.sources, userId, conversationId,
        modelKey: canonicalModelKey(modelKey), userContent: prompt, reply: `I created your ${label}.`, replyModel: null,
      });
      return res.status(201).json({
        sources: evidence.sources, conversationId: saved.conversationId, message: saved.messages[1],
        figures: rendered.figures,
        attachment: { id: attachment.id, name: attachment.originalName, mimeType: attachment.mimeType,
          kind: attachment.kind, sizeBytes: attachment.sizeBytes, downloadUrl: `/api/generation/${attachment.id}/download` },
        baseUrl: baseUrl(req),
      });
    } catch (deliveryError) {
      await releaseDocumentCharge(rendered.reservation).catch(() => {});
      throw deliveryError;
    }
  } catch (error) { return generationFailure(error, res, next); }
});

const MAX_VARIATIONS = 4;

generationRouter.post("/image", async (req, res, next) => {
  try {
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt || prompt.length > 8_000) return res.status(400).json({ error: "Describe the image you want to create." });
    if (!config.providerKeys.paid) return res.status(503).json({ error: "Image generation is temporarily unavailable. Please try again shortly." });
    const userId = req.authSession.user.id;
    const usage = await getCurrentUsage(userId);
    const authResult = authorizeImageGeneration(usage.tier, usage.imageGenerationsThisPeriod ?? 0);
    if (!authResult.authorized) {
      return res.status(authResult.error?.status || 403).json({
        error: authResult.error.message,
        code: authResult.error.code,
        status: authResult.error.status,
      });
    }
    // Free's two weekly images are one plain image each: no custom size, no several-at-once, and no reference photo. That keeps a Free
    // account on the one image route every plan uses, with no premium option and no way to spend the week in a single request.
    const isFree = usage.tier === "free";
    if (isFree && (req.body?.referenceAttachmentId || req.body?.referenceAvatarId)) {
      const error = accessError("plan", { feature: "Reference photos", requiredPlan: "Plus or Pro" });
      return res.status(error.status).json(accessPayload(error));
    }
    // The model, as chosen when Generate was pressed: an unknown or unavailable model is refused, never swapped for another.
    let imageModel;
    try { imageModel = resolveImageModel(req.body?.imageModel); }
    catch (error) {
      if (error instanceof ImageModelError) return res.status(error.status).json({ error: error.message, code: error.code });
      throw error;
    }
    const aspectRatio = Object.hasOwn(IMAGE_ASPECT_RATIOS, req.body?.aspectRatio) ? req.body.aspectRatio : "square";
    const size = !isFree && typeof req.body?.size === "string" && /^\d{3,4}x\d{3,4}$/.test(req.body.size) ? req.body.size : undefined;
    const style = typeof req.body?.style === "string" ? req.body.style.trim().slice(0, 120) : "";
    const variations = isFree ? 1 : Math.min(MAX_VARIATIONS, Math.max(1, Number.parseInt(req.body?.variations, 10) || 1));
    const parentAttachmentId = typeof req.body?.parentAttachmentId === "string" ? req.body.parentAttachmentId : null;
    const referenceAttachmentId = typeof req.body?.referenceAttachmentId === "string" ? req.body.referenceAttachmentId : null;

    const referenceAvatarId = typeof req.body?.referenceAvatarId === "string" ? req.body.referenceAvatarId : null;
    if (referenceAttachmentId && referenceAvatarId) return res.status(400).json({ error: "Choose one reference image." });
    const conversationId = req.body?.conversationId || null;
    if (conversationId && (typeof conversationId !== "string" || !/^[0-9a-f-]{36}$/i.test(conversationId))) return res.status(400).json({ error: "Invalid conversation." });
    const existing = conversationId ? await loadConversation(userId, conversationId) : null;
    if (conversationId && !existing) return res.status(404).json({ error: "Conversation not found." });
    let referencePrompt = "";
    let referenceImage = null;
    if (referenceAvatarId) {
      // Owner-scoped: another account's avatar looks exactly like one that does not exist.
      const avatar = /^[0-9a-f-]{36}$/i.test(referenceAvatarId) ? await loadAvatar(userId, referenceAvatarId) : null;
      if (!avatar) return res.status(400).json({ error: "That saved avatar is no longer available." });
      referenceImage = { buffer: avatar.data, mimeType: avatar.contentType };
    }
    if (referenceAttachmentId) {
      const referenceRecord = await getOwnedAttachment(userId, referenceAttachmentId);
      if (!referenceRecord || !["image", "generated-image"].includes(referenceRecord.kind)) return res.status(400).json({ error: "That reference image is no longer available." });
      referencePrompt = referenceRecord.prompt ?? "";
      referenceImage = { buffer: await readFile(path.join(uploadRoot, referenceRecord.storedName)), mimeType: referenceRecord.mimeType };
    }
    if (parentAttachmentId) {
      const parentRecord = await getOwnedAttachment(userId, parentAttachmentId);
      if (!parentRecord || parentRecord.kind !== "generated-image") return res.status(400).json({ error: "That image is no longer available." });
    }

    // The stored prompt stays the user's own words; only the request to the
    // image model carries the style direction and quality brief.
    const evidence = await researchArtifact(prompt, { userId, conversationId: req.body?.conversationId || null, explicit: req.body?.webSearch === true, automatic: true });
    const finalPrompt = composeImagePrompt(prompt, style, { visual: evidence.visual });
    // Set only when the dedicated Image page starts a brand-new conversation
    // (it never sends a conversationId). The in-chat "Create image" action
    // always has a conversationId already — a real chat thread the image is
    // being added to — so this never fires there, and an ongoing image
    // conversation's mode is never touched by later variations/replies
    // either way, since mode is only written on the initial INSERT.
    const standalone = req.body?.standalone === true;
    const images = [];
    let lastCost = null;
    let savedConversationId = conversationId;
    for (let index = 0; index < variations; index += 1) {
      let generated;
      try {
        generated = await brandedImage(generateImage, { userId, prompt: finalPrompt, userPrompt: prompt, aspectRatio, size, referenceImage, imageModel }, brandForImage(prompt, referencePrompt));
        if (referenceImage && !generated.referenceApplied) throw Object.assign(new Error("The reference image could not be applied."), {status:502,code:"image-edit-failed"});
      } catch (error) {
        // Later variations may fail once a plan's included quota is used up;
        // surface the images that did succeed rather than losing them.
        if (images.length) break;
        throw error;
      }
      const reply = variations > 1 ? `I created variation ${index + 1} of ${variations} for you.` : "I created this image for you.";
      // One request is one user turn, however many variations it produces.
      // The image records which model made it, so it keeps its name whatever is chosen later.
      const generationMeta = { aspectRatio, style: style || null, variationIndex: index, referenceApplied: referenceImage ? generated.referenceApplied : null, imageModel: imageModel.id };
      const attachment = await createStoredAttachment({ userId, conversationId: savedConversationId, originalName: `vibhavgpt-image-${index + 1}.png`, mimeType: "image/png", kind: "generated-image", buffer: generated.buffer, prompt, parentAttachmentId, generationMeta });
      const saved = index === 0
        ? await saveExchange({ outputs: [attachment], userId, sources: evidence.sources, conversationId: savedConversationId, modelKey: "image", userContent: prompt, reply, mode: standalone ? "image" : undefined })
        : await addAssistantReply({ outputs: [attachment], userId, sources: evidence.sources, conversationId: savedConversationId, reply, modelKey: "image" });
      savedConversationId = saved.conversationId;
      const assistantMessage = saved.messages[saved.messages.length - 1];
      images.push({ ...imageAttachmentView(attachment), message: assistantMessage });
      lastCost = generated.cost;
    }
    // True only if the reference image was actually honored on every
    // generated variation; the composer shows a fallback notice otherwise.
    const referenceApplied = referenceImage ? images.every((image) => image.meta.referenceApplied) : null;
    // What is left of the allowance this request was counted against (Free: this UTC week; paid plans: this period).
    const allowance = { limit: authResult.quota, remaining: Math.max(0, authResult.remaining - images.length), period: authResult.window ?? "month", resetsAt: authResult.resetAt ? new Date(authResult.resetAt).toISOString() : null };
    return res.status(201).json({ sources: evidence.sources, conversationId: savedConversationId, images, cost: lastCost, referenceApplied, allowance });
  } catch (error) {
    return generationFailure(error, res, next);
  }
});

// A picture's versions: the first one and every edit, variation and restore made from it (chat/router.js generateImageFollowUp records
// rootAttachmentId on each), oldest first. Only the person's own pictures; another account's id is simply not found.
const VERSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const MAX_VERSIONS = 100;
export async function imageVersions(userId, id, dbClient = db) {
  if (!VERSION_ID.test(String(id))) return null;
  const owned = (attachmentId) => dbClient.select().from(attachments).where(and(eq(attachments.id, attachmentId), eq(attachments.userId, userId))).limit(1).then(([row]) => row ?? null);
  const record = await owned(id);
  if (!record || record.kind !== "generated-image") return null;
  let rootId = VERSION_ID.test(String(record.generationMeta?.rootAttachmentId ?? "")) ? record.generationMeta.rootAttachmentId : null;
  // Older pictures have no root recorded: follow parent links, each one read again as the person's own.
  if (!rootId) {
    let current = record;
    for (let guard = 0; guard < 20 && current?.parentAttachmentId; guard += 1) {
      const parent = await owned(current.parentAttachmentId);
      if (!parent) break;
      current = parent;
    }
    rootId = current.id;
  }
  const rows = await dbClient.select().from(attachments)
    .where(and(eq(attachments.userId, userId), eq(attachments.kind, "generated-image"), or(eq(attachments.id, rootId), sql`${attachments.generationMeta}->>'rootAttachmentId' = ${rootId}`, eq(attachments.parentAttachmentId, rootId))))
    .orderBy(asc(attachments.createdAt)).limit(MAX_VERSIONS);
  if (!rows.some((row) => row.id === record.id)) rows.push(record);
  return { rootAttachmentId: rootId, currentAttachmentId: record.id, versions: rows.map((row, index) => ({ ...imageAttachmentView(row), version: Number.isInteger(row.generationMeta?.version) ? row.generationMeta.version : index + 1, operation: row.generationMeta?.operation ?? "create" })) };
}

generationRouter.get("/:id/versions", async (req, res, next) => {
  try {
    const result = await imageVersions(req.authSession.user.id, req.params.id);
    if (!result) return res.status(404).json({ error: "Image not found." });
    return res.json(result);
  } catch (error) { return next(error); }
});

generationRouter.get("/:id/download", async (req, res, next) => {
  try {
    const record = await getOwnedAttachment(req.authSession.user.id, req.params.id);
    if (!record || !["generated-file", "generated-image"].includes(record.kind)) return res.status(404).json({ error: "Generated file not found." });
    // One rule for every route that hands out a generated file (see library/delivery.js): a picture made before marking began is
    // marked as it is delivered, if the account must have the mark.
    return sendStoredFile(res, next, record, req.authSession.user.id, { disposition: "attachment" });
  } catch (error) { return next(error); }
});
