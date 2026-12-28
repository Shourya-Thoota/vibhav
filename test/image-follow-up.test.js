/**
 * Image follow-ups in chat: edits, variations, combinations and earlier versions of pictures already in the conversation
 * (generation/image-context.js, chat/router.js generateImageFollowUp).
 *
 * Production regression, 2026-12: Prism drew "a woman painting a ceramic bowl"; "Make her wear blue" produced an unrelated new picture,
 * because the original picture never reached the image model. Here the follow-up must send the stored source pixels as the reference
 * image and ask only for the clothing change, and the new picture must be stored as a version of the original.
 *
 * Mocked: generateImage (the provider call; the arguments it receives are the evidence), outbound fetch (fails the test if used).
 * Real: PGlite with every migration, /api/chat/stream routing, saveExchange, createStoredAttachment and the files it writes, sharp.
 */
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import sharp from "sharp";
import { verifyRoutesBeforeEachTest } from "./route-verification.js";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";
process.env.UPLOAD_STORAGE_PATH = await mkdtemp(path.join(os.tmpdir(), "vibhavgpt-image-follow-up-"));

const client = new PGlite();
await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
const db = drizzle(client);
mock.module(new URL("../src/db/client.js", import.meta.url).href, {
  namedExports: { db, pool: { query: (sql, params) => client.query(sql, params) } },
});
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: {
    requireSession: (req, res, next) => (req.authSession?.user?.id ? next() : res.status(401).json({ error: "Sign in is required." })),
    loadOptionalSession: (_req, _res, next) => next(),
  },
});

const realGeneration = await import(new URL("../src/generation/service.js?real", import.meta.url).href);
const imageCalls = [];
let referenceApplied = true;
const EDITED_PNG = await sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 30, g: 60, b: 220 } } }).png().toBuffer();
mock.module(new URL("../src/generation/service.js", import.meta.url).href, {
  namedExports: {
    ...realGeneration,
    generateImage: async (args) => {
      imageCalls.push(args);
      return { buffer: args.userId.startsWith("cluster-") ? await diagramFixture(args.prompt) : EDITED_PNG, cost: 0.04, reservation: { id: "stub" }, referenceApplied: referenceApplied && (args.referenceImages?.length ?? 0) > 0, referenceCount: args.referenceImages?.length ?? 0 };
    },
  },
});

const { config } = await import("../src/config.js");
const { subscriptions, attachments } = await import("../src/db/schema.js");
const { eq } = await import("drizzle-orm");
config.moderationApiKey = "";
// The classifier falls back to the router key since moderation moved there (43fa86f); its approval is what keeps it off here.
config.moderationDataPolicyApproved = false;
config.providerKeys.paid = "fixture-paid-key";
config.providerKeys.primaryFree = "fixture-primary-key";
config.providerBaseUrls.paid = "https://openrouter.ai/api/v1";
config.providerBaseUrls.primaryFree = "https://primary.fixture.invalid/v1";
config.lumenChatRoute = "paid-zdr";
config.lumenPaidZdrProviders = ["fixture-host"];
config.chatModels.lumenFallback1 = "fixture-lumen";
config.lumenPrimaryApproved = true;
config.searchIntentModel = "fixture-small";
config.imageGenerationModel = "fixture/image";

const { default: express } = await import("express");
const { chatRouter, chatAbuseGuard, conversationImageState } = await import("../src/chat/router.js");
const { saveExchange } = await import("../src/chat/repository.js");
const { createStoredAttachment } = realGeneration;
const { APP_VERDICT } = await import("../src/chat/output-safety.js");
const { resolveImageRequest, isImageFollowUp, composeEditPrompt, imageCapabilities } = await import("../src/generation/image-context.js");
const { IMAGE_MODELS } = await import("../src/generation/image-models.js");

verifyRoutesBeforeEachTest();

const SOURCE_PROMPT = "A woman painting a ceramic bowl at a wooden table";
const solid = (r, g, b) => sharp({ create: { width: 800, height: 600, channels: 3, background: { r, g, b } } }).png().toBuffer();

async function fixture(t, userId, { tier = "plus" } = {}) {
  chatAbuseGuard.reset();
  imageCalls.length = 0;
  referenceApplied = true;
  const outbound = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("http://127.0.0.1")) return realFetch(url, init);
    outbound.push(String(url));
    return Response.json({ choices: [{ message: { content: "fixture reply" } }] });
  };
  await client.query(`INSERT INTO "user" (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [userId, `${userId}@fixture.test`]);
  if (tier !== "free") await db.insert(subscriptions).values({ userId, tier, status: "active" });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { if (req.get("x-test-user")) req.authSession = { user: { id: req.get("x-test-user") } }; next(); });
  app.use("/api/chat", chatRouter);
  app.use("/api/uploads", (await import("../src/uploads/router.js")).uploadRouter);
  app.use("/api/generation", (await import("../src/generation/router.js")).generationRouter);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => { globalThis.fetch = realFetch; return new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const stream = async (body) => {
    const res = await fetch(`${base}/api/chat/stream`, { method: "POST", headers: { "Content-Type": "application/json", "x-test-user": userId }, body: JSON.stringify({ model: "lumen", ...body }) });
    const text = await res.text();
    const events = text.split("\n\n").map((block) => [block.match(/^event:\s*(\S+)/m)?.[1], block.match(/^data:\s*(.+)$/m)?.[1]]).filter(([e, d]) => e && d);
    const all = (name) => events.filter(([e]) => e === name).map(([, d]) => JSON.parse(d));
    return { status: res.status, complete: all("complete")[0] ?? null, error: all("error")[0] ?? null, statuses: all("status") };
  };
  return { stream, outbound, get: (url, owner=userId) => fetch(base+url, {headers:{"x-test-user":owner}}) };
}

// A turn whose reply holds the given pictures, as the chat image path stores them.
async function imageTurn(userId, conversationId, { content = "Generate a woman painting a ceramic bowl", pictures = [{ rgb: [200, 40, 40], prompt: SOURCE_PROMPT }], modelKey = "lumen", kind = "generated-image" } = {}) {
  const saved = await saveExchange({ userId, conversationId, modelKey, userContent: content, reply: "I created this image for you.", safety: APP_VERDICT, replyModel: "image" });
  const records = [];
  for (const picture of pictures) {
    const record = await createStoredAttachment({ userId, conversationId: saved.conversationId, originalName: "vibhavgpt-image.png", mimeType: "image/png", kind, buffer: await solid(...picture.rgb), prompt: picture.prompt ?? null, parentAttachmentId: picture.parent ?? null, generationMeta: picture.meta ?? {} });
    await db.update(attachments).set({ messageId: saved.messages[1].id }).where(eq(attachments.id, record.id));
    records.push(record);
  }
  return { conversationId: saved.conversationId, records };
}

const dominant = async (buffer) => { const [r, g, b] = (await sharp(buffer).stats()).channels.map((c) => Math.round(c.mean)); return { r, g, b }; };

test("regression: 'Make her wear blue' edits the original picture, sending its pixels and asking only for the clothing change", async (t) => {
  const userId = "follow-up-blue";
  const app = await fixture(t, userId);
  const { conversationId, records: [original] } = await imageTurn(userId, null);

  const result = await app.stream({ message: "Make her wear blue", conversationId });
  assert.equal(result.error, null, JSON.stringify(result.error));
  assert.equal(imageCalls.length, 1, "exactly one image generation");
  const call = imageCalls[0];
  // The source picture itself, not a description of it.
  assert.equal(call.referenceImages.length, 1);
  const reference = call.referenceImages[0];
  assert.equal(reference.mimeType, "image/png");
  const meta = await sharp(reference.buffer).metadata();
  assert.deepEqual([meta.width, meta.height], [800, 600], "the stored original, at its own size");
  assert.deepEqual(await dominant(reference.buffer), { r: 200, g: 40, b: 40 }, "the original's pixels");
  // Only the requested change; everything else kept.
  assert.match(call.prompt, /^Edit the provided image\. Make only this change: Make her wear blue\./);
  assert.match(call.prompt, /Keep everything else exactly as it is/);
  assert.match(call.prompt, /same pose and activity/);
  assert.doesNotMatch(call.prompt, /\b(?:create|generate) (?:a|an) (?:new )?(?:image|picture)\b/i);
  assert.equal(call.imageModel.id, "prism");
  assert.equal(call.aspectRatio, "landscape");
  assert.equal(call.userId, userId);

  // Stored as version 2 of the original, linked to it, in the same conversation, on the reply.
  const view = result.complete.attachment;
  assert.equal(view.parentAttachmentId, original.id);
  assert.equal(result.complete.imageOperation, "edit");
  const [stored] = await db.select().from(attachments).where(eq(attachments.id, view.id));
  assert.equal(stored.conversationId, conversationId);
  assert.ok(stored.messageId);
  assert.equal(stored.parentAttachmentId, original.id);
  assert.equal(stored.generationMeta.operation, "edit");
  assert.equal(stored.generationMeta.version, 2);
  assert.equal(stored.generationMeta.rootAttachmentId, original.id);
  assert.deepEqual(stored.generationMeta.sourceAttachmentIds, [original.id]);
  assert.equal(stored.generationMeta.referenceApplied, true);
  assert.equal(stored.generationMeta.pixelExact, false);
  // Real stages only.
  const phases = result.statuses.map((s) => s.phase);
  for (const phase of ["image_locating", "image_preparing", "image_applying", "image_saving"]) assert.ok(phases.includes(phase), `${phase} in ${phases}`);
  assert.deepEqual(app.outbound, [], "no chat model call for an image edit");

  // And again, insisting: the newest version is the source, the lineage root stays the original.
  const again = await app.stream({ message: "NO I WANT THE EXACT SAME IMAGE, JUST MAKE HER WEAR BLUE", conversationId });
  assert.equal(again.error, null);
  assert.equal(imageCalls.length, 2);
  assert.deepEqual(await dominant(imageCalls[1].referenceImages[0].buffer), { r: 30, g: 60, b: 220 }, "the latest version is the source");
  const [third] = await db.select().from(attachments).where(eq(attachments.id, again.complete.attachment.id));
  assert.equal(third.parentAttachmentId, view.id);
  assert.equal(third.generationMeta.rootAttachmentId, original.id);
  assert.equal(third.generationMeta.version, 3);
});

test("'go back to the original' restores the first version without generating or charging", async (t) => {
  const userId = "follow-up-revert";
  const app = await fixture(t, userId);
  const { conversationId, records: [original] } = await imageTurn(userId, null);
  await app.stream({ message: "Make her wear blue", conversationId });
  imageCalls.length = 0;
  const result = await app.stream({ message: "Go back to the original", conversationId });
  assert.equal(result.error, null);
  assert.equal(imageCalls.length, 0, "no generation for a revert");
  assert.equal(result.complete.imageOperation, "restore");
  const [restored] = await db.select().from(attachments).where(eq(attachments.id, result.complete.attachment.id));
  assert.equal(restored.parentAttachmentId, original.id);
  assert.equal(restored.generationMeta.operation, "restore");
  const { rows } = await client.query("SELECT count(*)::int AS n FROM usage_events WHERE user_id = $1", [userId]);
  assert.equal(rows[0].n, 0);
});

test("several pictures in the last reply: asks which one instead of guessing; an ordinal picks it", async (t) => {
  const userId = "follow-up-ambiguous";
  const app = await fixture(t, userId);
  const { conversationId, records } = await imageTurn(userId, null, { pictures: [{ rgb: [200, 40, 40], prompt: "first" }, { rgb: [40, 200, 40], prompt: "second" }] });
  const unclear = await app.stream({ message: "Make her wear blue", conversationId });
  assert.equal(imageCalls.length, 0);
  assert.match(unclear.complete.reply, /Which picture do you mean\? The last reply has 2/);
  // The question is now the last reply, so the follow-up must say "image" (it does).
  const chosen = await app.stream({ message: "Make her wear blue in the second image", conversationId });
  assert.equal(chosen.error, null);
  assert.equal(imageCalls.length, 1);
  assert.deepEqual(await dominant(imageCalls[0].referenceImages[0].buffer), { r: 40, g: 200, b: 40 });
  assert.equal(chosen.complete.attachment.parentAttachmentId, records[1].id);
});

test("Free plan: an edit needs a source image, which needs Plus or Pro; explained, nothing generated", async (t) => {
  const userId = "follow-up-free";
  const app = await fixture(t, userId, { tier: "free" });
  const { conversationId } = await imageTurn(userId, null);
  const result = await app.stream({ message: "Make her wear blue", conversationId });
  assert.equal(imageCalls.length, 0);
  assert.match(result.complete.reply, /needs Plus or Pro/);
});

test("Vulcan: a photo uploaded to a Vulcan conversation is never sent to the image model", async (t) => {
  const userId = "follow-up-vulcan";
  const app = await fixture(t, userId, { tier: "pro" });
  const { conversationId } = await imageTurn(userId, null, { modelKey: "vesper", kind: "image", content: "Here is my photo" });
  const result = await app.stream({ message: "Make her wear blue", conversationId, model: "vesper" });
  assert.equal(imageCalls.length, 0);
  assert.match(result.complete?.reply ?? "", /uses Vulcan, so photos uploaded to it are never sent to the image model/);
});

test("combining two pictures beyond the chat model's one source image is explained, with no silent switch", async (t) => {
  const userId = "follow-up-combine";
  const app = await fixture(t, userId);
  const first = await imageTurn(userId, null);
  await imageTurn(userId, first.conversationId, { content: "Now a cat", pictures: [{ rgb: [40, 200, 40], prompt: "A cat" }] });
  const result = await app.stream({ message: "Combine these two", conversationId: first.conversationId });
  assert.equal(imageCalls.length, 0);
  assert.match(result.complete.reply, /takes 2 source images, and the one used in chat takes 1/);
});

test("the provider ignoring the source picture is an error, never a new unrelated picture", async (t) => {
  const userId = "follow-up-no-reference";
  const app = await fixture(t, userId);
  const { conversationId } = await imageTurn(userId, null);
  referenceApplied = false;
  const result = await app.stream({ message: "Make her wear blue", conversationId });
  assert.equal(result.complete, null);
  assert.equal(result.error?.code, "image-edit-failed");
  const { rows } = await client.query("SELECT count(*)::int AS n FROM attachments WHERE user_id = $1", [userId]);
  assert.equal(rows[0].n, 1, "no new picture stored");
});

test("another person's picture id is never a source", async (t) => {
  const owner = "follow-up-owner";
  const other = "follow-up-other";
  await fixture(t, owner);
  const { records: [theirs] } = await imageTurn(owner, null);
  await client.query(`INSERT INTO "user" (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [other, `${other}@fixture.test`]);
  const state = await conversationImageState(other, null, [theirs.id, "../../etc/passwd", 42]);
  assert.deepEqual(state, { images: [], attached: [], lastReplyHasImage: false });
});

// ---- Resolver units: which messages are image follow-ups, and which stay chat.
const pic = (id, messageId, extra = {}) => ({ id, messageId, kind: "generated-image", parentAttachmentId: null, ...extra });

test("resolver: edits, variations, combinations and reverts are recognised; questions and text tasks about a picture stay chat", () => {
  const afterImage = { images: [pic("a", "m1")], attached: [], lastReplyHasImage: true };
  const withPhoto = { images: [], attached: [{ id: "u", kind: "image" }], lastReplyHasImage: false };
  const edits = ["Make her wear blue", "NO I WANT THE EXACT SAME IMAGE, JUST MAKE HER WEAR BLUE", "Change the background to a beach", "Remove the cup", "Make it brighter"];
  for (const text of edits) assert.equal(resolveImageRequest(text, afterImage).mode, "edit", text);
  for (const text of edits) assert.equal(isImageFollowUp(text, afterImage), true, text);
  assert.equal(resolveImageRequest("Make the sky purple", withPhoto).mode, "edit");
  assert.equal(resolveImageRequest("Create a variation of this", afterImage).mode, "variation");
  assert.equal(resolveImageRequest("Go back to the first version", afterImage).mode, "revert");
  const chat = ["Describe this photo", "What is in this image?", "Give me a description of this image", "Make me a summary of this photo", "Write a caption for this", "Tell me about her", "Explain the painting"];
  for (const text of chat) assert.equal(isImageFollowUp(text, withPhoto), false, text);
  for (const text of chat) assert.equal(isImageFollowUp(text, afterImage), false, text);
  assert.equal(isImageFollowUp("Create an image of a lighthouse", afterImage), false, "a new picture is not an edit");
  assert.equal(isImageFollowUp("Make it shorter", { ...afterImage, lastReplyHasImage: false }), false, "after a text reply, 'make it shorter' is about the text");
  assert.equal(isImageFollowUp("Make her wear blue", { images: [], attached: [], lastReplyHasImage: false }), false);
});

test("resolver: 'the original' follows parent links back to the first version", () => {
  const images = [pic("v1", "m1"), pic("v2", "m2", { parentAttachmentId: "v1" }), pic("v3", "m3", { parentAttachmentId: "v2" })];
  assert.equal(resolveImageRequest("Make the original one brighter", { images, attached: [] }).sources[0].id, "v1");
  assert.equal(resolveImageRequest("Go back to the original", { images, attached: [] }).sources[0].id, "v1");
  assert.equal(resolveImageRequest("Make her wear blue", { images, attached: [] }).sources[0].id, "v3");
  assert.equal(resolveImageRequest("Make the second image brighter", { images, attached: [] }).sources[0].id, "v2");
  assert.equal(resolveImageRequest("Make the fifth image brighter", { images, attached: [] }).missing, true);
});

test("capabilities are stated as they are: reference-guided edits, no masks or pixel-exact edits", () => {
  assert.deepEqual(imageCapabilities(IMAGE_MODELS.prism), { textToImage: true, maxReferences: 1, edit: true, variation: true, combine: false, masks: false, inpainting: false, outpainting: false, pixelExact: false });
  assert.equal(imageCapabilities(IMAGE_MODELS.aura).combine, true);
  assert.match(composeEditPrompt("variation", ""), /^Create a variation of the provided image/);
});

test("version history: the original and each edit, oldest first, for the owner only", async (t) => {
  const { imageVersions } = await import("../src/generation/router.js");
  const userId = "follow-up-versions";
  const app = await fixture(t, userId);
  const { conversationId, records: [original] } = await imageTurn(userId, null);
  const second = await app.stream({ message: "Make her wear blue", conversationId });
  const third = await app.stream({ message: "Make the background brighter", conversationId });
  const history = await imageVersions(userId, third.complete.attachment.id, db);
  assert.equal(history.rootAttachmentId, original.id);
  assert.equal(history.currentAttachmentId, third.complete.attachment.id);
  assert.deepEqual(history.versions.map((v) => v.id), [original.id, second.complete.attachment.id, third.complete.attachment.id]);
  assert.deepEqual(history.versions.map((v) => [v.version, v.operation]), [[1, "create"], [2, "edit"], [3, "edit"]]);
  // The same history from the original.
  assert.deepEqual((await imageVersions(userId, original.id, db)).versions.map((v) => v.id), history.versions.map((v) => v.id));
  // Another account, or a malformed id, finds nothing.
  assert.equal(await imageVersions("someone-else", third.complete.attachment.id, db), null);
  assert.equal(await imageVersions(userId, "not-a-uuid", db), null);
});

test("a document's figures are not follow-up targets, and reloading shows the document as the reply's file", async (t) => {
  const { loadConversationPage } = await import("../src/chat/repository.js");
  const userId = "follow-up-document";
  const app = await fixture(t, userId);
  const saved = await saveExchange({ userId, conversationId: null, modelKey: "lumen", userContent: "Write an illustrated report on volcanoes as a PDF", reply: "I created your PDF with 1 figure.", safety: APP_VERDICT, replyModel: null });
  const messageId = saved.messages[1].id;
  const doc = await createStoredAttachment({ userId, conversationId: saved.conversationId, originalName: "volcanoes.pdf", mimeType: "application/pdf", kind: "generated-file", buffer: Buffer.from("%PDF-1.7\n%%EOF"), generationMeta: { source: "document", format: "pdf", version: 1 } });
  const figure = await createStoredAttachment({ userId, conversationId: saved.conversationId, originalName: "vibhavgpt-figure.png", mimeType: "image/png", kind: "generated-image", buffer: await solid(90, 90, 90), prompt: "A volcano", generationMeta: { source: "document" } });
  await db.update(attachments).set({ messageId }).where(eq(attachments.id, doc.id));
  await db.update(attachments).set({ messageId }).where(eq(attachments.id, figure.id));

  const state = await conversationImageState(userId, saved.conversationId, []);
  assert.deepEqual(state.images, []);
  assert.equal(state.lastReplyHasImage, false);
  assert.equal(isImageFollowUp("Make it shorter", state), false);
  await app.stream({ message: "Make it more colourful", conversationId: saved.conversationId }).catch(() => null);
  assert.equal(imageCalls.length, 0, "never an image edit of a figure");

  const loaded = await loadConversationPage(userId, saved.conversationId);
  const reply = loaded.history.find((message) => message.id === messageId);
  assert.equal(reply.attachment.id, doc.id, "the document, not its figure");
});

test("reloading an edited picture's reply carries its version and operation, without the stored metadata", async (t) => {
  const { loadConversationPage } = await import("../src/chat/repository.js");
  const userId = "follow-up-reload";
  const app = await fixture(t, userId);
  const { conversationId, records: [original] } = await imageTurn(userId, null);
  const edited = await app.stream({ message: "Make her wear blue", conversationId });
  assert.deepEqual(edited.complete.attachment.generationMeta, { version: 2, operation: "edit" });
  const loaded = await loadConversationPage(userId, conversationId);
  const withVersion = loaded.history.find((message) => message.attachment?.id === edited.complete.attachment.id);
  assert.equal(withVersion.attachment.parentAttachmentId, original.id);
  assert.deepEqual(withVersion.attachment.generationMeta, { version: 2, operation: "edit" });
  const first = loaded.history.find((message) => message.attachment?.id === original.id);
  assert.equal(first.attachment.generationMeta, undefined, "the first picture carries no version label");
});

import { HOUSE_MODEL_IDS, THIRD_PARTY_MODELS } from "../frontend/src/model-marketplace.js";
import JSZip from "jszip";
const { MARKETPLACE_CANDIDATES, marketplaceRoute, resetMarketplacePricesForTests, resetMarketplaceReferencesForTests, setMarketplaceReferenceForTests } = await import("../src/models/marketplace.js");
const { resetRoutePolicyStateForTests } = await import("../src/chat/route-policy-guard.js");
function listEverything() {
  for (const candidate of MARKETPLACE_CANDIDATES) {
    const evidence = { endpoint: { provider_name: candidate.transport === "direct" ? "OpenAI" : candidate.hosts[0], pricing: {prompt:"0.000001",completion:"0.000003",input_cache_read:"0.0000001"}, context_length: 1_048_576, supported_parameters: ["tools"] }, inputModalities: ["image", "text"] };
    if (candidate.transport === "direct") setMarketplaceReferenceForTests(candidate.id, { ok: true, reason: "read", checkedAt: Date.now(), evidence });
    else resetRoutePolicyStateForTests(marketplaceRoute(candidate.id), { status: "verified", reason: "verified", model: candidate.model, hosts: candidate.hosts.join("|"), checkedAt: Date.now(), evidence: { ...evidence, dataPolicy: { training: false, retainsPrompts: false } }, allowedHosts: [...candidate.hosts], verifiedHosts: [...candidate.hosts], positiveEvidence: false });
  }
}
for (const model of [...HOUSE_MODEL_IDS, ...THIRD_PARTY_MODELS.map(m => m.id)]) {
  test("illustrated biology document via chat stream " + model, async t => {
    const before = [config.vesperDataPolicyVerified, config.geminiDataPolicyVerified, config.providerKeys.google];
    config.vesperDataPolicyVerified = config.geminiDataPolicyVerified = true;
    config.providerKeys.google = "fixture-google";
    listEverything();
    t.after(() => {
      [config.vesperDataPolicyVerified, config.geminiDataPolicyVerified, config.providerKeys.google] = before;
      resetRoutePolicyStateForTests();
      resetMarketplacePricesForTests();
      resetMarketplaceReferencesForTests();
    });
    const userId = "cluster-" + model;
    const app = await fixture(t, userId, {tier:"max"});
    const result = await app.stream({model, message:"generate bio images, and add them into a document with cluster style problems"});
    assert.equal(result.error, null, JSON.stringify(result.error));
    assert.ok(result.complete, String(result.status));
    if (model === "vesper") {
      // Vulcan's messages never go to the image model: the reply names that reason and the way forward, and nothing is delivered.
      assert.match(result.complete.reply, /uses Vulcan, whose messages never go to the image model/);
      assert.match(result.complete.reply, /Start a new conversation with another model/);
      assert.match(result.complete.reply, /No document was delivered\./);
      assert.equal(imageCalls.length, 0);
      return;
    }
    assert.equal(imageCalls.length, 2, result.complete.reply);
    const [record] = (await db.select().from(attachments).where(eq(attachments.userId,userId))).filter(r => r.kind==="generated-file");
    assert.ok(record?.messageId);
    assert.equal(result.complete.attachment.id,record.id);
    const bytes = await readFile(path.join((await import("../src/uploads/service.js")).uploadRoot, record.storedName));
    if (model === "lumen" && process.env.CLUSTER_FIXTURE_OUTPUT) await (await import("node:fs/promises")).writeFile(process.env.CLUSTER_FIXTURE_OUTPUT, bytes);
    const zip = await JSZip.loadAsync(bytes);
    const xml = await zip.file("word/document.xml").async("string");
    assert.match(xml,/water vapor/);
    assert.equal((xml.match(/r:embed=/g)||[]).length,2);
  });
}

// Local image provider fixture. Distinct diagrams exercise real media relationships and file storage.
function diagramFixture(prompt) {
  const shape = prompt.includes("cross-section")
    ? '<rect x="40" y="50" width="560" height="32"/><path d="M40 290H285V320H40Z M355 290H600V320H355Z"/>' +
      Array.from({length: 10}, (_,i) => '<ellipse cx="'+(68+i*56)+'" cy="135" rx="25" ry="48"/>').join("") +
      Array.from({length: 6}, (_,i) => '<ellipse cx="'+(88+i*90)+'" cy="'+(218+i%2*32)+'" rx="40" ry="24"/>').join("")
    : '<path d="M300 52C50 0 50 360 300 308Q330 295 300 260Q200 180 300 100Q330 65 300 52Z"/><path d="M340 52C590 0 590 360 340 308Q310 295 340 260Q440 180 340 100Q310 65 340 52Z"/>';
  return sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="white"/><g fill="#a9d795" stroke="#20533c" stroke-width="3">'+shape+'</g></svg>')).png().toBuffer();
}

for (const model of [...HOUSE_MODEL_IDS, ...THIRD_PARTY_MODELS.map(m => m.id)]) {
  test("verified contextual logo edit chain via chat stream " + model, async t => {
    const before = [config.vesperDataPolicyVerified, config.geminiDataPolicyVerified, config.providerKeys.google];
    config.vesperDataPolicyVerified = config.geminiDataPolicyVerified = true;
    config.providerKeys.google = "fixture-google";
    listEverything();
    t.after(() => {
      [config.vesperDataPolicyVerified, config.geminiDataPolicyVerified, config.providerKeys.google] = before;
      resetRoutePolicyStateForTests();
      resetMarketplacePricesForTests();
      resetMarketplaceReferencesForTests();
    });
    const userId = "edit-chain-" + model;
    const app = await fixture(t,userId,{tier:"max"});
    const {conversationId,records} = await imageTurn(userId,null,{modelKey:model,pictures:[{prompt:"VibhavGPT launch poster",rgb:[200,20,50]}]});
    let source = records[0];
    for (const message of ["That's the wrong logo.", "Fix it, please.", "Change that."]) {
      const answer = await app.stream({conversationId,model,message});
      assert.equal(answer.error,null,JSON.stringify(answer.error));
      const file = answer.complete?.attachment;
      assert.equal(file?.parentAttachmentId,source.id, JSON.stringify(answer.complete));
      assert.match(file.previewUrl,new RegExp(file.id));
      assert.equal(answer.complete.imageOperation,"edit");
      const [row] = await db.select().from(attachments).where(eq(attachments.id,file.id));
      assert.equal(row.userId,userId);
      assert.ok(row.messageId);
      assert.equal(row.conversationId,conversationId);
      const bytes=await readFile(path.join((await import("../src/uploads/service.js")).uploadRoot,row.storedName));
      for (const url of [file.previewUrl,file.downloadUrl]) {
        const response=await app.get(url);
        assert.equal(response.status,200);
        assert.equal((await sharp(Buffer.from(await response.arrayBuffer())).metadata()).format,"png");
        assert.equal((await app.get(url,"not-the-owner")).status,404);
      }
      assert.equal(bytes.length,file.sizeBytes);
      assert.equal((await sharp(bytes).metadata()).format,"png");
      assert.notDeepEqual(bytes,EDITED_PNG,"bundled mark applied by the backend");
      assert.match(imageCalls.at(-1).prompt,/Do not draw or invent/);
      assert.equal(imageCalls.at(-1).referenceImages.length,1);
      source=row;
    }
    assert.equal(imageCalls.length,3);
    assert.deepEqual(app.outbound,[]);
  });
}

test("a correction survives an intervening acknowledgement without sending arbitrary chat", async t => {
  const userId="logo-after-ack";
  const app=await fixture(t,userId);
  const {conversationId}=await imageTurn(userId,null,{pictures:[{prompt:"VibhavGPT poster",rgb:[10,40,70]}]});
  await saveExchange({userId,conversationId,modelKey:"lumen",userContent:"That’s the wrong logo.",reply:"I’ll fix it. PRIVATE_MARKER",safety:APP_VERDICT});
  const result=await app.stream({conversationId,message:"Fix it, please."});
  assert.equal(result.complete?.imageOperation,"edit",JSON.stringify(result.error));
  assert.match(imageCalls[0].prompt,/wrong logo/i);
  assert.doesNotMatch(imageCalls[0].prompt,/PRIVATE_MARKER/);
});

test("bad pixels and failed link leave no success message",async t=>{
  const userId="attachment-gate";
  await fixture(t,userId);
  const {conversationId,records:[file]}=await imageTurn(userId,null);
  await assert.rejects(createStoredAttachment({userId,conversationId,originalName:"invalid.png",kind:"generated-image",mimeType:"image/png",buffer:Buffer.from("not a png")}),{code:"invalid-image-output"});
  await assert.rejects(saveExchange({userId,conversationId,modelKey:"lumen",userContent:"Fix it",reply:"False completion",outputs:[file]}),{code:"artifact-link-failed"});
  assert.equal((await client.query("SELECT count(*)::int AS n FROM messages WHERE content='False completion'")).rows[0].n,0);
});

test("branded creation sends the actual asset", async t=>{
  const app=await fixture(t,"brand-new");
  const answer=await app.stream({message:"Design a VibhavGPT poster"});
  assert.ok(answer.complete?.attachment?.id, JSON.stringify(answer.error));
  assert.equal(imageCalls.length,1);
  assert.deepEqual(imageCalls[0].referenceImages[0].buffer,await readFile(new URL("../frontend/public/brand/vibhavgpt-logo.png",import.meta.url)));
});

test("an unlinked generation never replaces the last delivered image as the edit target", async t=>{
  const userId="stale-output";
  const app=await fixture(t,userId);
  const {conversationId,records:[file]}=await imageTurn(userId,null);
  await createStoredAttachment({userId,conversationId,originalName:"unlinked.png",kind:"generated-image",mimeType:"image/png",buffer:EDITED_PNG});
  const result=await app.stream({message:"Fix it, please.",conversationId});
  assert.equal(result.complete?.attachment?.parentAttachmentId,file.id);
});
