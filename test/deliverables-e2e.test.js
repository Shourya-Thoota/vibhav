// Acceptance: one chat request for an illustrated biology packet with two generated pictures embedded in an editable DOCX, plus a separate
// teacher answer key (generation/deliverables.js). Real chat stream, picture and document pipelines, DOCX rendering, storage, metering
// and downloads; only model output, authentication and the database transport use fixtures.
import {writeFile, mkdir} from "node:fs/promises";
import JSZip from "jszip";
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
const {buildDocumentPlan} = await import("../src/generation/document-plan.js");

// The two pictures the image model "draws": distinct, real PNGs, so the test can find each one, byte for byte, inside the DOCX.
const pictureFor = (index) => sharp({ create: { width: 640, height: 400, channels: 3, background: index ? { r: 30, g: 110, b: 160 } : { r: 40, g: 140, b: 90 } } })
  .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><circle cx="${200 + index * 240}" cy="200" r="90" fill="#f5f0dc"/></svg>`) }]).png().toBuffer();
const PICTURES = [await pictureFor(0), await pictureFor(1)];
// A third picture, for a request that asks for three.
const THIRD_PICTURE = await sharp({ create: { width: 640, height: 400, channels: 3, background: { r: 150, g: 70, b: 40 } } }).png().toBuffer();

// The writer, scripted by what it is asked for: the student packet (structured questions, two illustration figures), its separate key
// (from the packet's own plan), and the review. `script.key` can make the key's writer fail.
let drafts, reviews, imageCalls, script;
// The reviewer judges from what it is given and nothing else, so it can reject a draft. Told which file it holds, it checks that file's
// rule. Not told, all it has is the person's request: a document with answers breaks "Do not include answers in the worksheet".
const HAS_ANSWERS = /MARKER|\b1\. [A-D], /;
// A fact in the passage is judged by the rule it is given: a reviewer told to refuse any hint that reveals an answer refuses the fact too.
const PASSAGE_FACT = "Mercury is the planet closest to the Sun.";
function reviewed(input, system) {
  const scripted = script.review?.(input, reviews.length);
  if (scripted) { reviews.push({ role: input.file?.role ?? null, valid: scripted.valid, input, system }); return scripted; }
  const answers = HAS_ANSWERS.test(JSON.stringify(input.document));
  const role = input.file?.role;
  const tooStrict = role === "student-worksheet" && /hint that reveals an answer/.test(system) && JSON.stringify(input.document).includes(PASSAGE_FACT);
  const valid = tooStrict ? false : role === "teacher-answer-key" ? answers : role === "student-worksheet" ? !answers : !(answers && /do not include answers/i.test(input.request));
  reviews.push({ role: role ?? null, answers, valid, input, system });
  return { valid, reason: valid ? "ok" : "REVIEW-PROSE the answers do not match the request" };
}
const studentPlan = {
  title: "Biology review: cells and transport", kind: "worksheet",
  sections: [
    { heading: "Cell structure", body: "Plant and animal cells share a nucleus, cytoplasm and a cell membrane. Plant cells also have a cell wall and chloroplasts. Use Figure 1 for questions 1 and 2.",
      figures: [{ kind: "illustration", prompt: "Textbook cutaway of a plant cell with a cell wall, chloroplasts and a large vacuole, no lettering.", caption: "A plant cell" }] },
    { heading: "Diffusion and osmosis", body: "Water moves across a partially permeable membrane from a dilute solution to a more concentrated one. Use Figure 2 for questions 3 and 4.",
      figures: [{ kind: "illustration", prompt: "Simple diagram of water molecules crossing a membrane between two solutions, no lettering.", caption: "Osmosis across a membrane" }] },
  ],
};
const questions = [
  { prompt: "Which structure in Figure 1 carries out photosynthesis?", options: ["Nucleus", "Chloroplast", "Cell membrane", "Vacuole"], points: 1 },
  { prompt: "Name one structure found in plant cells but not in animal cells.", options: [], points: 2 },
  { prompt: "In Figure 2, which way does water move overall?", options: ["Into the dilute solution", "Into the concentrated solution", "It does not move", "Both ways equally"], points: 1 },
  { prompt: "Explain why a plant cell placed in pure water does not burst.", options: [], points: 2 },
];
const keyPlan = { title: "Biology review: cells and transport — answer key", kind: "general", sections: [
  { heading: "Answers", body: "1. B, Chloroplast.\n2. Cell wall (or chloroplast, or large permanent vacuole).\n3. B, Into the concentrated solution.\n4. The cell wall resists the pressure of the water entering, so the cell becomes turgid instead of bursting. KEY-MARKER" },
  { heading: "Scoring", body: "Questions 1 and 3: 1 point each. Questions 2 and 4: 2 points each; award 1 point for a partly correct reason." },
] };
// The solar-system worksheet (production, 2026-12-15): three illustrations, eight multiple-choice and four short-answer questions.
const solarPlan = {
  title: "Exploring the Solar System", kind: "worksheet",
  sections: [["The planets", "Eight planets travel around the Sun. Use Figure 1 to compare them."], ["The asteroid belt", "Rocky bodies travel between Mars and Jupiter. Use Figure 2."], ["Comets", "Comets are icy bodies from the outer solar system. Use Figure 3."]]
    .map(([heading, body]) => ({ heading, body, figures: [{ kind: "illustration", prompt: `Textbook illustration of ${heading.toLowerCase()}, no lettering.`, caption: heading }] })),
  questions: [
    ...[["Which planet is closest to the Sun?", ["Venus", "Mercury", "Earth", "Mars"]], ["Which planet is the largest?", ["Saturn", "Neptune", "Jupiter", "Uranus"]],
      ["Which planet has the most extensive rings?", ["Jupiter", "Saturn", "Uranus", "Mars"]], ["Which planet is known as the red planet?", ["Mars", "Venus", "Neptune", "Earth"]],
      ["Which body grows a tail near the Sun?", ["Asteroid", "Moon", "Comet", "Planet"]], ["Which planet is farthest from the Sun?", ["Uranus", "Neptune", "Saturn", "Mars"]],
      ["Which object is at the center of the solar system?", ["Earth", "The Moon", "The Sun", "Jupiter"]], ["Which planet do we live on?", ["Earth", "Mars", "Venus", "Mercury"]],
    ].map(([prompt, options]) => ({ prompt, options, points: 1 })),
    ...["Name the four inner planets.", "Explain why Jupiter is called a gas giant.", "Compare the asteroid belt with the Kuiper Belt.", "Describe how the solar system formed."].map((prompt) => ({ prompt, options: [], points: 2 })),
  ],
};
const solarKeyPlan = { title: "Exploring the Solar System: answer key", kind: "general", sections: [{ heading: "Answers",
  body: "1. B, Mercury.\n2. C, Jupiter.\n3. B, Saturn.\n4. A, Mars.\n5. C, Comet.\n6. B, Neptune.\n7. C, The Sun.\n8. A, Earth.\n9. Mercury, Venus, Earth and Mars.\n10. It is mostly hydrogen and helium with no solid surface.\n11. The belt is rocky and lies between Mars and Jupiter; the Kuiper Belt is icy and lies beyond Neptune.\n12. Gravity pulled a cloud of gas and dust together. SOLAR-KEY-MARKER" }] };
mock.module(new URL("../src/generation/service.js", import.meta.url).href, {
  namedExports: {
    ...realGeneration,
    generateDocument: (args, deps) => realGeneration.generateDocument(args, {
      ...deps, buildPlan: (request, hooks) => buildDocumentPlan(request, { ...hooks,
        callModel: async (_model, messages) => {
          const input = JSON.parse(messages.at(-1).content);
          let result;
          if (input.document) result = reviewed(input, messages[0].content);
          else if (messages[0].content.startsWith("For a student assessment")) {
            drafts.push({ kind: "student", input });
            result = { ...structuredClone(studentPlan), questions };
            const attempt = drafts.filter((entry) => entry.kind === "student").length;
            if (script.student === "solar") result = structuredClone(solarPlan);
            script.edit?.(result, attempt);
            // How production's writer went wrong (P0, 2026-12-15): an answer key in the student copy, or an answer stated inline.
            if (script.student === "answer-key-section") result.sections.push({ heading: "Answer key", body: "1. B, Chloroplast.\n2. Cell wall.\n3. B.\n4. The cell wall resists the pressure. LEAK-MARKER" });
            if (script.student === "inline-answer" && attempt === 1) result.sections[0] = { ...result.sections[0], body: result.sections[0].body + " The correct answer is B for question 1. LEAK-MARKER" };
            if (script.student === "always-leaks") result.sections[0] = { ...result.sections[0], body: result.sections[0].body + " The correct answer is B for question 1. LEAK-MARKER" };
          }
          else if (input.priorDocument) {
            drafts.push({ kind: "key", input });
            if (script.key === "fail") return { data: { choices: [{ message: { content: "not json" }, finish_reason: "stop" }] } };
            if (script.key === "hold") { script.holding?.(); await script.release; throw Object.assign(new Error("The operation was aborted."), { name: "AbortError" }); }
            if (script.key === "pause") { script.holding?.(); await script.release; }
            result = script.student === "solar" ? solarKeyPlan : keyPlan;
            // A key that repeats the questions and answers none of them.
            if (script.key === "no-answers") result = { title: "DRAFT-PROSE questions again", kind: "general", sections: [{ heading: "Questions", body: input.priorDocument.questions.map((item, index) => `${index + 1}. ${item.prompt}`).join("\n") }] };
          } else { drafts.push({ kind: "other", input }); result = structuredClone(studentPlan); }
          return { data: { choices: [{ message: { content: JSON.stringify(result) }, finish_reason: "stop" }], usage: { prompt_tokens: 75, completion_tokens: 200 } } };
        } }),
    }),
    generateImage: (args) => realGeneration.generateImage(args, { fetchImpl: async (_url, init) => {
      const index = imageCalls.length;
      imageCalls.push(JSON.parse(init.body));
      return Response.json({ data: [{ b64_json: (index === 2 ? THIRD_PICTURE : PICTURES[index % 2]).toString("base64") }], usage: { cost: 0 } });
    } }),
  },
});
const { config } = await import("../src/config.js");
const { subscriptions, usageEvents, creditLedger } = await import("../src/db/schema.js");
const {getCreditBalance}=await import("../src/usage/service.js");
config.moderationApiKey = "fixture-moderation-key";
config.moderationDataPolicyApproved = true;
const { resetRoutePolicyStateForTests } = await import("../src/chat/route-policy-guard.js");
resetRoutePolicyStateForTests("moderation", { status: "verified", reason: "verified", model: config.moderationModel,
  hosts: "amazon-bedrock/us-east-2", checkedAt: Date.now(), evidence: null,
  allowedHosts: ["Amazon Bedrock"], verifiedHosts: ["amazon-bedrock/us-east-2"], positiveEvidence: false });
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
const { chatRouter, chatAbuseGuard } = await import("../src/chat/router.js");

const {createUserSkill}=await import("../src/skills/service.js");
verifyRoutesBeforeEachTest();
async function fixture(t, userId, { tier = "plus" } = {}) {
  chatAbuseGuard.reset();
  imageCalls = []; drafts = []; reviews = []; script = {};

  const outbound = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("http://127.0.0.1")) return realFetch(url, init);
    outbound.push(String(url));
    if (String(url) === config.moderationApiUrl) {
      return Response.json({ model: config.moderationModel, provider: "Amazon Bedrock",
        choices: [{ message: { content: '{"flagged":false,"category":"none"}' } }] });
    }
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
  return { base, stream, outbound, get: (url, owner=userId) => fetch(base+url, {headers:{"x-test-user":owner}}) };
}

const PACKET_REQUEST = "Create an illustrated biology review packet with two original generated images embedded in an editable DOCX, plus a separate teacher answer key.";
const docx = async (app, file, owner) => {
  const response = await app.get(file.downloadUrl, owner);
  assert.equal(response.status, 200, file.name);
  const zip = await JSZip.loadAsync(Buffer.from(await response.arrayBuffer()), { checkCRC32: true });
  const xml = await zip.file("word/document.xml").async("string");
  return { zip, xml, text: xml.replace(/<[^>]+>/g, ""), media: zip.file(/^word\/media\//) };
};
const documentRows = (userId) => client.query("SELECT model, count(*)::int AS n FROM usage_events WHERE user_id=$1 AND model IN ('__image__','__document__') GROUP BY model ORDER BY model", [userId]).then((r) => r.rows);

test("acceptance: the packet with two generated pictures in an editable DOCX and its separate answer key come back together", async (t) => {
  const userId = "packet-accept";
  const app = await fixture(t, userId, { tier: "max" });
  const result = await app.stream({ message: PACKET_REQUEST });
  assert.equal(result.error, null, JSON.stringify(result.error));
  const data = result.complete;
  assert.equal(data.files?.length, 2, data.reply);
  const [packetFile, keyFile] = data.files;
  assert.equal(data.attachment.id, packetFile.id, "the packet is the reply's main file");
  for (const file of data.files) assert.match(file.name, /\.docx$/);
  assert.match(data.reply, /with 2 figures/);
  assert.match(data.reply, /also created the answer key as a separate/);
  assert.equal(data.missingDeliverables, undefined);

  // Two real pictures were generated, once each, and both are inside the packet as embedded images, byte for byte.
  assert.equal(imageCalls.length, 2);
  const packet = await docx(app, packetFile);
  assert.equal((packet.xml.match(/<a:blip r:embed=/g) ?? []).length, 2, "two embedded pictures");
  const embedded = await Promise.all(packet.media.map((entry) => entry.async("nodebuffer").then((png) => sharp(png).removeAlpha().raw().toBuffer())));
  for (const original of PICTURES) {
    const raw = await sharp(original).removeAlpha().raw().toBuffer();
    assert.ok(embedded.some((buffer) => buffer.equals(raw)), "each generated picture is embedded unchanged");
  }
  assert.match(packet.text, /A plant cell/);
  assert.match(packet.text, /Osmosis across a membrane/);
  assert.match(packet.text, /Which structure in Figure 1 carries out photosynthesis/);
  assert.doesNotMatch(packet.text, /KEY-MARKER|placeholder|not included|omitted/i, "the student copy holds no answers and no missing-figure notes");

  // The key is its own editable DOCX, made from the packet's own questions.
  const key = await docx(app, keyFile);
  // DELIVERABLES_OUTPUT=<dir> keeps both files for a person to open and check.
  if (process.env.DELIVERABLES_OUTPUT) {
    await mkdir(process.env.DELIVERABLES_OUTPUT, { recursive: true });
    for (const [file, name] of [[packetFile, "packet.docx"], [keyFile, "answer-key.docx"]]) {
      await writeFile(path.join(process.env.DELIVERABLES_OUTPUT, name), Buffer.from(await (await app.get(file.downloadUrl)).arrayBuffer()));
    }
  }
  assert.match(key.text, /KEY-MARKER/);
  assert.match(key.text, /Chloroplast/);
  assert.equal(key.media.length, 0, "the key makes no pictures");
  const keyDraft = drafts.find((entry) => entry.kind === "key");
  assert.ok(keyDraft, "the key was written");
  assert.match(JSON.stringify(keyDraft.input.priorDocument), /Which structure in Figure 1 carries out photosynthesis/);
  assert.deepEqual(drafts.map((entry) => entry.kind), ["student", "key"], "packet first, then its key; nothing else");

  // Owner-only downloads.
  for (const file of data.files) assert.equal((await app.get(file.downloadUrl, "someone-else")).status, 404);

  // Metering: two documents and two pictures, each counted once.
  assert.deepEqual(await documentRows(userId), [{ model: "__document__", n: 2 }, { model: "__image__", n: 2 }]);
  assert.equal(await getCreditBalance(userId), 0);

  // Progress named which file was being made, without internals.
  const fileSteps = result.statuses.filter((status) => status.file);
  assert.ok(fileSteps.some((status) => status.file.index === 1 && status.file.total === 2 && status.file.label === "document"));
  assert.ok(fileSteps.some((status) => status.file.index === 2 && status.file.label === "answer key"));
  assert.doesNotMatch(JSON.stringify(result.statuses), /fixture|openrouter|model|prompt/i);

  // Reopened, the reply still lists both files, packet first.
  const reopened = await (await app.get(`/api/chat/conversations/${data.conversationId}`)).json();
  const reply = reopened.history.find((message) => message.role === "assistant");
  assert.deepEqual(reply.files.map((file) => file.id), [packetFile.id, keyFile.id]);
  assert.equal(reply.attachment.id, packetFile.id);
});

test("pictures turned off in Settings: the reason and the fix are named, nothing is made and nothing is charged", async (t) => {
  const userId = "packet-images-off";
  const app = await fixture(t, userId, { tier: "max" });
  const { accountPreferences: userPreferences } = await import("../src/db/schema.js");
  await db.insert(userPreferences).values({ userId, imageContext: false }).onConflictDoUpdate({ target: userPreferences.userId, set: { imageContext: false } });
  const result = await app.stream({ message: PACKET_REQUEST });
  const reply = result.complete?.reply ?? result.error?.error ?? "";
  assert.match(reply, /"Use this conversation for images" is off in Settings → Personalization/);
  assert.match(reply, /without pictures/);
  assert.match(reply, /No document was delivered/);
  assert.equal(result.complete?.attachment, undefined);
  assert.equal(imageCalls.length, 0);
  assert.deepEqual(drafts, []);
  assert.equal((await client.query("SELECT count(*)::int n FROM attachments WHERE user_id=$1", [userId])).rows[0].n, 0);
  assert.deepEqual(await documentRows(userId), []);
});

test("a Vulcan conversation names why pictures can't be made there", async (t) => {
  const app = await fixture(t, "packet-vulcan", { tier: "max" });
  const result = await app.stream({ message: PACKET_REQUEST, model: "vesper" });
  const reply = result.complete?.reply ?? result.error?.error ?? "";
  assert.match(reply, /uses Vulcan/);
  assert.match(reply, /Start a new conversation with another model/);
  assert.equal(imageCalls.length, 0);
});

test("when the key can't be made, the packet is still delivered and the reply says exactly what is missing", async (t) => {
  const userId = "packet-key-fails";
  const app = await fixture(t, userId, { tier: "max" });
  script.key = "fail";
  const result = await app.stream({ message: PACKET_REQUEST });
  assert.equal(result.error, null, JSON.stringify(result.error));
  const data = result.complete;
  assert.ok(data.attachment?.id);
  assert.equal(data.files, undefined, "only the packet");
  assert.deepEqual(data.missingDeliverables, [{ id: "key", label: "answer key" }]);
  assert.match(data.reply, /The separate answer key was not created\./);
  assert.match(data.reply, /Ask for the answer key again/);
  assert.doesNotMatch(data.reply, /also created the answer key/);
  const packet = await docx(app, data.attachment);
  assert.equal((packet.xml.match(/<a:blip r:embed=/g) ?? []).length, 2);
  const stored = (await client.query("SELECT count(*)::int n FROM attachments WHERE user_id=$1 AND kind='generated-file'", [userId])).rows[0].n;
  assert.equal(stored, 1, "no key file was stored");
});

test("talking about documents, pictures or search in a software brief makes nothing", async (t) => {
  const userId = "packet-discussion";
  const app = await fixture(t, userId, { tier: "max" });
  const result = await app.stream({ message: "P0: fix multi-tool orchestration. Users can request a DOCX with two generated images and a separate answer key; implement the pipeline in our API and add regression tests." });
  assert.equal(result.complete?.attachment ?? null, null);
  assert.equal(imageCalls.length, 0);
  assert.deepEqual(drafts, []);
});

test("cancelling while the key is being written: nothing is delivered, no file is left behind, and no document is charged", async (t) => {
  const userId = "packet-cancel";
  const app = await fixture(t, userId, { tier: "plus" });
  // One purchased credit, and the plan's included documents already used: each document now costs a credit, so a charge would show.
  await db.insert(usageEvents).values(Array.from({ length: 20 }, () => ({ userId, model: "__document__" })));
  await db.insert(creditLedger).values({ userId, credits: 3, kind: "stripe_purchase", externalReference: "stripe_checkout:cs_test_cancel" });
  const before = await getCreditBalance(userId);
  let release; script.release = new Promise((resolve) => { release = resolve; });
  const holding = new Promise((resolve) => { script.holding = resolve; });
  script.key = "hold";
  const response = await fetch(`${app.base}/api/chat/stream`, { method: "POST", headers: { "Content-Type": "application/json", "x-test-user": userId }, body: JSON.stringify({ model: "lumen", message: PACKET_REQUEST }) });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let replyId = null;
  while (!replyId) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    replyId = text.match(/event: reply\ndata: (\{[^\n]+\})/)?.[1] && JSON.parse(text.match(/event: reply\ndata: (\{[^\n]+\})/)[1]).replyId;
  }
  assert.ok(replyId, "the reply can be stopped");
  await holding;
  assert.equal((await client.query("SELECT count(*)::int n FROM attachments WHERE user_id=$1 AND kind='generated-file'", [userId])).rows[0].n, 1, "the packet was made before the stop");
  const stop = await fetch(`${app.base}/api/chat/replies/${replyId}/stop`, { method: "POST", headers: { "x-test-user": userId } });
  assert.equal(stop.status, 200);
  release();
  for (;;) { const { value, done } = await reader.read(); if (done) break; text += decoder.decode(value, { stream: true }); }
  assert.doesNotMatch(text, /event: complete[\s\S]*"files"/, "no reply with files");
  assert.equal((await client.query("SELECT count(*)::int n FROM attachments WHERE user_id=$1 AND kind='generated-file'", [userId])).rows[0].n, 0, "the packet made before the stop is removed");
  assert.equal(await getCreditBalance(userId), before, "no document credit was taken");
  const files = (await client.query("SELECT count(*)::int n FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.user_id=$1 AND m.role='assistant' AND m.content LIKE '%created your%'", [userId])).rows[0].n;
  assert.equal(files, 0, "no reply claims the files were made");
});

// P0 2026-12-15, the exact production request: "Create a biology review DOCX with two original images and a separate answer key." failed
// with "The student draft included answers that were meant to be separate. No document was delivered." The acceptance test above always
// scripted a clean student draft, so the rejection path was never exercised. Here the writer leaks answers the two ways it did.
const PRODUCTION_REQUEST = "Create a biology review DOCX with two original images and a separate answer key.";
async function deliveredCleanly(app, userId, result) {
  assert.equal(result.error, null, JSON.stringify(result.error));
  const data = result.complete;
  assert.equal(data.files?.length, 2, data.reply);
  const packet = await docx(app, data.files[0]);
  assert.equal((packet.xml.match(/<a:blip r:embed=/g) ?? []).length, 2, "both pictures are in the student packet");
  assert.match(packet.text, /Which structure in Figure 1 carries out photosynthesis/);
  assert.doesNotMatch(packet.text, /LEAK-MARKER|KEY-MARKER|answer key|correct answer is/i, "the student packet holds no answers");
  const key = await docx(app, data.files[1]);
  assert.match(key.text, /KEY-MARKER/);
  assert.match(JSON.stringify(drafts.find((entry) => entry.kind === "key").input.priorDocument), /Which structure in Figure 1 carries out photosynthesis/, "the key answers the packet's own questions");
  assert.equal(imageCalls.length, 2, "two pictures, made once each");
  assert.deepEqual(await documentRows(userId), [{ model: "__document__", n: 2 }, { model: "__image__", n: 2 }], "charged once per file and picture");
}

test("production request: an answer key the writer put in the student copy is taken out, and both files are delivered", async (t) => {
  const userId = "packet-leaked-key-section";
  const app = await fixture(t, userId, { tier: "max" });
  script.student = "answer-key-section";
  await deliveredCleanly(app, userId, await app.stream({ message: PRODUCTION_REQUEST }));
  assert.equal(drafts.filter((entry) => entry.kind === "student").length, 1, "corrected without another draft");
});

test("production request: an answer stated inside the student copy sends the writer round again, told why, and the pictures are reused", async (t) => {
  const userId = "packet-inline-answer";
  const app = await fixture(t, userId, { tier: "max" });
  script.student = "inline-answer";
  await deliveredCleanly(app, userId, await app.stream({ message: PRODUCTION_REQUEST }));
  const students = drafts.filter((entry) => entry.kind === "student");
  assert.equal(students.length, 2);
  assert.match(students[1].input.retryFeedback, /rejected: The student draft included answers that were meant to be separate/);
  assert.match(students[1].input.retryFeedback, /answer key is written afterwards from the same questions/);
});

test("production request: a writer that keeps leaking answers is stopped after bounded attempts, nothing is delivered or charged", async (t) => {
  const userId = "packet-always-leaks";
  const app = await fixture(t, userId, { tier: "max" });
  script.student = "always-leaks";
  const result = await app.stream({ message: PRODUCTION_REQUEST });
  const reply = result.complete?.reply ?? result.error?.error ?? "";
  assert.match(reply, /answers that were meant to be separate/);
  assert.ok(drafts.filter((entry) => entry.kind === "student").length <= 3, "bounded");
  assert.equal((await client.query("SELECT count(*)::int n FROM attachments WHERE user_id=$1 AND kind='generated-file'", [userId])).rows[0].n, 0);
  assert.deepEqual((await documentRows(userId)).filter((row) => row.model === "__document__"), [], "no document charged");
});

// Production, 2026-12-15: the worksheet came back alone, and the reply did not say the answers were missing. The request never says "answer
// key", so the planner asked for one file. The last sentence is the one production was sent.
const SOLAR_REQUEST = "Create an editable Word worksheet about the solar system for seventh graders. Include three original illustrations, eight multiple-choice questions and four short-answer questions. Put all answers in a separate editable Word document.";
async function solarWorksheet(app, file) {
  const worksheet = await docx(app, file);
  assert.equal((worksheet.xml.match(/<a:blip r:embed=/g) ?? []).length, 3, "three embedded pictures");
  assert.match(worksheet.text, /Which planet is closest to the Sun\?/);
  assert.match(worksheet.text, /Describe how the solar system formed\./);
  assert.doesNotMatch(worksheet.text, /SOLAR-KEY-MARKER|answer key/i, "the worksheet holds no answers");
  assert.equal(imageCalls.length, 3, "three pictures, made once each");
}

test("production request: \"Put all answers in a separate editable Word document.\" returns the worksheet and its key in one reply", async (t) => {
  const userId = "solar-both";
  const app = await fixture(t, userId, { tier: "max" });
  script.student = "solar";
  const result = await app.stream({ message: SOLAR_REQUEST });
  assert.equal(result.error, null, JSON.stringify(result.error));
  const data = result.complete;
  assert.equal(data.files?.length, 2, data.reply);
  for (const file of data.files) assert.match(file.name, /\.docx$/);
  assert.match(data.reply, /also created the answer key as a separate/);
  assert.equal(data.missingDeliverables, undefined);
  await solarWorksheet(app, data.files[0]);
  const key = await docx(app, data.files[1]);
  assert.match(key.text, /SOLAR-KEY-MARKER/);
  assert.equal(key.media.length, 0, "the key makes no pictures");
  assert.match(JSON.stringify(drafts.find((entry) => entry.kind === "key").input.priorDocument), /Which planet is closest to the Sun\?/, "the key answers the worksheet's own questions");
  assert.deepEqual(await documentRows(userId), [{ model: "__document__", n: 2 }, { model: "__image__", n: 3 }]);
  const reopened = await (await app.get(`/api/chat/conversations/${data.conversationId}`)).json();
  assert.deepEqual(reopened.history.find((message) => message.role === "assistant").files.map((file) => file.id), data.files.map((file) => file.id), "both are still there after reopening");
});

test("production request: when the separate answers can't be made, the worksheet is kept and the reply says the key is missing", async (t) => {
  const userId = "solar-key-fails";
  const app = await fixture(t, userId, { tier: "max" });
  Object.assign(script, { student: "solar", key: "fail" });
  const result = await app.stream({ message: SOLAR_REQUEST });
  assert.equal(result.error, null, JSON.stringify(result.error));
  const data = result.complete;
  assert.ok(data.attachment?.id, data.reply);
  assert.equal(data.files, undefined, "only the worksheet");
  assert.deepEqual(data.missingDeliverables, [{ id: "key", label: "answer key" }]);
  assert.match(data.reply, /The separate answer key was not created\./);
  await solarWorksheet(app, data.attachment);
  assert.deepEqual(await documentRows(userId), [{ model: "__document__", n: 1 }, { model: "__image__", n: 3 }], "the missing key is not charged");
  const reopened = await (await app.get(`/api/chat/conversations/${data.conversationId}`)).json();
  assert.match(reopened.history.find((message) => message.role === "assistant").content, /The separate answer key was not created\./, "still said after reopening");
});

// Production, 2026-12-15, word for word: "Do not include answers in the worksheet." cancelled the key that the next sentence asks for.
const EXACT_PROMPT = "Create an editable Word worksheet about the solar system. Include a short reading passage, exactly 3 illustrations, 8 multiple-choice questions, and 4 short-answer questions. Make every question answerable from the passage or illustrations. Do not include answers in the worksheet. Put all answers in a separate editable Word document.";
const reopenedReply = async (app, conversationId) => (await (await app.get(`/api/chat/conversations/${conversationId}`)).json()).history.find((message) => message.role === "assistant");

test("exact production prompt: the worksheet and its key are both downloadable after reopening, and the worksheet holds no answers", async (t) => {
  const userId = "exact-both";
  const app = await fixture(t, userId, { tier: "max" });
  script.student = "solar";
  const result = await app.stream({ message: EXACT_PROMPT });
  assert.equal(result.error, null, JSON.stringify(result.error));
  const data = result.complete;
  assert.equal(data.files?.length, 2, data.reply);
  assert.equal(data.missingDeliverables, undefined);
  assert.doesNotMatch(data.reply, /did not make|was not created/);
  const reply = await reopenedReply(app, data.conversationId);
  assert.deepEqual(reply.files.map((file) => file.id), data.files.map((file) => file.id));
  // Downloaded from the reopened conversation, not from the live reply.
  await solarWorksheet(app, reply.files[0]);
  const worksheet = await docx(app, reply.files[0]);
  for (const answer of [/hydrogen and helium/i, /lies beyond Neptune/i, /cloud of gas and dust/i, /correct answer/i, /1\. B, Mercury/]) assert.doesNotMatch(worksheet.text, answer);
  const key = await docx(app, reply.files[1]);
  assert.match(key.text, /SOLAR-KEY-MARKER/);
  assert.match(key.text, /hydrogen and helium/);
  assert.equal(key.media.length, 0);
  assert.deepEqual(await documentRows(userId), [{ model: "__document__", n: 2 }, { model: "__image__", n: 3 }]);
  assert.equal(await getCreditBalance(userId), 0);
});

test("exact production prompt: a failed key keeps the worksheet, names what is missing, and takes no allowance or credit for the key", async (t) => {
  const userId = "exact-key-fails";
  const app = await fixture(t, userId, { tier: "plus" });
  // The included documents are used up, so every charged document takes one purchased credit and a charge for the key would show.
  await db.insert(usageEvents).values(Array.from({ length: 20 }, () => ({ userId, model: "__document__" })));
  await db.insert(creditLedger).values({ userId, credits: 3, kind: "stripe_purchase", externalReference: "stripe_checkout:cs_test_exact_key" });
  const before = await getCreditBalance(userId);
  Object.assign(script, { student: "solar", key: "fail" });
  const result = await app.stream({ message: EXACT_PROMPT });
  assert.equal(result.error, null, JSON.stringify(result.error));
  const data = result.complete;
  assert.deepEqual(data.missingDeliverables, [{ id: "key", label: "answer key" }], data.reply);
  const reply = await reopenedReply(app, data.conversationId);
  assert.match(reply.content, /The separate answer key was not created\./);
  assert.equal(reply.attachment.id, data.attachment.id);
  await solarWorksheet(app, reply.attachment);
  assert.equal((await documentRows(userId)).find((row) => row.model === "__document__").n, 21, "one document counted: the worksheet");
  assert.equal(await getCreditBalance(userId), before - 1, "one credit, for the worksheet; none for the key");
});

// Production, 2026-12-15, the second send of the same prompt: the worksheet was delivered, two complete key drafts were written, and both were
// refused. Nothing told the writer or the reviewer that this file was the key, and the request says "Do not include answers in the worksheet."
test("exact production prompt: the writer and the reviewer are both told which file they hold", async (t) => {
  const app = await fixture(t, "exact-roles", { tier: "max" });
  script.student = "solar";
  const { error, complete } = await app.stream({ message: EXACT_PROMPT });
  assert.equal(error, null, JSON.stringify(error));
  assert.equal(complete.files?.length, 2, complete.reply);
  assert.deepEqual(drafts.map(({ kind, input }) => [kind, input.file?.role]), [["student", "student-worksheet"], ["key", "teacher-answer-key"]]);
  assert.deepEqual(reviews.map(({ role, answers, valid }) => ({ role, answers, valid })), [
    { role: "student-worksheet", answers: false, valid: true },
    { role: "teacher-answer-key", answers: true, valid: true },
  ], "the worksheet omits the answers and the key includes them");
  // The person's own words still reach both, unchanged.
  for (const { input } of [...drafts, ...reviews]) assert.ok(input.request.startsWith(EXACT_PROMPT));
});

test("a key with no answers in it is refused: the worksheet is kept, the key is not charged, and only a category is logged", async (t) => {
  const userId = "exact-key-rejected";
  const app = await fixture(t, userId, { tier: "plus" });
  await db.insert(usageEvents).values(Array.from({ length: 20 }, () => ({ userId, model: "__document__" })));
  await db.insert(creditLedger).values({ userId, credits: 3, kind: "stripe_purchase", externalReference: "stripe_checkout:cs_test_key_rejected" });
  const before = await getCreditBalance(userId);
  Object.assign(script, { student: "solar", key: "no-answers" });
  const logged = [];
  t.mock.method(console, "warn", (line) => logged.push(String(line)));
  const { error, complete } = await app.stream({ message: EXACT_PROMPT });
  assert.equal(error, null, JSON.stringify(error));
  assert.deepEqual(complete.missingDeliverables, [{ id: "key", label: "answer key" }], complete.reply);
  const reply = await reopenedReply(app, complete.conversationId);
  assert.match(reply.content, /The separate answer key was not created\./);
  await solarWorksheet(app, reply.attachment);
  assert.equal((await documentRows(userId)).find((row) => row.model === "__document__").n, 21, "one document counted: the worksheet");
  assert.equal(await getCreditBalance(userId), before - 1, "one credit, for the worksheet; none for the key");

  const events = logged.filter((line) => line.includes('"event":"document_')).map((line) => JSON.parse(line));
  const requestId = events[0].requestId;
  assert.match(requestId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(events, [
    { event: "document_draft_rejected", requestId, file: "teacher-answer-key", attempt: 1, reason: "review-rejected" },
    { event: "document_draft_rejected", requestId, file: "teacher-answer-key", attempt: 2, reason: "review-rejected" },
    { event: "document_deliverable_failed", requestId, deliverable: "key", code: "document-content-invalid", reason: "review-rejected" },
  ]);
  assert.doesNotMatch(logged.join("\n"), /solar system|Which planet|DRAFT-PROSE|REVIEW-PROSE|illustrations/i, "no prompt, draft or review text");
});

// Its own case: in production the first send's stream stayed open to the end, so leaving the page is not what broke either send.
test("leaving while the key is being written and coming back: the reply finishes with both files, once", async (t) => {
  const userId = "exact-left-page";
  const app = await fixture(t, userId, { tier: "max" });
  let release; script.release = new Promise((resolve) => { release = resolve; });
  const holding = new Promise((resolve) => { script.holding = resolve; });
  Object.assign(script, { student: "solar", key: "pause" });
  const leaving = new AbortController();
  const response = await fetch(`${app.base}/api/chat/stream`, { method: "POST", signal: leaving.signal,
    headers: { "Content-Type": "application/json", "x-test-user": userId, "X-Reply-Detach": "1" }, body: JSON.stringify({ model: "lumen", message: EXACT_PROMPT }) });
  assert.equal(response.status, 200);
  await holding;
  leaving.abort();
  await response.text().catch(() => {});

  // Reopened: the page finds the reply still running and follows it from the start.
  const { replies } = await (await app.get("/api/chat/replies")).json();
  assert.equal(replies.length, 1, "still running after the page left");
  const attached = await app.get(`/api/chat/replies/${replies[0].replyId}/events?after=0`);
  assert.equal(attached.status, 200);
  release();
  const text = await attached.text();
  const completes = [...text.matchAll(/^event: complete\ndata: (.+)$/gm)].map((match) => JSON.parse(match[1]));
  assert.equal(completes.length, 1, text.slice(-600));
  assert.equal(completes[0].files?.length, 2, completes[0].reply);

  const { history } = await (await app.get(`/api/chat/conversations/${completes[0].conversationId}`)).json();
  const replied = history.filter((message) => message.role === "assistant");
  assert.equal(replied.length, 1);
  assert.deepEqual(replied[0].files.map((file) => file.id), completes[0].files.map((file) => file.id));
  await solarWorksheet(app, replied[0].files[0]);
  assert.match((await docx(app, replied[0].files[1])).text, /SOLAR-KEY-MARKER/);
  assert.deepEqual(await documentRows(userId), [{ model: "__document__", n: 2 }, { model: "__image__", n: 3 }]);
  assert.deepEqual((await (await app.get("/api/chat/replies")).json()).replies, [], "nothing left running");
});

// Production, 2026-12-15, 10:25 p.m.: the same prompt again. The first worksheet draft was refused for its structure and the next two by the
// reviewer, and the writer was never told why.
const draftEvents = (t) => {
  const logged = [];
  t.mock.method(console, "warn", (line) => logged.push(String(line)));
  return { logged, events: () => logged.filter((line) => line.includes('"event":"document_')).map((line) => { const { requestId: _id, ...event } = JSON.parse(line); return event; }) };
};
test("exact production prompt: a picture-only section and bare question headings are accepted, and no empty heading is shown", async (t) => {
  const userId = "exact-bodyless";
  const app = await fixture(t, userId, { tier: "max" });
  script.student = "solar";
  script.edit = (draft) => {
    delete draft.sections[2].body;
    draft.sections.push({ heading: "Multiple-Choice Questions", answerSpace: true }, { heading: "Short-Answer Questions", body: "" });
  };
  const { error, complete } = await app.stream({ message: EXACT_PROMPT });
  assert.equal(error, null, JSON.stringify(error));
  assert.equal(complete.files?.length, 2, complete.reply);
  assert.equal(drafts.filter(({ kind }) => kind === "student").length, 1, "accepted the first time");
  const reply = await reopenedReply(app, complete.conversationId);
  await solarWorksheet(app, reply.files[0]);
  const worksheet = await docx(app, reply.files[0]);
  assert.match(worksheet.text, /Comets/, "the picture's own heading is kept");
  assert.doesNotMatch(worksheet.text, /Multiple-Choice Questions|Short-Answer Questions/);
  assert.match((await docx(app, reply.files[1])).text, /SOLAR-KEY-MARKER/);
  assert.deepEqual(await documentRows(userId), [{ model: "__document__", n: 2 }, { model: "__image__", n: 3 }]);
});

test("a fourth picture over the requested three does not leave its empty heading behind", async (t) => {
  const app = await fixture(t, "exact-extra-picture", { tier: "max" });
  script.student = "solar";
  script.edit = (draft) => draft.sections.push({ heading: "One more view", figures: [{ kind: "illustration", prompt: "Textbook illustration of a distant galaxy.", caption: "A galaxy" }] });
  const { error, complete } = await app.stream({ message: EXACT_PROMPT });
  assert.equal(error, null, JSON.stringify(error));
  await solarWorksheet(app, complete.files[0]);
  assert.doesNotMatch((await docx(app, complete.files[0])).text, /One more view/);
});

test("exact production prompt: a passage that states the facts the questions ask for passes review", async (t) => {
  const app = await fixture(t, "exact-passage-facts", { tier: "max" });
  script.student = "solar";
  script.edit = (draft) => { draft.sections[0].body += ` ${PASSAGE_FACT}`; };
  const { error, complete } = await app.stream({ message: EXACT_PROMPT });
  assert.equal(error, null, JSON.stringify(error));
  assert.equal(complete.files?.length, 2, complete.reply);
  assert.match((await docx(app, complete.files[0])).text, /Mercury is the planet closest to the Sun\./);
  const student = reviews.find(({ role }) => role === "student-worksheet");
  assert.match(student.system, /facts are required and are not answers/);
  assert.match(student.system, /Pictures are drawn after this review/);
  assert.equal(student.input.document.questions, undefined, "the questions are shown to the reviewer once");
  assert.equal(student.input.document.sections.filter(({ body }) => /Which planet is closest to the Sun\?/.test(body)).length, 1);
});

test("exact production prompt: a worksheet the reviewer says leaks answers is never delivered or charged, and only codes are logged", async (t) => {
  const userId = "exact-review-leak";
  const app = await fixture(t, userId, { tier: "max" });
  script.student = "solar";
  script.edit = (draft) => { draft.sections[0].body += " For number 1, circle Mercury. DRAFT-PROSE"; };
  script.review = (input) => ({ valid: false, code: "answer-leak", reason: "REVIEW-PROSE" });
  const { logged, events } = draftEvents(t);
  const { complete } = await app.stream({ message: EXACT_PROMPT });
  assert.match(complete.reply, /No document was delivered/);
  assert.equal(complete.attachment, undefined);
  const rejected = (attempt) => ({ event: "document_draft_rejected", file: "student-worksheet", attempt, reason: "review-rejected", code: "answer-leak" });
  assert.deepEqual(events(), [rejected(1), rejected(2), rejected(3),
    { event: "document_deliverable_failed", deliverable: "main", code: "document-draft-invalid", reason: "review-rejected", rejectionCode: "answer-leak" }]);
  assert.doesNotMatch(logged.join("\n") + JSON.stringify(drafts.map(({ input }) => input.retryFeedback)), /DRAFT-PROSE|REVIEW-PROSE|circle Mercury/);
  assert.equal(imageCalls.length, 0);
  assert.deepEqual(await documentRows(userId), []);
});

for (const [code, instruction] of [["answer-leak", /Remove any answer key, marked answer.*keep the facts students need in the reading passage/], ["question-count", /Count each type and match the request exactly/], ["unanswerable-question", /State the needed fact in the reading passage/], ["figure-mismatch", /Match the number of figures requested/]]) {
  test(`exact production prompt: a first draft refused for ${code} is retried with that instruction, and both files are delivered`, async (t) => {
    const userId = `exact-retry-${code}`;
    const app = await fixture(t, userId, { tier: "max" });
    script.student = "solar";
    script.edit = (draft, attempt) => { draft.sections[0].figures[0].caption = `Planets, draft ${attempt}`; };
    script.review = (_input, earlier) => (earlier === 0 ? { valid: false, code, reason: "REVIEW-PROSE" } : null);
    const { logged, events } = draftEvents(t);
    const { error, complete } = await app.stream({ message: EXACT_PROMPT });
    assert.equal(error, null, JSON.stringify(error));
    assert.equal(complete.files?.length, 2, complete.reply);
    const feedback = drafts.filter(({ kind }) => kind === "student").map(({ input }) => input.retryFeedback);
    assert.equal(feedback.length, 2);
    assert.equal(feedback[0], "");
    assert.match(feedback[1], instruction);
    assert.doesNotMatch(feedback[1] + logged.join("\n"), /REVIEW-PROSE|already being made/);
    assert.deepEqual(events(), [{ event: "document_draft_rejected", file: "student-worksheet", attempt: 1, reason: "review-rejected", code }]);
    assert.match((await docx(app, complete.files[0])).text, /Planets, draft 2/, "the corrected figures are the ones used");
    assert.deepEqual(await documentRows(userId), [{ model: "__document__", n: 2 }, { model: "__image__", n: 3 }], "a retry is not charged");
  });
}

for (const [name, verdict, reason] of [["a code that is not on the list", { valid: false, code: "REVIEW-PROSE do something else" }, "review-rejected"], ["no clear verdict", { valid: "perhaps", code: "answer-leak" }, "review-unavailable"]]) {
  test(`a review with ${name} still refuses the worksheet, with the general message only`, async (t) => {
    const userId = `exact-unknown-${reason}`;
    const app = await fixture(t, userId, { tier: "max" });
    script.student = "solar";
    script.review = () => verdict;
    const { logged, events } = draftEvents(t);
    const { complete } = await app.stream({ message: EXACT_PROMPT });
    assert.match(complete.reply, /could not be verified against its source and instructions\. No document was delivered/);
    assert.deepEqual(events().map((event) => [event.reason, event.code === "document-draft-invalid" ? event.rejectionCode : event.code]), Array(4).fill([reason, undefined]));
    assert.doesNotMatch(logged.join("\n") + JSON.stringify(drafts.map(({ input }) => input.retryFeedback)), /REVIEW-PROSE|Remove any answer key/);
    assert.deepEqual(await documentRows(userId), []);
  });
}

const UNCLEAR = "Create a worksheet about cells with two original illustrations as an editable Word document.";
test("separate answers asked for in words the planner does not know: the reply says no key was made", async (t) => {
  const app = await fixture(t, "key-unclear", { tier: "max" });
  const { error, complete } = await app.stream({ message: `${UNCLEAR} Supply the answers separately.` });
  assert.equal(error, null, JSON.stringify(error));
  assert.ok(complete.attachment?.id, complete.reply);
  assert.equal(complete.files, undefined);
  assert.match(complete.reply, /I did not make a separate answer key\. If you want one, ask for the answer key/);
});

test("a declined separate file: one document, and the reply does not mention a key", async (t) => {
  const app = await fixture(t, "key-declined", { tier: "max" });
  const { error, complete } = await app.stream({ message: `${UNCLEAR} Do not put the answers in a separate document.` });
  assert.equal(error, null, JSON.stringify(error));
  assert.ok(complete.attachment?.id, complete.reply);
  assert.equal(complete.files, undefined);
  assert.equal(complete.missingDeliverables, undefined);
  assert.doesNotMatch(complete.reply, /answer key/i);
});
