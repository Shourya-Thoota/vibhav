import test from "node:test";
import assert from "node:assert/strict";

async function generationService() {
  process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
  const { config } = await import("../src/config.js");
  config.databaseUrl ||= process.env.DATABASE_URL;
  return import("../src/generation/service.js");
}
const { generateImage, composeImagePrompt, IMAGE_CONTENT_BLOCKED_MESSAGE } = await generationService();

const MODERATION_400 = () => Response.json(
  { error: { message: "Azure MAI blocked this request through content moderation." } },
  { status: 400 },
);
const SUCCESS = () => Response.json(
  { data: [{ b64_json: Buffer.from("png").toString("base64") }], usage: {} },
  { status: 200 },
);

function harness(fetchImpl) {
  const state = { bodies: [], finalized: 0, cancelled: 0 };
  const deps = {
    apiKey: "test-key",
    reserve: async () => ({ id: "usage-1", creditReservationId: "credit-1" }),
    finalize: async () => { state.finalized += 1; },
    cancel: async () => { state.cancelled += 1; },
    fetchImpl: async (url, options) => {
      state.bodies.push(JSON.parse(options.body));
      return fetchImpl(state.bodies.length, JSON.parse(options.body));
    },
  };
  return { state, deps };
}

test("a composed prompt carries only the subject, neutral style/craft additions and no context by default", () => {
  const prompt = composeImagePrompt("a paper boat on a pond at dawn", "watercolor");
  assert.ok(prompt.startsWith("a paper boat on a pond at dawn."));
  assert.match(prompt, /Style: a watercolor painting/);
  assert.match(prompt, /No watermark, signature, frame or border\./);
  assert.match(prompt, /Do not add any text, letters or numbers to the image\./);
  assert.doesNotMatch(prompt, /conversation just before it/);
});

test("conversation context is included only when supplied (the setting is on), after redaction", () => {
  const withContext = composeImagePrompt("draw that", "", { context: "Ana's vocab list, reach Ana at ana@example.com" });
  assert.match(withContext, /The request refers to this, from the conversation just before it:/);
  assert.doesNotMatch(withContext, /ana@example\.com/);
  const without = composeImagePrompt("draw that", "", { context: "" });
  assert.doesNotMatch(without, /conversation just before it/);
});

test("a moderation 400 on a request with added text retries exactly once with the bare description, charged once", async () => {
  const { state, deps } = harness((attempt) => (attempt === 1 ? MODERATION_400() : SUCCESS()));
  const composed = composeImagePrompt("a paper boat on a pond at dawn", "watercolor");
  const result = await generateImage(
    { userId: "user-1", prompt: composed, userPrompt: "a paper boat on a pond at dawn" },
    deps,
  );
  assert.equal(result.buffer.toString(), "png");
  assert.equal(state.bodies.length, 2, "exactly one retry");
  assert.equal(state.bodies[0].prompt, composed);
  assert.equal(state.bodies[1].prompt, "a paper boat on a pond at dawn");
  assert.equal(state.finalized, 1, "charged once");
  assert.equal(state.cancelled, 0, "a successful retry is not refunded");
});

test("a moderation 400 on a bare request is not retried, gives the blocked message and code, and is refunded", async () => {
  const { state, deps } = harness(() => MODERATION_400());
  await assert.rejects(
    generateImage({ userId: "user-1", prompt: "a paper boat", userPrompt: "a paper boat" }, deps),
    (error) => {
      assert.equal(error.message, IMAGE_CONTENT_BLOCKED_MESSAGE);
      assert.equal(error.code, "image-content-blocked");
      assert.equal(error.status, 503, "the HTTP status is unchanged");
      return true;
    },
  );
  assert.equal(state.bodies.length, 1, "never retry the person's own words");
  assert.equal(state.finalized, 0);
  assert.equal(state.cancelled, 1, "the reserved credit is refunded");
});

test("a moderation 400 after the bare retry still gives the blocked message, refunded once", async () => {
  const { state, deps } = harness(() => MODERATION_400());
  await assert.rejects(
    generateImage(
      { userId: "user-1", prompt: "draw that", preparePrompt: async () => composeImagePrompt("draw that", "", { context: "the vocab Ana listed" }) },
      deps,
    ),
    (error) => error.code === "image-content-blocked" && error.message === IMAGE_CONTENT_BLOCKED_MESSAGE,
  );
  assert.equal(state.bodies.length, 2);
  assert.equal(state.bodies[1].prompt, "draw that", "the retry is the request as asked, with no expansion around it");
  assert.equal(state.cancelled, 1);
});

test("other upstream errors keep the old message, with no retry and the credit refunded", async () => {
  const { state, deps } = harness(() => Response.json({ error: { message: "upstream-specific failure" } }, { status: 503 }));
  await assert.rejects(
    generateImage({ userId: "user-1", prompt: composeImagePrompt("a boat", "photo"), userPrompt: "a boat" }, deps),
    /Image generation is temporarily unavailable\. Please try again shortly\./,
  );
  assert.equal(state.bodies.length, 1, "no retry for non-moderation failures");
  assert.equal(state.cancelled, 1);
});

test("a non-moderation 400 keeps the old message", async () => {
  const { state, deps } = harness(() => Response.json({ error: { message: "Invalid aspect ratio" } }, { status: 400 }));
  await assert.rejects(
    generateImage({ userId: "user-1", prompt: "a boat", userPrompt: "a boat" }, deps),
    /Image generation is temporarily unavailable\. Please try again shortly\./,
  );
  assert.equal(state.bodies.length, 1);
  assert.equal(state.cancelled, 1);
});

test("the retry never sends more than the longest prompt allowed", async () => {
  const { state, deps } = harness(() => MODERATION_400());
  const long = "a meadow ".repeat(800).trim();
  await assert.rejects(generateImage({ userId: "user-1", prompt: composeImagePrompt(long, "photo"), userPrompt: long }, deps));
  assert.equal(state.bodies.length, 2);
  assert.ok(state.bodies[1].prompt.length <= 2400);
  assert.ok(long.startsWith(state.bodies[1].prompt), "the person's own words, only cut");
});

test("the retry is the same request with only the prompt changed: model, routing, shape and source image", async () => {
  const { state, deps } = harness((attempt) => (attempt === 1 ? MODERATION_400() : SUCCESS()));
  await generateImage({ userId: "user-1", prompt: "make the hat blue. Keep everything else.", userPrompt: "make the hat blue", aspectRatio: "landscape", referenceImage: { buffer: Buffer.from("source"), mimeType: "image/png" } }, deps);
  const [{ prompt: first, ...before }, { prompt: second, ...after }] = state.bodies;
  assert.deepEqual(after, before);
  assert.notEqual(second, first);
  assert.equal(second, "make the hat blue");
});

test("the refusal reaches the app with its own message and code, not as a service outage", async () => {
  const { accessStatus } = await import("../frontend/src/access-status.js");
  const { responseError } = await import("../frontend/src/api.js");
  const { deps } = harness(() => MODERATION_400());
  const error = await generateImage({ userId: "user-1", prompt: "a boat", userPrompt: "a boat" }, deps).catch((caught) => caught);
  assert.equal(accessStatus(error), null, "no 'Temporarily unavailable' banner with a Try again button");
  const shown = responseError({ error: error.message, code: error.code }, error.status);
  assert.equal(shown.message, IMAGE_CONTENT_BLOCKED_MESSAGE);
  assert.equal(shown.code, "image-content-blocked");
  // Both routes answer with that message and code; anything unlisted at 5xx becomes "Something went wrong".
  const { readFileSync } = await import("node:fs");
  for (const file of ["../src/generation/router.js", "../src/chat/router.js"]) {
    assert.match(readFileSync(new URL(file, import.meta.url), "utf8"), /\[[^\]]*"image-edit-failed", ?"image-content-blocked"[^\]]*\]\.includes\(/, file);
  }
});

test("an image the chat model worded is retried with the person's own message", async () => {
  const { state, deps } = harness((attempt) => (attempt === 1 ? MODERATION_400() : SUCCESS()));
  await generateImage({ userId: "user-1", prompt: "A detailed origami boat, dramatic light", userPrompt: "draw me a paper boat", preparePrompt: async (text) => composeImagePrompt(text) }, deps);
  assert.equal(state.bodies[1].prompt, "draw me a paper boat");
});
