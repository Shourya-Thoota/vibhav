import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

// The lock's history check runs against a real (in-memory) database, so its rules are tested on real rows.
process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
const client = new PGlite();
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db: drizzle(client), pool: { query: (text, params) => client.query(text, params) } } });
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: { requireSession: (_req, res) => res.status(401).end(), loadOptionalSession: (_req, _res, next) => next() },
});
const { hasDefiniteVesperUse, hasHistoricalVesperUse } = await import("../src/chat/repository.js");

// Task 6b (owner decision): a conversation that has ever used Vulcan (model key "vesper") is never moved to a lower-privacy tier. It is
// blocked, not warned: the model switch (PATCH) and the send (POST) both refuse, and the picker puts itself back. Pattern tests over the
// source, in the style of diagrams.test.js and vesper-pro-only.test.js.
const root = path.resolve(import.meta.dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
const router = read("src/chat/router.js");
const app = read("frontend/src/App.jsx");

const MESSAGE = "This conversation uses Vulcan, our strictest privacy tier, so its history stays there. Start a new conversation to use another model.";

test("the PATCH model switch refuses any non-Vulcan model for a conversation with Vulcan history, failing closed, before saving", () => {
  const patchAt = router.indexOf('if (Object.prototype.hasOwnProperty.call(req.body ?? {}, "model")) {');
  assert.ok(patchAt > 0, "the PATCH model branch exists");
  const branch = router.slice(patchAt, router.indexOf("const conversation = await renameConversation(", patchAt));
  assert.match(branch, /if \(resolved\.modelKey !== "vesper" && await hasDefiniteVesperUse\(req\.authSession\.user\.id, req\.params\.id\)\.catch\(\(\) => true\)\) \{\s*return res\.status\(403\)\.json\(\{ error: VESPER_HISTORY_LOCKED_MESSAGE, code: VESPER_HISTORY_LOCKED_CODE \}\);/);
  // After the availability check, before the model is saved.
  const available = branch.indexOf("if (!resolved.available)");
  const guard = branch.indexOf('resolved.modelKey !== "vesper"');
  const save = branch.indexOf("await setConversationModel(");
  assert.ok(available > 0 && available < guard && guard < save, "availability check, then the Vulcan guard, then the save");
});

test("switching TO Vulcan is never blocked: both guards only refuse a model that is not vesper", () => {
  assert.match(router, /resolved\.modelKey !== "vesper" && await hasDefiniteVesperUse/);
  assert.match(router, /if \(conversationId && normalizeModelKey\(finalModelKey\) !== "vesper" && vesperUsed\) \{/);
});

test("the POST send path refuses the same, with the model the turn will really use, before any slot, credit hold or inference", () => {
  // The lock reads positive evidence, failing closed; the broader protection check is read once alongside it.
  assert.match(router, /const vesperUsed = conversationId \? await hasDefiniteVesperUse\(userId, conversationId\)\.catch\(\(\) => true\) : false;/);
  assert.match(router, /const vesperHistory = conversationId \? await hasHistoricalVesperUse\(userId, conversationId\)\.catch\(\(\) => true\) : false;/);
  const sendPath = router.slice(router.indexOf("let conversationId = req.body?.conversationId;"), router.indexOf("conversationId = req.chatUserMessage.conversationId;"));
  assert.equal((sendPath.match(/hasHistoricalVesperUse\(/g) ?? []).length, 1, "the send path reads the protection check once");
  assert.equal((sendPath.match(/hasDefiniteVesperUse\(/g) ?? []).length, 1, "and the lock check once");
  // The final key: a Study conversation is answered by Study.
  assert.match(router, /const finalModelKey = conversationMode === "study" \? STUDY_MODEL_KEY : modelKey;/);
  assert.match(router, /throw new ChatRequestError\(403, VESPER_HISTORY_LOCKED_MESSAGE, VESPER_HISTORY_LOCKED_CODE\);/);
  const guardAt = router.indexOf("const vesperUsed = ");
  const autoAt = router.indexOf('modelKey = brokered.multiplier > 7.0 && (plan === "pro" || plan === "max") ? "vesper" : "lumen";');
  const imageAt = router.indexOf("return generateNaturalLanguageImage(");
  const studyAt = router.indexOf("if (conversationMode === \"study\") modelKey = STUDY_MODEL_KEY;");
  const slotAt = router.indexOf("await holdChatSlot(capacityTierFor(");
  const holdAt = router.indexOf("usageEvent = await reserveUsage(");
  const inferenceAt = router.indexOf("callModelStreaming(");
  assert.ok(autoAt > 0 && autoAt < guardAt, "after auto has chosen the model");
  assert.ok(guardAt < imageAt, "before the image shortcut");
  assert.ok(guardAt < studyAt, "the Study override is applied in the check itself (finalModelKey)");
  assert.ok(guardAt < slotAt, "before the chat slot");
  assert.ok(holdAt > 0 && guardAt < holdAt, "before the credit hold");
  assert.ok(inferenceAt > 0 && guardAt < inferenceAt, "before inference");
});

test("protectedChat keeps its behaviour and reuses the one history read", () => {
  assert.match(router, /let protectedChat = normalizeModelKey\(modelKey\) === "vesper" \|\| isThirdPartyModel\(modelKey\);\n\s*if \(!protectedChat && conversationId\) protectedChat = vesperHistory;/);
});

test("the picker reverts on vesper_history_locked, shows the Vulcan notice, and skips the default-model messages", () => {
  const start = app.indexOf("async function changeModel(nextModel) {");
  const fn = app.slice(start, app.indexOf("async function changeResponseStyle(", start));
  assert.match(fn, /const previousModel = model;/);
  assert.match(fn, /\} catch \(error\) \{\s*(?:\/\/[^\n]*\n\s*)*if \(error\?\.code === "vesper_history_locked"\) \{\s*setModel\(previousModel\);\s*onModelChange\?\.\(previousModel\);\s*userPickedModelRef\.current = false;\s*setVulcanLocked\(true\);\s*return;\s*\}/);
  // A refused send says the same, puts the message back, and offers no Retry (it would be refused again).
  assert.match(app, /const isVulcanLock = err\.code === "vesper_history_locked";\s*if \(isVulcanLock\) setVulcanLocked\(true\);/);
  assert.match(app, /if \(isPlanRestriction \|\| isVulcanLock\) \{\s*setDraft\(content\);/);
  // The revert comes before the preference-save messages.
  assert.ok(fn.indexOf('"vesper_history_locked"') < fn.indexOf("We couldn't update your default model"));
  // api() errors carry the server's code and message.
  assert.match(read("frontend/src/api.js"), /code: data\.code, status/);
});

test("the message names Vulcan, never a vendor, and both guards use it with the same code", () => {
  assert.ok(router.includes(`export const VESPER_HISTORY_LOCKED_MESSAGE = "${MESSAGE}";`));
  assert.ok(router.includes('export const VESPER_HISTORY_LOCKED_CODE = "vesper_history_locked";'));
  assert.match(MESSAGE, /Vulcan/);
  assert.doesNotMatch(MESSAGE, /vesper/i, "the internal key is not shown");
  for (const vendor of ["openai", "gpt", "google", "gemini", "gemma", "anthropic", "claude", "mistral", "deepseek", "qwen", "groq", "openrouter", "meta", "llama", "moonshot", "kimi", "xai", "grok", "z.ai", "glm", "deepinfra", "parasail", "crusoe", "cloudflare"]) {
    assert.doesNotMatch(MESSAGE, new RegExp(`\\b${vendor.replace(".", "\\.")}\\b`, "i"), vendor);
  }
  assert.equal((router.match(/VESPER_HISTORY_LOCKED_MESSAGE/g) ?? []).length, 3, "declared once, used by the PATCH and POST guards");
});

test("the lock decides on positive evidence of Vulcan only; an unlabelled or other-model reply never locks a conversation", async () => {
  const user = "lock-user";
  const conversation = async (model, replies = []) => {
    const [row] = (await client.query("INSERT INTO conversations (user_id, title, model) VALUES ($1, 't', $2) RETURNING id", [user, model])).rows;
    for (const { role = "assistant", metadata } of replies) {
      await client.query("INSERT INTO messages (conversation_id, role, content, metadata) VALUES ($1, $2, 'x', $3)", [row.id, role, JSON.stringify(metadata ?? {})]);
    }
    return row.id;
  };
  // Locked: any message (either role) was Vulcan's, however the key is cased or padded; or, for older history, the conversation is on
  // Vulcan and has a reply not recorded as another model's.
  assert.equal(await hasDefiniteVesperUse(user, await conversation("vesper", [{ role: "user", metadata: { model: "vesper" } }])), true);
  assert.equal(await hasDefiniteVesperUse(user, await conversation("vesper", [{ metadata: undefined }])), true, "an unlabelled reply on a Vulcan conversation may be Vulcan's");
  assert.equal(await hasDefiniteVesperUse(user, await conversation("lumen", [{ metadata: { model: "vesper" } }])), true);
  assert.equal(await hasDefiniteVesperUse(user, await conversation("lumen", [{ role: "user", metadata: { model: " Vesper " } }])), true);
  // Not locked: Vulcan only chosen in the picker, with nothing sent to it (an empty conversation, or one whose replies are all another
  // model's). The broader protection check still treats both as Vulcan's.
  const chosenOnly = await conversation("vesper");
  assert.equal(await hasDefiniteVesperUse(user, chosenOnly), false, "choosing Vulcan without sending never locks");
  assert.equal(await hasHistoricalVesperUse(user, chosenOnly), true);
  const chosenAfterLumen = await conversation("vesper", [{ role: "user" }, { metadata: { model: "lumen" } }]);
  assert.equal(await hasDefiniteVesperUse(user, chosenAfterLumen), false, "a Lumen conversation where Vulcan was only chosen can switch back");
  assert.equal(await hasHistoricalVesperUse(user, chosenAfterLumen), true);
  // Not locked: replies with no model label (app-written replies, replies saved before models were recorded), or another model.
  const unlabelled = await conversation("lumen", [{ metadata: undefined }, { metadata: { sources: [] } }]);
  assert.equal(await hasDefiniteVesperUse(user, unlabelled), false);
  assert.equal(await hasHistoricalVesperUse(user, unlabelled), true, "the broader protection check still protects it, as before");
  assert.equal(await hasDefiniteVesperUse(user, await conversation("glm-5.3", [{ metadata: { model: "glm-5.3" } }])), false);
  assert.equal(await hasDefiniteVesperUse(user, await conversation("tecton", [{ metadata: { model: "tecton" } }])), false);
  assert.equal(await hasDefiniteVesperUse(user, await conversation("study", [{ metadata: { model: "study" } }])), false);
  // Scoped to the owner; an id that is not a conversation id is not locked.
  assert.equal(await hasDefiniteVesperUse("someone-else", await conversation("vesper", [{ metadata: { model: "vesper" } }])), false);
  assert.equal(await hasDefiniteVesperUse(user, "not-a-uuid"), false);
  // A read error throws, so the callers' .catch(() => true) locks (fails closed).
  await client.query("ALTER TABLE messages RENAME TO messages_hidden");
  try {
    await assert.rejects(hasDefiniteVesperUse(user, await conversation("lumen")));
  } finally {
    await client.query("ALTER TABLE messages_hidden RENAME TO messages");
  }
});
