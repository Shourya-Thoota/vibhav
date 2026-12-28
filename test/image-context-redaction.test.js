// Context-aware images (2026-11-29): what may leave the conversation for the image model. Personal data and secrets are removed and
// ordinary words and numbers are kept; the prompt is capped with the conversation cut first; only the last few turns are read; the account's
// off switch skips the conversation (and the rewriter); what was sent is what the person is shown; the switch is stored per account, on by
// default, through an additive migration. No provider is called.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import express from "express";

const { redactForImagePrompt } = await import("../src/generation/image-privacy.js");
const handoff = await import("../src/generation/image-handoff.js");
const { composeImagePrompt, MAX_IMAGE_PROMPT_CHARS } = await import("../src/generation/service.js");
const { createPreferencesRouter, preferencesResponse } = await import("../src/profile/preferences.js");

const SECRETS = {
  email: "jane.doe@example.org",
  phone: "+1 (415) 555-0134",
  ukPhone: "020 7946 0958",
  card: "4242 4242 4242 4242",
  cardDashed: "4242-4242-4242-4242",
  ssn: "123-45-6789",
  iban: "GB82 WEST 1234 5698 7654 32",
  ip: "10.0.0.12",
  openaiStyle: "sk-proj-abcdefghij123456",
  github: "ghp_abcdefghijklmnop123456",
  slack: "xoxb-" + "123456789012-abcdefgh",
  aws: "AKIA" + "ABCDEFGHIJKLMNOP",
  bearer: "Bearer abcdef1234567890",
  jwt: "eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0NTY3.SflKxwRJSMeKKF2QT4fw",
  token: "tok_abc123",
  hex: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b",
};

test("personal data and secrets are removed; ordinary words, dates, sizes and counts are kept", () => {
  for (const [kind, secret] of Object.entries(SECRETS)) {
    const out = redactForImagePrompt(`Before ${secret} after`);
    assert.ok(!out.includes(secret), `${kind}: removed (${out})`);
    assert.match(out, /^Before\b.*\bafter$/, `${kind}: the words around it stay`);
  }
  for (const kept of ["A red fox in fresh snow at 3 pm in 2026 with 12 trees", "Draw 4 cats, 1999 vibes, a 1920x1080 poster",
    "the flashcards: photosynthesis - light to energy; mitosis - cell division", "stage_commit and google_drive are words"]) {
    assert.equal(redactForImagePrompt(kept), kept, kept);
  }
});

test("the handoff context, every turn the rewriter reads, the request and the rewrite are all redacted", () => {
  const reply = `A leaf is a solar kitchen. Write to ${SECRETS.email} or use ${SECRETS.token}.`;
  const context = handoff.imageHandoffContext("Make an image of that analogy", [{ role: "assistant", content: reply }]);
  assert.match(context, /solar kitchen/);
  assert.ok(!context.includes(SECRETS.email) && !context.includes(SECRETS.token), context);
  const history = [
    { role: "user", content: `I'm ${SECRETS.email}, card ${SECRETS.card}` },
    { role: "assistant", content: reply },
  ];
  const messages = handoff.imageRewriteMessages(`Draw that analogy for ${SECRETS.phone}`, history);
  const sent = JSON.stringify(messages);
  for (const secret of [SECRETS.email, SECRETS.card, SECRETS.token, SECRETS.phone]) assert.ok(!sent.includes(secret), secret);
  assert.match(sent, /solar kitchen/);
  assert.equal(handoff.cleanRewrite(`Prompt: a kitchen for ${SECRETS.email} with ${SECRETS.openaiStyle}`), "a kitchen for with");
});

test("only the last few turns are read: six", () => {
  assert.equal(handoff.MAX_TURNS, 6);
  const turns = Array.from({ length: 10 }, (_, i) => [{ role: "user", content: `question ${i}` }, { role: "assistant", content: `answer ${i}` }]).flat();
  const body = handoff.imageRewriteMessages("draw that", turns)[1].content;
  assert.equal(body.split("\n").filter((line) => /^(User|Assistant):/.test(line)).length, 6);
  assert.doesNotMatch(body, /question 6\b/);
  assert.match(body, /answer 9\b/);
});

test("the prompt is capped: the conversation is cut first, the request after; the Image page's prompts are unchanged", () => {
  const huge = composeImagePrompt("a fox ".repeat(1000), "photo", { context: "the analogy text ".repeat(500) });
  assert.ok(huge.length <= MAX_IMAGE_PROMPT_CHARS, `${huge.length}`);
  assert.match(huge, /Style: a natural photograph/, "the style survives the cap");
  assert.match(huge, /No watermark, signature, frame or border\./, "the craft brief survives the cap");
  const request = "A lighthouse on a cliff at dusk with gulls";
  const withLongContext = composeImagePrompt(request, "", { context: "word ".repeat(2000) });
  assert.ok(withLongContext.startsWith(`${request}.`), "the request is kept whole; the context gave way");
  assert.ok(withLongContext.length <= MAX_IMAGE_PROMPT_CHARS);
  // A normal Image page prompt: no context, nothing cut, the same words as before.
  assert.equal(composeImagePrompt("a red fox in snow", "watercolor"),
    "a red fox in snow. Style: a watercolor painting with soft layered washes, visible paper grain and gently bleeding edges. Render it with fine detail, one clear focal point, a balanced composition, and natural proportions, well-formed hands and coherent perspective. No watermark, signature, frame or border. Do not add any text, letters or numbers to the image.");
  assert.ok(!composeImagePrompt("draw that", "", { context: `the sun for ${SECRETS.email}` }).includes(SECRETS.email), "context is redacted at the last step too");
});

test("the off switch: the request goes as it is and the rewriter is never called; Vesper is unchanged", async () => {
  let calls = 0;
  const callModel = async () => { calls += 1; return { data: { choices: [{ message: { content: "a long detailed rewritten prompt" } }] } }; };
  const history = [{ role: "assistant", content: "A leaf is a solar kitchen." }];
  assert.deepEqual(await handoff.expandImagePrompt("draw that analogy", history, { callModel, useContext: false }), { prompt: "draw that analogy", context: "", expanded: false });
  assert.equal(calls, 0);
  assert.deepEqual(await handoff.expandImagePrompt("draw that analogy", history, { callModel, modelKey: "vesper" }), { prompt: "draw that analogy", context: "", expanded: false });
  assert.equal(calls, 0);
  const on = await handoff.expandImagePrompt("draw that analogy", history, { callModel });
  assert.equal(on.expanded, true);
  assert.equal(calls, 1);
});

test("what the person is shown is what was sent: the rewrite, or the request with the conversation text; nothing otherwise", () => {
  assert.equal(handoff.imagePromptShown("draw that", { expanded: true, prompt: "a solar kitchen", context: "" }), "a solar kitchen");
  assert.equal(handoff.imagePromptShown("draw that", { expanded: false, prompt: "draw that", context: "A leaf is a solar kitchen" }), "draw that\n\nFrom this conversation: A leaf is a solar kitchen");
  assert.equal(handoff.imagePromptShown("a red fox", { expanded: false, prompt: "a red fox", context: "" }), "");
});

test("the switch is stored per account: on by default, set with true or false only, and the migration only adds a column", async () => {
  const up = await readFile(new URL("../drizzle/0058_image_context_preference.sql", import.meta.url), "utf8");
  assert.match(up, /ADD COLUMN IF NOT EXISTS "image_context" boolean DEFAULT true NOT NULL/);
  assert.doesNotMatch(up.replace(/^--.*$/gm, ""), /\b(DROP|DELETE|UPDATE|TRUNCATE|INSERT)\b/i, "additive only");
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  assert.ok(journal.entries.some((entry) => entry.tag === "0058_image_context_preference"), "in the journal, so the deploy applies it");

  assert.deepEqual(preferencesResponse(null).imageContext, { enabled: true }, "no row: on");
  assert.deepEqual(preferencesResponse({ imageContext: false }).imageContext, { enabled: false });

  const client = new PGlite();
  for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
  const database = drizzle(client);
  const app = express();
  app.use((req, _res, next) => { req.authSession = { user: { id: "prefs-user" } }; next(); });
  app.use("/api/me/preferences", createPreferencesRouter({ database, session: (_req, _res, next) => next(), tierOf: async () => "plus" }));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/me/preferences`;
    const read = async () => (await (await fetch(base)).json()).preferences.imageContext;
    const patch = (body) => fetch(base, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.deepEqual(await read(), { enabled: true }, "on by default");
    assert.equal((await patch({ imageContext: "no" })).status, 400, "only true or false");
    assert.equal((await patch({ imageContext: false })).status, 200);
    assert.deepEqual(await read(), { enabled: false });
    const { rows } = await client.query("SELECT image_context FROM account_preferences WHERE user_id = 'prefs-user'");
    assert.equal(rows[0].image_context, false);
    assert.equal((await patch({ imageContext: true })).status, 200);
    assert.deepEqual(await read(), { enabled: true });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await client.close();
  }
});
