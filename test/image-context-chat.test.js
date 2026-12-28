import { outputPng } from "./support/image-output.js";
/**
 * Context-aware images in Chat (2026-11-29), through the real /api/chat/stream route: an image request that points back at the conversation
 * carries only the last few messages, with personal data and secrets removed before the rewriter or the image model sees them; the
 * account's "Use this conversation for images" switch turns that off; what was sent is shown under the image ("Prompt used"); and the
 * existing moderation still runs first, so a flagged request reaches neither the rewriter nor the image model.
 * PGlite database, every provider stubbed (an unexpected outbound request fails the test); moderation is a switchable stand-in.
 */
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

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
// The existing moderation, as a stand-in that can be told to flag: the router's order is what is under test, not the classifier.
const moderation = { flag: false, calls: [] };
const realModeration = await import(new URL("../src/chat/moderation.js?real", import.meta.url).href);
mock.module(new URL("../src/chat/moderation.js", import.meta.url).href, {
  namedExports: {
    ...realModeration,
    checkModeration: async (text) => { moderation.calls.push(text); return moderation.flag ? { flagged: true, category: "fixture" } : { flagged: false, category: "" }; },
  },
});
const realGeneration = await import(new URL("../src/generation/service.js?real", import.meta.url).href);
const imagePrompts = [];
mock.module(new URL("../src/generation/service.js", import.meta.url).href, {
  namedExports: {
    ...realGeneration,
    generateImage: async (args) => {
      imagePrompts.push(args.preparePrompt ? await args.preparePrompt(args.prompt) : args.prompt);
      return { buffer: outputPng, cost: 0.02, reservation: { id: "stub" } };
    },
  },
});

const { config } = await import("../src/config.js");
config.moderationApiKey = "";
config.providerKeys.paid = "fixture-paid-key";
config.providerKeys.primaryFree = "fixture-primary-key";
config.providerBaseUrls.paid = "https://paid.fixture.invalid/v1";
config.providerBaseUrls.primaryFree = "https://primary.fixture.invalid/v1";
config.lumenChatRoute = "paid-zdr";
config.lumenPaidZdrProviders = ["fixture-host"];
config.chatModels.lumenFallback1 = "fixture-lumen";
config.lumenPrimaryApproved = true;
config.searchIntentModel = "fixture-small";
config.imageGenerationModel = "fixture/image";
config.creditsPolicyEnabled = true;
config.creditsCarryMode = "carry";
config.creditsActivatedAt = new Date("2026-04-01T00:00:00.000Z");

const { default: express } = await import("express");
const { chatRouter, chatAbuseGuard } = await import("../src/chat/router.js");
const { saveExchange } = await import("../src/chat/repository.js");
const { IMAGE_PROMPT_REWRITER, MAX_TURNS } = await import("../src/generation/image-handoff.js");

// What must never leave: an address, a phone number, a card number and two keys, planted in earlier turns.
const SECRETS = ["jane.doe@example.org", "+1 415 555 0134", "4242 4242 4242 4242", "sk-proj-abcdefghij123456", "tok_abc123"];
const leaks = (text) => SECRETS.filter((secret) => String(text ?? "").includes(secret));

async function chatFixture(t, userId, { rewrite = "A friendly kitchen where the sun cooks sunlight into sugar, drawn as a bright cartoon." } = {}) {
  chatAbuseGuard.reset();
  imagePrompts.length = 0;
  moderation.calls.length = 0;
  const outbound = { rewriter: [], other: [] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.startsWith("http://127.0.0.1")) return realFetch(url, init);
    if (href.startsWith(config.providerBaseUrls.primaryFree)) {
      const body = JSON.parse(init.body);
      if (body.messages?.[0]?.content === IMAGE_PROMPT_REWRITER) outbound.rewriter.push(body);
      else outbound.other.push(body);
      return Response.json({ choices: [{ message: { content: rewrite } }] });
    }
    throw new Error(`Unexpected outbound request: ${href}`);
  };
  await client.query(`INSERT INTO "user" (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [userId, `${userId}@fixture.test`]);
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled, memory_save_enabled) VALUES ($1, false, false) ON CONFLICT (user_id) DO NOTHING", [userId]);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { if (req.get("x-test-user")) req.authSession = { user: { id: req.get("x-test-user") } }; next(); });
  app.use("/api/chat", chatRouter);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => { globalThis.fetch = realFetch; moderation.flag = false; return new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const stream = async (body) => {
    const res = await fetch(`${base}/api/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-user": userId },
      body: JSON.stringify({ model: "lumen", ...body }),
    });
    const text = await res.text();
    const events = text.split("\n\n").map((block) => [block.match(/^event:\s*(\S+)/m)?.[1], block.match(/^data:\s*(.+)$/m)?.[1]]).filter(([e, d]) => e && d);
    const find = (name) => { const hit = events.find(([e]) => e === name); return hit ? JSON.parse(hit[1]) : null; };
    return { status: res.status, complete: find("complete"), error: find("error"), json: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null };
  };
  return { outbound, stream };
}

/** A conversation whose earlier turns carry the secrets: an analogy the image request will point back at. */
async function seededConversation(userId, extraTurns = 0) {
  let conversationId = null;
  for (let i = 0; i < extraTurns; i += 1) {
    ({ conversationId } = await saveExchange({ userId, conversationId, modelKey: "lumen", userContent: `Old question ${i} OLDTURN${i}`, reply: `Old answer ${i} OLDTURN${i}.` }));
  }
  ({ conversationId } = await saveExchange({
    userId, conversationId, modelKey: "lumen",
    userContent: `Explain photosynthesis. I'm jane.doe@example.org, call +1 415 555 0134, card 4242 4242 4242 4242.`,
    reply: `Think of a leaf as a solar kitchen: sunlight is the stove and sugar is the meal. (Your key sk-proj-abcdefghij123456 and tok_abc123 are not needed.)`,
  }));
  return conversationId;
}

const setImageContext = (userId, enabled) => client.query(
  `INSERT INTO account_preferences (user_id, image_context) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET image_context = $2`, [userId, enabled]);

test("a request that points back uses the conversation: no address, number or key reaches the rewriter or the image model", async (t) => {
  const userId = "imgctx-redact-user";
  const app = await chatFixture(t, userId);
  const conversationId = await seededConversation(userId);
  const result = await app.stream({ conversationId, message: "Make an image of that analogy" });
  assert.equal(result.complete?.reply, "I created this image for you.");
  assert.equal(app.outbound.rewriter.length, 1, "the rewriter read the conversation");
  const rewriterInput = JSON.stringify(app.outbound.rewriter[0].messages);
  assert.match(rewriterInput, /solar kitchen/, "the conversation itself was used");
  assert.deepEqual(leaks(rewriterInput), [], "the rewriter saw none of the personal data or keys");
  assert.equal(imagePrompts.length, 1);
  assert.deepEqual(leaks(imagePrompts[0]), [], "nor did the image model");
  assert.ok(imagePrompts[0].length <= 2400, "the prompt is capped");
  assert.match(result.complete.imagePrompt, /friendly kitchen/, "what was sent is shown under the image");
  assert.deepEqual(leaks(result.complete.imagePrompt), []);
});

test("a rewrite that repeats a secret is cleaned before the image model", async (t) => {
  const userId = "imgctx-echo-user";
  const app = await chatFixture(t, userId, { rewrite: "A solar kitchen poster for jane.doe@example.org with key tok_abc123, bright cartoon style." });
  const conversationId = await seededConversation(userId);
  const result = await app.stream({ conversationId, message: "Make an image of that analogy" });
  assert.equal(result.complete?.reply, "I created this image for you.");
  assert.deepEqual(leaks(imagePrompts[0]), [], "the rewrite was redacted before it was sent");
  assert.match(imagePrompts[0], /solar kitchen poster/);
});

test("only the last few turns are read", async (t) => {
  const userId = "imgctx-window-user";
  const app = await chatFixture(t, userId);
  const conversationId = await seededConversation(userId, 6);
  await app.stream({ conversationId, message: "Make an image of that analogy" });
  const input = app.outbound.rewriter[0].messages[1].content;
  const turns = input.split("\n").filter((line) => /^(User|Assistant):/.test(line));
  assert.ok(turns.length <= MAX_TURNS, `${turns.length} turns, at most ${MAX_TURNS}`);
  assert.equal(MAX_TURNS, 6);
  assert.doesNotMatch(input, /OLDTURN0\b/, "the oldest turns are not read");
});

test("with 'Use this conversation for images' off, the image is made from the request alone", async (t) => {
  const userId = "imgctx-off-user";
  const app = await chatFixture(t, userId);
  const conversationId = await seededConversation(userId);
  await setImageContext(userId, false);
  const result = await app.stream({ conversationId, message: "Make an image of that analogy" });
  assert.equal(result.complete?.reply, "I created this image for you.");
  assert.equal(app.outbound.rewriter.length, 0, "the rewriter is not called");
  assert.equal(imagePrompts.length, 1);
  assert.doesNotMatch(imagePrompts[0], /solar kitchen|photosynthesis/, "nothing from the conversation is sent");
  assert.match(imagePrompts[0], /^Make an image of that analogy\./);
  assert.ok(!result.complete.imagePrompt, "nothing extra to show");
  // On again: the conversation is used.
  await setImageContext(userId, true);
  imagePrompts.length = 0;
  await app.stream({ conversationId, message: "Make an image of that analogy" });
  assert.equal(app.outbound.rewriter.length, 1);
});

test("moderation still runs first: a flagged image request reaches neither the rewriter nor the image model", async (t) => {
  const userId = "imgctx-moderated-user";
  const app = await chatFixture(t, userId);
  const conversationId = await seededConversation(userId);
  moderation.flag = true;
  const result = await app.stream({ conversationId, message: "Make an image of that analogy" });
  assert.equal(moderation.calls.length, 1, "the message was checked");
  assert.ok(result.error || result.status === 422, "the request was refused");
  assert.equal(app.outbound.rewriter.length, 0, "no rewrite");
  assert.equal(imagePrompts.length, 0, "no image");
});
