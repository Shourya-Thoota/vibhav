import { outputPng } from "./support/image-output.js";
/**
 * Focused regressions for the natural-language image branch in generateChatTurn
 * (ordered before chat model plan gates). Provider calls are stubbed; PGlite DB,
 * usage reservation, abuse guard, and /api/chat/stream routing are real.
 *
 * Mocked: outbound image/rewriter HTTP (fetch), image bytes (generateImage deps when noted).
 * Integrated: requireSession, authorizeImageGeneration, reserve/cancel/finalize via
 * generation/service + usage/service, chatAbuseGuard, moderation (disabled key), router ordering.
 */
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { verifyRoutesBeforeEachTest } from "./route-verification.js";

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

const realGeneration = await import(new URL("../src/generation/service.js?real", import.meta.url).href);
let realImageDependencies = null;
let imageFails = false;
const imagePrompts = [];
mock.module(new URL("../src/generation/service.js", import.meta.url).href, {
  namedExports: {
    ...realGeneration,
    generateImage: async (args) => {
      if (realImageDependencies) return realGeneration.generateImage(args, realImageDependencies);
      if (imageFails) {
        return realGeneration.generateImage(args, {
          reserve: realImageDependencies?.reserve ?? (await import("../src/usage/service.js")).reserveImageGeneration,
          cancel: (await import("../src/usage/service.js")).cancelUsageReservation,
          finalize: (await import("../src/usage/service.js")).finalizeUsage,
          apiKey: "fixture-paid-key",
          fetchImpl: async () => new Response("{}", { status: 500 }),
        });
      }
      imagePrompts.push(args.preparePrompt ? await args.preparePrompt(args.prompt) : args.prompt);
      return { buffer: outputPng, cost: 0.02, reservation: { id: "stub" } };
    },
  },
});

const { config } = await import("../src/config.js");
const { usageEvents, memoryFacts } = await import("../src/db/schema.js");
const { eq, and, sql } = await import("drizzle-orm");

config.moderationApiKey = "";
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
config.creditsPolicyEnabled = true;
config.creditsCarryMode = "carry";
config.creditsActivatedAt = new Date("2026-04-01T00:00:00.000Z");

const { default: express } = await import("express");
const { chatRouter, chatAbuseGuard } = await import("../src/chat/router.js");
const { reserveImageGeneration, cancelUsageReservation, finalizeUsage } = await import("../src/usage/service.js");
const { saveExchange } = await import("../src/chat/repository.js");
const { IMAGE_PROMPT_REWRITER } = await import("../src/generation/image-handoff.js");

async function chatFixture(t, userId, { fetchImagesOk = true } = {}) {
  chatAbuseGuard.reset();
  imageFails = !fetchImagesOk;
  imagePrompts.length = 0;
  const outbound = { rewriter: [], images: [], other: [] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.startsWith("http://127.0.0.1")) return realFetch(url, init);
    if (href.startsWith(config.providerBaseUrls.primaryFree)) {
      const body = JSON.parse(init.body);
      if (body.messages?.[0]?.content === IMAGE_PROMPT_REWRITER) outbound.rewriter.push(body);
      else outbound.other.push(body);
      return Response.json({ choices: [{ message: { content: "A scenic illustration for the test." } }] });
    }
    if (href.startsWith(config.providerBaseUrls.paid)) {
      if (href.endsWith("/images")) {
        outbound.images.push(JSON.parse(init.body));
        const b64 = outputPng.toString("base64");
        return Response.json({ data: [{ b64_json: b64 }], usage: { prompt_tokens: 4, completion_tokens: 0, cost: 0.04 } });
      }
      if (href.includes("/generation")) return new Response("{}", { status: 404 });
      return new Response("{}", { status: 404 });
    }
    throw new Error(`Unexpected outbound request: ${href}`);
  };
  await client.query(`INSERT INTO "user" (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [userId, `${userId}@fixture.test`]);
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled, memory_save_enabled) VALUES ($1, true, true) ON CONFLICT (user_id) DO UPDATE SET memory_enabled = true, memory_save_enabled = true", [userId]);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.get("x-test-user")) req.authSession = { user: { id: req.get("x-test-user") } };
    next();
  });
  app.use("/api/chat", chatRouter);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => { globalThis.fetch = realFetch; imageFails = false; return new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const stream = async (body, headers = {}) => {
    const res = await fetch(`${base}/api/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-user": userId, ...headers },
      body: JSON.stringify({ model: "lumen", message: "Create an image of a calm lake at dawn", ...body }),
    });
    const text = await res.text();
    const events = text.split("\n\n").map((block) => [block.match(/^event:\s*(\S+)/m)?.[1], block.match(/^data:\s*(.+)$/m)?.[1]]).filter(([e, d]) => e && d);
    const find = (name) => { const hit = events.find(([e]) => e === name); return hit ? JSON.parse(hit[1]) : null; };
    return { status: res.status, complete: find("complete"), error: find("error"), headers: res.headers, json: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null };
  };
  return { outbound, stream, base };
}

const imageEventCount = (userId) => client.query("SELECT count(*)::int AS n FROM usage_events WHERE user_id = $1 AND model = '__image__'", [userId]).then((r) => r.rows[0].n);

// Every route on the router is closed until verified; each test starts with them verified for the config as it stands.
verifyRoutesBeforeEachTest();

test("NL image: unauthenticated /api/chat/stream is rejected before generation", async (t) => {
  const { base } = await chatFixture(t, "auth-image-user");
  const res = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "lumen", message: "Create an image of a red fox" }),
  });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, "Sign in is required.");
});

test("NL image: exhausted weekly allowance returns image_quota_exhausted before rewriter or image provider", async (t) => {
  const userId = "img-quota-user";
  for (let i = 0; i < 2; i += 1) await db.insert(usageEvents).values({ userId, model: "__image__", createdAt: new Date() });
  const app = await chatFixture(t, userId);
  const result = await app.stream({});
  assert.equal(result.complete, null);
  assert.equal(result.error?.status, 429);
  assert.equal(result.error?.code, "image_quota_exhausted");
  assert.equal(app.outbound.rewriter.length, 0);
  assert.equal(app.outbound.images.length, 0);
});

test("NL image: success reserves one __image__ usage event and finalizes it", async (t) => {
  const userId = "img-success-user";
  realImageDependencies = {
    reserve: reserveImageGeneration,
    cancel: cancelUsageReservation,
    finalize: finalizeUsage,
    apiKey: config.providerKeys.paid,
    fetchImpl: (url, init) => globalThis.fetch(url, init),
  };
  t.after(() => { realImageDependencies = null; });
  const before = await imageEventCount(userId);
  const app = await chatFixture(t, userId);
  const result = await app.stream({});
  assert.equal(result.complete?.reply, "I created this image for you.");
  const after = await imageEventCount(userId);
  assert.equal(after, before + 1);
  const { rows } = await client.query(
    "SELECT input_tokens, output_tokens, reserved_tokens FROM usage_events WHERE user_id = $1 AND model = '__image__' ORDER BY created_at DESC LIMIT 1",
    [userId],
  );
  assert.ok(rows[0].input_tokens > 0 || rows[0].output_tokens >= 0);
  assert.equal(rows[0].reserved_tokens, 0, "finalized image usage clears reservation");
});

test("NL image: provider failure after reserve cancels once without a committed second charge", async (t) => {
  const userId = "img-fail-user";
  realImageDependencies = {
    reserve: reserveImageGeneration,
    cancel: cancelUsageReservation,
    finalize: finalizeUsage,
    apiKey: config.providerKeys.paid,
    fetchImpl: async () => new Response("{}", { status: 500 }),
  };
  t.after(() => { realImageDependencies = null; });
  const before = await imageEventCount(userId);
  const app = await chatFixture(t, userId, { fetchImagesOk: false });
  const result = await app.stream({});
  assert.equal(result.complete, null);
  assert.equal(result.error?.status, 503);
  const after = await imageEventCount(userId);
  assert.equal(after, before, "failed generation must not leave an extra committed __image__ row");
});

test("NL image: burst rate limit applies before the image path runs", async (t) => {
  const userId = "img-rate-user";
  const saved = { ...config.chatAbuse };
  Object.assign(config.chatAbuse, { burstMax: 1, burstWindowMs: 60_000, maxConcurrent: 10 });
  t.after(() => Object.assign(config.chatAbuse, saved));
  const app = await chatFixture(t, userId);
  const first = await fetch(`${app.base}/api/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-test-user": userId },
    body: JSON.stringify({ model: "lumen", message: "Create an image of a calm lake" }),
  });
  assert.equal(first.status, 200);
  await first.text();
  const second = await fetch(`${app.base}/api/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-test-user": userId },
    body: JSON.stringify({ model: "lumen", message: "Create an image of another lake" }),
  });
  assert.equal(second.status, 429);
  const body = await second.json();
  assert.equal(body.code, "chat_rate_limited");
  assert.equal(app.outbound.images.length, 0, "rate-limited request never reached the image provider");
});

test("NL image: unified memory facts and temporary flag are not injected into the rewriter", async (t) => {
  const userId = "img-memory-user";
  const personalToken = "PERSONAL_MEMORY_TOKEN_X9";
  const projectToken = "PROJECT_MEMORY_TOKEN_Y7";
  await db.insert(memoryFacts).values({ userId, content: personalToken, source: "test", category: "profile", scope: "personal" });
  await db.insert(memoryFacts).values({ userId, content: projectToken, source: "test", category: "profile", scope: "project", projectId: "00000000-0000-4000-8000-000000000001" });
  const seeded = await saveExchange({
    userId,
    conversationId: null,
    modelKey: "lumen",
    userContent: "List the words ORCHID and FERN",
    reply: "ORCHID and FERN are listed.",
  });
  const app = await chatFixture(t, userId);
  const result = await app.stream({ conversationId: seeded.conversationId, message: "Create an image with ORCHID and FERN from that list", temporary: true });
  assert.equal(result.complete?.reply, "I created this image for you.");
  assert.equal(app.outbound.rewriter.length, 1);
  const rewriterBody = JSON.stringify(app.outbound.rewriter[0]);
  assert.match(rewriterBody, /ORCHID/, "conversation history may be used");
  assert.doesNotMatch(rewriterBody, new RegExp(personalToken));
  assert.doesNotMatch(rewriterBody, new RegExp(projectToken));
  assert.doesNotMatch(rewriterBody, /Use memory|save_memory|memory_facts/i);
});

test("NL image: retired and unavailable models are refused before image generation", async (t) => {
  const userId = "img-model-gate-user";
  const app = await chatFixture(t, userId);
  for (const model of ["nova", "nebula"]) {
    const result = await app.stream({ model, message: "Create an image of a mountain" });
    assert.equal(app.outbound.images.length, 0, `${model}: no image provider call`);
    assert.equal(result.complete, null, `${model} must not succeed`);
    assert.equal(result.error?.status, 400);
    assert.equal(result.error?.code, "model_retired", model);
  }
  const beforeImages = app.outbound.images.length;
  const bad = await app.stream({ model: "glm-5.3", message: "Create an image of a tree" });
  assert.equal(bad.complete, null);
  assert.equal(bad.error?.status, 400);
  assert.equal(bad.error?.code, "model_unavailable");
  assert.equal(app.outbound.images.length, beforeImages, "unlisted third-party model never calls the image provider");
});