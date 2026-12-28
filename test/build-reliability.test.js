// Build's creation and follow-up reliability (2026-11-23), end to end through the REAL chat router and /api/build over a real Postgres
// (PGlite). Only the model upstream is scripted, as a queue of replies, so a first reply and its one repair can both be played. Parsing,
// validation, saving, versions, downloads, previews and the stored reply are all the real code. Synthetic users and content only.
//
// Root causes this guards:
//   1. A model.json in a code fence, with comments or with a trailing comma failed a whole build as "not valid JSON".
//   2. A follow-up on a 3D build never saw model.json: the generated STL made the project "too large", and only the STL was sent.
//   3. A failed build showed the model's own summary (written before any check) above the failure, and streamed "Wrote <file>" lines.
//   4. "make a md file" had no project type to land in, so it became a 3D model.
//   5. The reply was stored before the files; a save that then failed left the stored reply claiming success.
import test, { mock, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

const client = new PGlite();
await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db: drizzle(client), pool: { query: (sql, params) => client.query(sql, params) } } });
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: { requireSession: (req, res, next) => (req.authSession ? next() : res.status(401).json({ error: "Sign in is required." })), loadOptionalSession: (_req, _res, next) => next() },
});
const { config, TECTON_MODEL } = await import("../src/config.js");
config.moderationApiKey = "";
config.providerKeys.primaryFree = "";
config.providerKeys.paid = "fixture-key";
config.providerBaseUrls.paid = "https://openrouter.ai/api/v1";
const { resetRoutePolicyStateForTests } = await import("../src/chat/route-policy-guard.js");
const { chatRouter } = await import("../src/chat/router.js");
const { createBuildRouter } = await import("../src/build/router.js");
const { saveRevision, setBuildDbForTest, projectContext, classifyBuildFile, generatedModelPaths, ESSENTIAL_MAX_BYTES } = await import("../src/build/projects.js");
const { typeForPath } = await import("../src/build/artifacts.js");
const { reserveUsage, finalizeUsage } = await import("../src/usage/service.js");
const { parseCompLimitedAccounts } = await import("../src/config.js");
const { visibleBuildStream } = await import("../frontend/src/build-stream.js");
const { default: express } = await import("express");

const encoder = new TextEncoder();
const file = (path, content) => `<<<FILE path="${path}">>>\n${content}\n<<<END FILE>>>`;
const queue = [];
const hooks = { beforeReply: null };
let finish = "stop";
const bodies = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const href = String(url);
  if (href.startsWith(config.providerBaseUrls.paid)) {
    if (href.includes("/generation")) return new Response("{}", { status: 404 });
    bodies.push(JSON.parse(init.body));
    const text = queue.length ? queue.shift() : "";
    if (hooks.beforeReply) { const run = hooks.beforeReply; hooks.beforeReply = null; await run(); }
    return new Response(new ReadableStream({ start(c) {
      for (let i = 0; i < text.length; i += 400) c.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(i, i + 400) } }] })}\n\n`));
      c.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }], usage: { prompt_tokens: 50, completion_tokens: 200 } })}\n\n`));
      c.close();
    } }), { headers: { "Content-Type": "text/event-stream" } });
  }
  if (href.startsWith("http://127.0.0.1")) return realFetch(url, init);
  throw new Error(`Unexpected outbound request in test: ${new URL(href).host}`);
};
const verifyRoute = () => resetRoutePolicyStateForTests("tecton", {
  status: "verified", reason: "verified", model: TECTON_MODEL, hosts: "cloudflare", checkedAt: Date.now(),
  evidence: { endpoint: { provider_name: "Cloudflare" }, dataPolicy: { training: false, retainsPrompts: false, safetyRetention: false } }, allowedHosts: ["cloudflare"], verifiedHosts: ["cloudflare"], positiveEvidence: false,
});
for (const user of ["maker", "other", "capped", "builder", "builder2", "modeler", "repairer", "rimmer", "rimmer2", "entrant", "washer"]) {
  await client.query(`INSERT INTO "user" (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [user, `${user}@example.com`]);
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled) VALUES ($1, false) ON CONFLICT DO NOTHING", [user]);
  await client.query("INSERT INTO subscriptions (user_id, subscription_id, tier, status, current_period_ends_at) VALUES ($1, $2, 'pro', 'active', now() + interval '20 days')", [user, `sub_${user}`]);
}
// A limited complimentary account (COMP_LIMITED_ACCOUNTS): Max's models with 40 credits a month and no third-party models. No subscription row.
await client.query(`INSERT INTO "user" (id, email) VALUES ('family', 'family@example.test') ON CONFLICT DO NOTHING`);
await client.query("INSERT INTO user_profiles (user_id, memory_enabled) VALUES ('family', false) ON CONFLICT DO NOTHING");
const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.authSession = { user: { id: req.get("x-test-user") } }; next(); });
app.use("/api/chat", chatRouter);
app.use("/api/build", createBuildRouter());
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
after(async () => { globalThis.fetch = realFetch; await new Promise((resolve) => server.close(resolve)); server.closeAllConnections?.(); await client.close(); });
beforeEach(() => { bodies.length = 0; queue.length = 0; finish = "stop"; resetRoutePolicyStateForTests(); verifyRoute(); });

async function build(user, message, conversationId = null) {
  const response = await realFetch(`${baseUrl}/api/chat/stream`, { method: "POST", headers: { "Content-Type": "application/json", "x-test-user": user }, body: JSON.stringify({ message, model: "tecton", mode: "build", ...(conversationId ? { conversationId } : {}) }) });
  const events = (await response.text()).split("\n\n").map((b) => ({ event: b.match(/^event:\s*(.+)$/m)?.[1], data: b.match(/^data:\s*(.+)$/m)?.[1] })).filter((e) => e.event && e.data).map((e) => ({ event: e.event, data: JSON.parse(e.data) }));
  const streamed = events.filter((e) => e.event === "delta" && typeof e.data.text === "string").map((e) => e.data.text).join("");
  return { complete: events.find((e) => e.event === "complete")?.data, error: events.find((e) => e.event === "error")?.data, events, streamed };
}
const get = (user, path) => realFetch(`${baseUrl}${path}`, { headers: { "x-test-user": user } });
const projectOf = async (user, conversationId) => (await (await get(user, `/api/build/conversations/${conversationId}/project`)).json()).project;
// The repair is the same model on the same pinned route as the first call: it cannot reach another model (a third-party one included),
// another host, or a larger output budget than the turn was admitted for.
const assertRepairOnSameRoute = () => {
  assert.equal(bodies.length, 2, "a first call and one repair");
  assert.equal(bodies[0].model, TECTON_MODEL, "the first call is the turn's model");
  assert.deepEqual(bodies[0].provider, { order: ["cloudflare"], only: ["cloudflare"], allow_fallbacks: false, data_collection: "deny" }, "pinned, with no fallback");
  assert.equal(bodies[1].model, bodies[0].model, "the repair uses the same model as the first call");
  assert.deepEqual(bodies[1].provider, bodies[0].provider, "and the same pinned provider routing");
  assert.equal(bodies[1].max_tokens ?? bodies[1].max_completion_tokens, bodies[0].max_tokens ?? bodies[0].max_completion_tokens, "and the same output limit");
};
const sentContext = (index = 0) =>bodies[index].messages.map((m) => m.content).join("\n");
const storedReply = async (conversationId) => (await client.query("SELECT content FROM messages WHERE conversation_id = $1 AND role = 'assistant' ORDER BY created_at DESC LIMIT 1", [conversationId])).rows[0]?.content;
const filler = (bytes, tag) => `/* ${tag} */\n${"x".repeat(bytes)}`;
const asFiles = (map) => Object.entries(map).map(([path, content]) => ({ path, content, bytes: Buffer.byteLength(content), type: typeForPath(path) }));
// A version written straight into a project (what an earlier turn, another tab, or a larger project would have saved).
const seed = async (conversationId, kind, entry, map) => {
  const owner = (await client.query("SELECT user_id FROM conversations WHERE id = $1", [conversationId])).rows[0].user_id;
  const files = asFiles(map);
  return saveRevision({ userId: owner, conversationId, kind, entry, files, totalBytes: files.reduce((sum, item) => sum + item.bytes, 0) });
};
const fileOf = async (user, projectId, revision, path) => (await get(user, `/api/build/projects/${projectId}/revisions/${revision}/file?path=${encodeURIComponent(path)}`)).text();
async function withCredits(fn) {
  const before = { enabled: config.creditsPolicyEnabled, mode: config.creditsCarryMode, at: config.creditsActivatedAt };
  config.creditsPolicyEnabled = true; config.creditsCarryMode = "carry"; config.creditsActivatedAt = new Date("2026-01-01T00:00:00.000Z");
  try { return await fn(); } finally { config.creditsPolicyEnabled = before.enabled; config.creditsCarryMode = before.mode; config.creditsActivatedAt = before.at; }
}
// Spends a person's whole allowance in one settled turn (what an earlier, large turn would have done).
const exhaustCredits = async (userId) => {
  const event = await reserveUsage(userId, "tecton", "low", 2000);
  await finalizeUsage(event.id, { prompt_tokens: 400_000_000, completion_tokens: 400_000_000 }, drizzle(client), "tecton");
};
const usageRows = async (user) => Number((await client.query("SELECT count(*)::int AS n FROM usage_events WHERE user_id = $1", [user])).rows[0].n);

const HARIPRIYA = "Hinduism inspired design for a circular coaster, with the name Haripriya on it, make a md file";
const coasterSpec = ({ radius = 50, height = 4, rim = false } = {}) => JSON.stringify({
  format: "vibhavgpt-model/1", name: "Haripriya coaster", units: "mm",
  parts: [{ type: "cylinder", radius, height }, ...(rim ? [{ type: "torus", majorRadius: radius - 3, minorRadius: 2, position: [0, 0, height] }] : [])],
}, null, 2);
const modelReply = (summary, specText, readme = "# Haripriya coaster\n\nA circular coaster, 100 mm across and 4 mm thick.") =>
  [summary, '<<<PROJECT kind="model" entry="model.json">>>', file("model.json", specText), file("README.md", readme)].join("\n");

// ---- The screenshot request: an explicit Markdown file ------------------------------------------------------------------------------

test("the Haripriya request becomes a real .md document: routed as a document, saved, previewable as text and downloadable as itself", async () => {
  const markdown = "# Haripriya\n\nA Hinduism-inspired design for a circular coaster.\n\n- Shape: circle, 100 mm across\n- Name on the coaster: Haripriya\n";
  queue.push(["I wrote the design as a Markdown file.", '<<<PROJECT kind="document" entry="haripriya-coaster.md">>>', file("haripriya-coaster.md", markdown)].join("\n"));
  const { complete, error, streamed } = await build("maker", HARIPRIYA);
  assert.ok(complete, JSON.stringify(error));
  assert.match(sentContext(), /This request asks for a Markdown \(\.md\) file: answer with kind "document"/, "the explicit .md request is held to a document");
  assert.equal(complete.artifact.status, "saved");
  assert.equal(complete.artifact.kind, "document");
  assert.deepEqual(complete.artifact.files.map((f) => f.path), ["haripriya-coaster.md"]);
  assert.match(complete.reply, /Document saved as version 1 \(haripriya-coaster\.md\)/);
  const live = visibleBuildStream(streamed);
  assert.ok(live.startsWith("_Draft, not saved yet._"), "while it streams, the words are labelled a draft");
  assert.doesNotMatch(live, /^_Wrote |saved as version/m, "and no line of the page says a file was written or saved");
  const project = await projectOf("maker", complete.conversationId);
  assert.equal(project.current.entry, "haripriya-coaster.md");
  const download = await get("maker", `/api/build/projects/${project.id}/revisions/1/file?path=haripriya-coaster.md`);
  assert.match(download.headers.get("content-disposition"), /^attachment; filename="haripriya-coaster\.md"$/, "a real .md download, never labelled STL");
  const text = await download.text();
  assert.equal(text, markdown, "saved exactly as written");
  assert.ok(text.includes("Haripriya"), "the name is preserved exactly");
  const viewed = await get("maker", `/api/build/projects/${project.id}/revisions/1/file?path=haripriya-coaster.md&view=1`);
  assert.match(viewed.headers.get("content-type"), /^text\/plain/, "the preview reads it as text, never as a page");
});

test("the same request answered as a 3D model without the .md file is not accepted: one repair, then the document is saved", async () => {
  // What used to happen: routed to 3D, with the JSON in a fence and annotated, and no Markdown file at all.
  queue.push(modelReply("I've designed a lotus-themed coaster with Haripriya engraved in the centre.", "```json\n" + coasterSpec() + "\n```", "# Coaster"));
  queue.push(["Here is the Markdown file.", '<<<PROJECT kind="document" entry="haripriya.md">>>', file("haripriya.md", "# Haripriya\n\nCircular coaster design notes.")].join("\n"));
  const usageBefore = await usageRows("maker");
  const { complete } = await build("maker", HARIPRIYA);
  assert.equal(bodies.length, 2, "exactly one repair call");
  assertRepairOnSameRoute();
  assert.match(sentContext(1), /Your files could not be saved: You asked for a Markdown \(\.md\) file, not a 3D model; write it as a document\./, "the repair carries the precise problem");
  assert.equal(complete.artifact.status, "saved");
  assert.equal(complete.artifact.kind, "document");
  assert.doesNotMatch(complete.reply, /engraved|lotus/, "the first draft's claims are not shown");
  // Every model call is reserved and settled for its own tokens (src/usage/service.js createUsageTracker): two calls, two records, each
  // exactly one call's usage, so nothing is charged twice.
  assert.equal(await usageRows("maker"), usageBefore + 2, "one record per model call");
  const settled = (await client.query("SELECT input_tokens, output_tokens FROM usage_events WHERE user_id = 'maker' ORDER BY created_at DESC LIMIT 2")).rows;
  assert.deepEqual(settled.map((r) => [Number(r.input_tokens), Number(r.output_tokens)]), [[50, 200], [50, 200]], "each record is exactly its own call's tokens");
});

// ---- A 3D coaster: create, then three successive edits, with a reopen in between ------------------------------------------------------

let coaster = null;
test("a 3D coaster is created even when the model writes its JSON in a fence with comments and a trailing comma", async () => {
  const sloppy = "```json\n" + coasterSpec().replace('"parts": [', '"parts": [ // the disc').replace(/\n  \]\n\}$/, ",\n  ]\n}") + "\n```";
  queue.push(modelReply("A 100 mm circular coaster, 4 mm thick, with the name written in the README (lettering is not modelled).", sloppy));
  const { complete, error } = await build("maker", "Make a 3D printable circular coaster for Haripriya, 100 mm across");
  assert.ok(complete, JSON.stringify(error));
  assert.equal(bodies.length, 1, "no repair was needed");
  assert.equal(complete.artifact.status, "saved");
  assert.deepEqual(complete.artifact.files.map((f) => f.path).sort(), ["README.md", "model.json", "model.stl"]);
  assert.match(complete.reply, /3D model saved as version 1/);
  const project = await projectOf("maker", complete.conversationId);
  assert.equal(project.current.entry, "model.stl");
  const stl = await (await get("maker", `/api/build/projects/${project.id}/revisions/1/file?path=model.stl`)).text();
  assert.match(stl, /^solid Haripriya_coaster/);
  coaster = { conversationId: complete.conversationId, projectId: project.id };
});

test("edit 1 (the name): the follow-up is given model.json, not the generated STL, and saves version 2 with the rest kept", async () => {
  queue.push(modelReply("Renamed the coaster in the README.", coasterSpec(), "# Haripriya's coaster\n\nA circular coaster, 100 mm across and 4 mm thick."));
  const { complete } = await build("maker", "Call it Haripriya's coaster in the README", coaster.conversationId);
  const context = sentContext();
  assert.match(context, /The current project \(version 1, kind "model"/);
  assert.match(context, /<<<FILE path="model\.json">>>[\s\S]*"vibhavgpt-model\/1"/, "model.json itself is in the context");
  assert.doesNotMatch(context, /facet normal/, "the generated STL is not sent");
  assert.match(context, /Generated by the server from model\.json, not written by you: model\.stl/);
  assert.equal(complete.artifact.revision, 2);
});

test("reopen, then edit 2 (dimensions): the reopened project is current, and the new size is real geometry", async () => {
  const reopened = await projectOf("maker", coaster.conversationId);
  assert.equal(reopened.current.revision, 2, "a reload shows the latest saved version");
  queue.push(modelReply("Made it 110 mm across.", coasterSpec({ radius: 55 }), "# Haripriya's coaster\n\n110 mm across, 4 mm thick."));
  const { complete } = await build("maker", "Make it 110 mm across", coaster.conversationId);
  assert.match(sentContext(), /version 2/);
  assert.equal(complete.artifact.revision, 3);
  const stl = await (await get("maker", `/api/build/projects/${coaster.projectId}/revisions/3/file?path=model.stl`)).text();
  const xs = [...stl.matchAll(/vertex (-?[\d.]+)/g)].map((m) => Number(m[1]));
  assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - 110) < 0.5, "the STL is 110 mm across");
});

test("edit 3 (a design detail): a raised rim is added; the previous versions stay available", async () => {
  queue.push(modelReply("Added a raised rim.", coasterSpec({ radius: 55, rim: true }), "# Haripriya's coaster\n\n110 mm across, with a raised rim."));
  const { complete } = await build("maker", "Add a raised rim around the edge", coaster.conversationId);
  assert.equal(complete.artifact.revision, 4);
  const project = await projectOf("maker", coaster.conversationId);
  assert.deepEqual(project.revisions.map((r) => r.revision), [1, 2, 3, 4]);
  const model = JSON.parse(await (await get("maker", `/api/build/projects/${coaster.projectId}/revisions/4/file?path=model.json`)).text());
  assert.equal(model.parts.length, 2, "the rim is in the saved description");
});

// ---- Lettering cannot be modelled: say so, never count a README change as the geometry change --------------------------------------------

test("lettering: an edit that only changes the README is NOT saved as a geometry edit; the reply says the lettering was not added; version 4 is kept", async () => {
  const before = (await projectOf("maker", coaster.conversationId)).current;
  const readmeBefore = await fileOf("maker", coaster.projectId, before.revision, "README.md");
  const specNow = await fileOf("maker", coaster.projectId, before.revision, "model.json");
  // The model changes the README and the summary but leaves the shape exactly as it was.
  queue.push(modelReply("I engraved Haripriya on the coaster in raised letters.", specNow, "# Haripriya's coaster\n\nWith the name Haripriya engraved on top."));
  const { complete } = await build("maker", "Put the name Haripriya on it in raised letters", coaster.conversationId);
  assert.equal(bodies.length, 1, "a valid reply is not repaired");
  assert.equal(complete.artifact.status, "unchanged");
  assert.equal(complete.artifact.code, "lettering_unsupported");
  assert.match(complete.reply, /^Lettering was not added: VibhavOS can't model raised lettering or engraving yet/);
  assert.match(complete.reply, /not in the 3D object/);
  assert.match(complete.reply, /nothing was saved and version 4 of your project is unchanged\./);
  assert.doesNotMatch(complete.reply, /I engraved|engraved Haripriya|raised letters\./i, "no claim that the change was made");
  const after = (await projectOf("maker", coaster.conversationId)).current;
  assert.equal(after.revision, before.revision, "no new version");
  assert.equal(await fileOf("maker", coaster.projectId, after.revision, "README.md"), readmeBefore, "the README change was not kept as if it were the edit");
  assert.equal(await storedReply(coaster.conversationId), complete.reply, "a reload shows the same truthful reply");
});

let lettered = null;
test("lettering asked for while creating: the shape is saved, the reply says the lettering is NOT in it, and the model's own claim is never shown", async () => {
  // First draft tries a text part (not a supported shape), the repair gives the plain disc.
  queue.push(modelReply("I engraved the name Haripriya on a lotus coaster.", JSON.stringify({ format: "vibhavgpt-model/1", name: "x", parts: [{ type: "text", text: "Haripriya" }] })));
  queue.push(modelReply("Here is the coaster with Haripriya raised on top.", coasterSpec()));
  const { complete } = await build("maker", "Make a 3D printable circular coaster, 100 mm across, with the name Haripriya on it");
  assert.match(sentContext(), /lettering, a name or engraving on an object\. That cannot be modelled yet/, "the model is told lettering is not supported");
  assert.equal(bodies.length, 2);
  assert.equal(complete.artifact.status, "saved");
  assert.match(complete.reply, /^3D model saved as version 1/);
  assert.match(complete.reply, /Lettering was not added: VibhavOS can't model raised lettering or engraving yet, so the name or words you asked for are not in the 3D object\./);
  assert.doesNotMatch(complete.reply, /lotus|Haripriya raised|engraved the name/i, "the model's claims are not shown");
  lettered = { conversationId: complete.conversationId, projectId: complete.artifact.projectId };
  const model = JSON.parse(await fileOf("maker", lettered.projectId, 1, "model.json"));
  assert.deepEqual(model.parts.map((part) => part.type), ["cylinder"], "the saved shape has no lettering parts");
});

test("lettering mixed with a real change: the new size is saved, and the lettering is still reported as not added", async () => {
  queue.push(modelReply("Made it 120 mm and put Haripriya on it.", coasterSpec({ radius: 60 })));
  const { complete } = await build("maker", "Make it 120 mm across and put Haripriya on it", lettered.conversationId);
  assert.equal(complete.artifact.status, "saved");
  assert.equal(complete.artifact.revision, 2, "the geometry did change, so this is a real edit");
  assert.match(complete.reply, /Lettering was not added/);
  assert.doesNotMatch(complete.reply, /put Haripriya on it/i);
  const xs = [...(await fileOf("maker", lettered.projectId, 2, "model.stl")).matchAll(/vertex (-?[\d.]+)/g)].map((m) => Number(m[1]));
  assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - 120) < 0.5, "the STL is the 120 mm disc");
});

// ---- Failures: nothing is saved, the last working version stays, and the reply says so ----------------------------------------------

test("a failed edit keeps the last working version, shows no unsaved claims, and tries once more before giving up", async () => {
  queue.push(modelReply("I added Haripriya in raised letters.", JSON.stringify({ format: "vibhavgpt-model/1", name: "x", parts: [{ type: "text", text: "Haripriya" }] })));
  queue.push(modelReply("Added the letters.", '{"format": "vibhavgpt-model/1", "parts": [{"type": "cylinder", "radius": 110 / 2, "height": 4}]}'));
  const { complete } = await build("maker", "Put Haripriya on it in raised letters", coaster.conversationId);
  assert.equal(bodies.length, 2, "one repair, no more");
  assert.equal(complete.artifact.status, "invalid");
  // Plain words for the person; the parser's own text (file names, line and column) stays out of the reply.
  assert.match(complete.reply, /^I couldn't save this build: the 3D design came back in a form VibhavOS couldn't read\./);
  assert.doesNotMatch(complete.reply, /model\.json|valid JSON|line \d+|column|Part \d|schema/i, "no raw parser diagnostics in the reply");
  assert.match(complete.reply, /tried once more/);
  assert.match(complete.reply, /simpler version, or for a written description/, "a way forward is offered for a model slip");
  assert.match(complete.reply, /Version 4 of your project is unchanged\./);
  assert.doesNotMatch(complete.reply, /raised letters|added the letters/i, "no claim about files that were not kept");
  assert.equal((await projectOf("maker", coaster.conversationId)).current.revision, 4);
  assert.equal(await storedReply(coaster.conversationId), complete.reply, "a reload shows the same truthful reply");
});

test("malformed, truncated, empty and schema-invalid output each save nothing; a cut-off reply is never retried", async () => {
  const cases = [
    { name: "unterminated file", reply: ['<<<PROJECT kind="model" entry="model.json">>>', '<<<FILE path="model.json">>>', '{"format"'].join("\n"), repair: true },
    { name: "empty file", reply: ['<<<PROJECT kind="document" entry="notes.md">>>', file("notes.md", "   ")].join("\n"), repair: true },
    { name: "schema-invalid", reply: modelReply("x", JSON.stringify({ format: "vibhavgpt-model/1", parts: [] })), repair: true },
  ];
  for (const c of cases) {
    bodies.length = 0;
    queue.push(c.reply, c.reply);
    const { complete } = await build("maker", "Change it", coaster.conversationId);
    assert.equal(complete.artifact.status, "invalid", c.name);
    assert.equal(bodies.length, c.repair ? 2 : 1, `${c.name}: repair attempts`);
    assert.equal((await projectOf("maker", coaster.conversationId)).current.revision, 4, `${c.name}: version 4 stays`);
  }
  bodies.length = 0;
  finish = "length";
  queue.push(modelReply("Here.", coasterSpec()));
  const cut = await build("maker", "Rewrite it", coaster.conversationId);
  assert.equal(cut.complete.artifact.status, "invalid");
  assert.match(cut.complete.reply, /cut off before it finished/);
  assert.equal(bodies.length, 1, "a cut-off reply is reported, never silently rewritten");
});

test("a save that fails after the reply was written (storage full) leaves a truthful stored reply, not the model's summary", async () => {
  const { rows: [{ total }] } = await client.query("SELECT coalesce(sum(total_bytes), 0)::bigint AS total FROM build_revisions WHERE user_id = 'maker'");
  const { uploadLimitsForUser } = await import("../src/uploads/service.js");
  const limit = (await uploadLimitsForUser("maker")).accountBytes;
  await client.query("INSERT INTO attachments (user_id, original_name, stored_name, mime_type, kind, size_bytes) VALUES ('maker', 'fill.pdf', 'maker-fill.pdf', 'application/pdf', 'document', $1)", [limit - Number(total)]);
  try {
    queue.push(modelReply("Made it thicker.", coasterSpec({ radius: 55, height: 6, rim: true })));
    const { complete } = await build("maker", "Make it 6 mm thick", coaster.conversationId);
    assert.equal(complete.artifact.status, "not_saved");
    assert.match(complete.reply, /^I couldn't save this build: your file storage is full/);
    assert.doesNotMatch(complete.reply, /simpler version/, "asking again more simply would not help a full storage");
    assert.doesNotMatch(complete.reply, /Made it thicker/);
    assert.equal(await storedReply(coaster.conversationId), complete.reply, "the stored reply says what actually happened");
    assert.equal((await projectOf("maker", coaster.conversationId)).current.revision, 4);
  } finally {
    await client.query("DELETE FROM attachments WHERE stored_name = 'maker-fill.pdf'");
  }
});

test("a version whose preview cannot be built is not saved: it is sent back once, and a stored one still fails its preview on its own", async () => {
  // Batch 5 (#17): a build is checked by bundling it before it is reported as saved. Before, this was saved and only its preview failed.
  const broken = [`<<<PROJECT kind="react" entry="src/main.jsx">>>`, file("src/main.jsx", 'import x from "left-pad"; console.log(x);')].join("\n") + "\nUses a package.";
  queue.push(broken, broken);
  const { complete } = await build("maker", "Make a React page that uses left-pad");
  assert.equal(complete.artifact.status, "invalid");
  assert.equal(complete.artifact.code, "preview_failed");
  assert.equal(bodies.length, 2, "one repair was tried");
  assert.match(sentContext(1), /the preview could not be built: .*left-pad/);
  assert.equal(await projectOf("maker", complete.conversationId), null, "nothing was saved");
  // A version saved before this check (or written another way) still gets the preview's own error.
  const stored = await seed(complete.conversationId, "react", "src/main.jsx", { "src/main.jsx": 'import x from "left-pad"; console.log(x);' });
  const failed = await get("maker", `/api/build/projects/${stored.projectId}/revisions/1/preview`);
  assert.equal(failed.status, 422, "the preview fails on its own");
});

// ---- A website: create and edit ------------------------------------------------------------------------------------------------------

test("a website is created and edited: the edit sees the page and saves version 2", async () => {
  queue.push(["A timer page.", '<<<PROJECT kind="web" entry="index.html">>>', file("index.html", "<!doctype html><title>Timer</title><button>Start</button><script>let t=0;</script>")].join("\n"));
  const made = await build("maker", "Build me a timer page");
  assert.equal(made.complete.artifact.revision, 1);
  queue.push(["Added a reset button.", '<<<PROJECT kind="web" entry="index.html">>>', file("index.html", "<!doctype html><title>Timer</title><button>Start</button><button>Reset</button><script>let t=0;</script>")].join("\n"));
  const edited = await build("maker", "Add a reset button", made.complete.conversationId);
  assert.match(sentContext(1), /<button>Start<\/button>/, "the edit was given the saved page");
  assert.equal(edited.complete.artifact.revision, 2);
});

// ---- Ownership, stale and concurrent edits ----------------------------------------------------------------------------------------------

test("nobody can edit someone else's build: no version is added, and nothing about it is revealed", async () => {
  queue.push(modelReply("Changed.", coasterSpec({ radius: 30 })));
  const { complete, error } = await build("other", "Make it smaller", coaster.conversationId);
  assert.ok(!complete?.artifact || complete.artifact.status !== "saved", "no save for another person's conversation");
  assert.ok(error || complete, "the request is answered or refused, never saved into the owner's project");
  assert.equal((await projectOf("maker", coaster.conversationId)).current.revision, 4);
  assert.equal((await projectOf("other", coaster.conversationId)), null);
});

test("a stale edit is refused rather than replacing a newer version; two concurrent saves never both win", async () => {
  setBuildDbForTest(drizzle(client));
  const files = [{ path: "notes.md", content: "# a", bytes: 3, type: "text/markdown" }];
  const base = { userId: "maker", conversationId: coaster.conversationId, kind: "document", entry: "notes.md", files, totalBytes: 3 };
  await assert.rejects(() => saveRevision({ ...base, baseRevision: 2 }), (error) => error.code === "build_stale" && error.status === 409 && /now at version 4/.test(error.message));
  const results = await Promise.allSettled([saveRevision({ ...base, baseRevision: 4 }), saveRevision({ ...base, baseRevision: 4 })]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "one of two concurrent edits from version 4 is saved");
  assert.equal(results.find((r) => r.status === "rejected").reason.code, "build_stale", "the other is refused as stale");
  assert.equal((await projectOf("maker", coaster.conversationId)).current.revision, 5);
});

test("while it streams, the model's words are a labelled draft; nothing says a file was written or saved", () => {
  const shown = visibleBuildStream(`I made it with lotus motifs.\n<<<PROJECT kind="model" entry="model.json">>>\n${file("model.json", "{}")}`);
  assert.ok(shown.startsWith("_Draft, not saved yet._"));
  assert.doesNotMatch(shown, /Wrote|Writing/);
  assert.match(shown, /Drafted model\.json/);
  assert.match(shown, /Checking the files before saving…_$/);
});

// ---- Edit context: source first, for every project type; derived output never crowds it out --------------------------------------------

test("source classes: generated STLs, lockfiles, bundles, minified files, maps and build folders are not source", () => {
  const generated = generatedModelPaths([{ path: "model.json" }, { path: "parts/lid.model.json" }]);
  assert.deepEqual([...generated].sort(), ["model.stl", "parts/lid.stl"]);
  for (const [path, kind] of [
    ["model.stl", "generated"], ["parts/lid.stl", "generated"], ["package-lock.json", "derived"], ["yarn.lock", "derived"], ["pnpm-lock.yaml", "derived"],
    ["dist/app.js", "derived"], ["build/index.html", "derived"], ["x/node_modules/a.js", "derived"], ["app.min.js", "derived"], ["app.js.map", "derived"], ["vendor.bundle.js", "derived"],
    ["index.html", "source"], ["src/App.jsx", "source"], ["package.json", "source"], ["README.md", "source"], ["styles/main.css", "source"], ["handmade.stl", "source"],
  ]) assert.equal(classifyBuildFile(path, generated), kind, path);
});

test("a website's edit sees its source and never its lockfile or bundle; those are kept unless written, and the edit keeps everything else", async () => {
  queue.push(["A page.", '<<<PROJECT kind="web" entry="index.html">>>', file("index.html", "<p>hi</p>")].join("\n"));
  const made = await build("builder", "Build a small page");
  const conversationId = made.complete.conversationId;
  await seed(conversationId, "web", "index.html", {
    "index.html": '<!doctype html><link rel="stylesheet" href="style.css"><script src="app.js"></script><p>hi</p>',
    "style.css": "p{color:teal}", "app.js": "console.log('app');",
    "package-lock.json": filler(150 * 1024, "LOCKFILE_MARKER"), "dist/bundle.min.js": filler(150 * 1024, "BUNDLE_MARKER"),
  });
  const context = await projectContext("builder", conversationId);
  assert.match(context.text, /<<<FILE path="index\.html">>>[\s\S]*<<<FILE path="style\.css">>>[\s\S]*<<<FILE path="app\.js">>>/, "all the source is sent");
  assert.doesNotMatch(context.text, /LOCKFILE_MARKER|BUNDLE_MARKER/, "no derived output is sent");
  assert.match(context.text, /Not shown \(output, not source\) and kept as it is unless you write it: dist\/bundle\.min\.js, package-lock\.json\./);
  assert.deepEqual(context.carry.map((item) => item.path).sort(), ["dist/bundle.min.js", "package-lock.json"]);
  assert.equal(context.tooLarge, false);
  queue.push(["Made paragraphs teal and bold.", '<<<PROJECT kind="web" entry="index.html">>>',
    file("index.html", '<!doctype html><link rel="stylesheet" href="style.css"><script src="app.js"></script><p>hi</p>'),
    file("style.css", "p{color:teal;font-weight:700}"), file("app.js", "console.log('app');")].join("\n"));
  const { complete } = await build("builder", "Make the paragraphs bold", conversationId);
  assert.match(sentContext(1), /<<<FILE path="style\.css">>>\np\{color:teal\}/, "the model was given the saved stylesheet");
  assert.equal(complete.artifact.status, "saved");
  const project = await projectOf("builder", conversationId);
  assert.deepEqual(project.current.files.map((item) => item.path).sort(), ["app.js", "dist/bundle.min.js", "index.html", "package-lock.json", "style.css"], "the unshown files are kept");
  assert.match(await fileOf("builder", project.id, project.current.revision, "package-lock.json"), /LOCKFILE_MARKER/, "byte for byte as it was");
  assert.equal(await fileOf("builder", project.id, project.current.revision, "style.css"), "p{color:teal;font-weight:700}");
});

test("sources over the budget: the entry and the highest-priority files are sent, the rest are named and kept, and the model is told not to guess", async () => {
  queue.push(["A site.", '<<<PROJECT kind="web" entry="index.html">>>', file("index.html", "<p>x</p>")].join("\n"));
  const made = await build("builder", "Build a bigger site");
  const conversationId = made.complete.conversationId;
  await seed(conversationId, "web", "index.html", {
    "index.html": "<!doctype html><script src='a.js'></script><script src='b.js'></script><p>site</p>",
    "a.js": filler(30 * 1024, "A_MARKER"), "b.js": filler(30 * 1024, "B_MARKER"), "README.md": "# Site",
  });
  const context = await projectContext("builder", conversationId);
  assert.match(context.text, /A_MARKER/, "a.js fits the budget and is sent");
  assert.doesNotMatch(context.text, /B_MARKER/, "b.js does not, and is not sent");
  assert.match(context.text, /Too large to show here, and kept as it is unless you write it: b\.js\. Do not guess at a file you cannot see/);
  assert.equal(context.whole, false);
  assert.deepEqual(context.carry.map((item) => item.path), ["b.js"]);
  queue.push(["Changed the page.", '<<<PROJECT kind="web" entry="index.html">>>',
    file("index.html", "<!doctype html><script src='a.js'></script><script src='b.js'></script><p>site v2</p>"), file("a.js", filler(30 * 1024, "A_MARKER")), file("README.md", "# Site")].join("\n"));
  const { complete } = await build("builder", "Change the text on the page", conversationId);
  assert.equal(complete.artifact.status, "saved");
  const project = await projectOf("builder", conversationId);
  assert.ok(project.current.files.some((item) => item.path === "b.js"), "the file that was not shown is still in the new version");
  assert.match(await fileOf("builder", project.id, project.current.revision, "b.js"), /B_MARKER/);
});

test("a React project's edit is given package.json and its sources, never its lockfile", async () => {
  queue.push(["An app.", '<<<PROJECT kind="react" entry="src/main.jsx">>>', file("src/main.jsx", "import 'x';")].join("\n"));
  const made = await build("builder", "Make a React app");
  await seed(made.complete.conversationId, "react", "src/main.jsx", {
    "package.json": '{"name":"app","dependencies":{"react":"18"}}', "src/main.jsx": "import App from './App'; render(<App />);", "src/App.jsx": "export default () => <p>hi</p>;",
    "package-lock.json": filler(100 * 1024, "REACT_LOCK_MARKER"),
  });
  const { text, carry } = await projectContext("builder", made.complete.conversationId);
  for (const path of ["package.json", "src/main.jsx", "src/App.jsx"]) assert.ok(text.includes(`<<<FILE path="${path}">>>`), `${path} is sent`);
  assert.doesNotMatch(text, /REACT_LOCK_MARKER/);
  assert.deepEqual(carry.map((item) => item.path), ["package-lock.json"]);
});

test("when the essential source cannot fit, the edit is refused before any model call, and a failure to load the project is a refusal, not a blind edit", async () => {
  queue.push(["A page.", '<<<PROJECT kind="web" entry="index.html">>>', file("index.html", "<p>x</p>")].join("\n"));
  const made = await build("builder", "Build a page with a huge entry");
  const conversationId = made.complete.conversationId;
  assert.ok(ESSENTIAL_MAX_BYTES < 200 * 1024, "a single file can be saved that is larger than the essential limit");
  await seed(conversationId, "web", "index.html", { "index.html": `<!doctype html><!--${"x".repeat(ESSENTIAL_MAX_BYTES + 1024)}-->` });
  bodies.length = 0;
  const usageBefore = await usageRows("builder");
  const refused = await build("builder", "Change the title", conversationId);
  assert.equal(bodies.length, 0, "no model call was made");
  assert.ok(refused.error, "the request is refused");
  assert.match(JSON.stringify(refused.error), /too large to edit safely in one step, so nothing was changed/);
  assert.equal(await usageRows("builder"), usageBefore, "nothing was reserved or charged");
  assert.equal((await projectOf("builder", conversationId)).current.revision, 2, "the project is untouched");

  // The project cannot be read: the turn is refused, never made without it.
  setBuildDbForTest({ select() { throw new Error("database unavailable"); } });
  try {
    const unavailable = await build("builder", "Change the title", conversationId);
    assert.equal(bodies.length, 0, "still no model call");
    assert.match(JSON.stringify(unavailable.error), /couldn't load your project just now, so no changes were made/);
  } finally { setBuildDbForTest(drizzle(client)); }
});

// ---- Concurrency through the real chat route: another tab saves while the model is writing --------------------------------------------------

test("a stale edit through chat: the other tab's version is not overwritten, the reply says what is current, and the stored reply agrees", async () => {
  queue.push(["A page.", '<<<PROJECT kind="web" entry="index.html">>>', file("index.html", "<p>one</p>")].join("\n"));
  const made = await build("builder2", "Build a page to edit twice");
  const conversationId = made.complete.conversationId;
  hooks.beforeReply = () => seed(conversationId, "web", "index.html", { "index.html": "<p>from the other tab</p>" });
  queue.push(["Made it two.", '<<<PROJECT kind="web" entry="index.html">>>', file("index.html", "<p>two</p>")].join("\n"));
  const { complete } = await build("builder2", "Change it to say two", conversationId);
  assert.equal(complete.artifact.status, "not_saved");
  assert.equal(complete.artifact.code, "build_stale");
  assert.match(complete.reply, /^I couldn't save this edit: the project changed while it was being written \(it is now at version 2\), so nothing was overwritten\./);
  assert.doesNotMatch(complete.reply, /Made it two|Version 1/);
  const project = await projectOf("builder2", conversationId);
  assert.equal(project.current.revision, 2);
  assert.equal(await fileOf("builder2", project.id, 2, "index.html"), "<p>from the other tab</p>", "the other tab's work stands");
  assert.equal(await storedReply(conversationId), complete.reply);
});

// ---- Limits, authorization and untrusted text --------------------------------------------------------------------------------------------

test("generated-content limits: an oversize document is refused whole, is not retried, and the previous version stays", async () => {
  queue.push(["Notes.", '<<<PROJECT kind="document" entry="notes.md">>>', file("notes.md", "# Notes\n\nshort")].join("\n"));
  const made = await build("builder2", "Write short notes as a markdown file");
  bodies.length = 0;
  queue.push(["Everything.", '<<<PROJECT kind="document" entry="notes.md">>>', file("notes.md", "a".repeat(201 * 1024))].join("\n"));
  const { complete } = await build("builder2", "Write the whole thing as markdown", made.complete.conversationId);
  assert.equal(complete.artifact.status, "invalid");
  assert.equal(complete.artifact.code, "too_large");
  assert.equal(bodies.length, 1, "a size problem is not repairable by writing again, so there is no second call");
  assert.match(complete.reply, /^I couldn't save this build: notes\.md is larger than 200 KB\. Version 1 of your project is unchanged\.$/);
  assert.equal((await projectOf("builder2", made.complete.conversationId)).current.revision, 1);
});

test("a document is private to its owner: file, text view and ZIP all answer 404 to anyone else, and a path cannot leave the project", async () => {
  queue.push(["Notes.", '<<<PROJECT kind="document" entry="private.md">>>', file("private.md", "# Private notes")].join("\n"));
  const { complete } = await build("builder2", "Write private notes as a markdown file");
  const id = complete.artifact.projectId;
  for (const user of ["other", "capped"]) {
    for (const path of [`/api/build/projects/${id}/revisions/1/file?path=private.md`, `/api/build/projects/${id}/revisions/1/file?path=private.md&view=1`, `/api/build/projects/${id}/revisions/1/zip`, `/api/build/projects/${id}/revisions/1/preview`]) {
      assert.equal((await get(user, path)).status, 404, `${user}: ${path}`);
    }
  }
  for (const attempt of ["../private.md", "%2e%2e/private.md", "/etc/passwd", "private.md%00.txt", "a\\b.md"]) {
    assert.equal((await get("builder2", `/api/build/projects/${id}/revisions/1/file?path=${attempt}`)).status, 404, attempt);
  }
  const mine = await get("builder2", `/api/build/projects/${id}/revisions/1/file?path=private.md&view=1`);
  assert.equal(mine.status, 200);
  assert.match(mine.headers.get("content-type"), /^text\/plain/);
  assert.equal(mine.headers.get("x-content-type-options"), "nosniff");
  assert.match(mine.headers.get("content-security-policy"), /sandbox/);
});

// ---- Accounting: the repair is its own call, inside the same plan and credit rules --------------------------------------------------------

test("the repair is billed as its own call: a failed first draft that is repaired costs two separately settled generations, each at its own tokens", async () => {
  const before = await usageRows("capped");
  queue.push(modelReply("x", coasterSpec()), ["Here is the Markdown file.", '<<<PROJECT kind="document" entry="design.md">>>', file("design.md", "# Design\n\nA circular coaster.")].join("\n"));
  // A reply that fails a check a second reply can fix (a Markdown file was asked for and a 3D model came back).
  const { complete } = await build("capped", "Write the design as a markdown file");
  assert.equal(bodies.length, 2);
  assertRepairOnSameRoute();
  assert.equal(complete.artifact.status, "saved", "the repair produced the document");
  assert.equal(await usageRows("capped"), before + 2, "two usage records: not one charge for two calls, and not the same call charged twice");
  const rows = (await client.query("SELECT input_tokens, output_tokens FROM usage_events WHERE user_id = 'capped' ORDER BY created_at DESC LIMIT 2")).rows;
  assert.deepEqual(rows.map((r) => [Number(r.input_tokens), Number(r.output_tokens)]), [[50, 200], [50, 200]]);
});

test("the repair cannot spend credits the person does not have: with the allowance gone it does not run, nothing extra is charged, and the first problem is reported", async () => {
  await withCredits(async () => {
    const before = await usageRows("capped");
    // While the first draft is being written, the person's whole allowance is spent (a large turn elsewhere settles).
    hooks.beforeReply = () => exhaustCredits("capped");
    queue.push(modelReply("x", coasterSpec()), modelReply("x", coasterSpec()));
    const { complete, error } = await build("capped", "Write the design as a markdown file");
    assert.ok(complete, JSON.stringify(error));
    assert.equal(bodies.length, 1, "no second model call: the repair was refused by the credit check");
    assert.equal(complete.artifact.status, "invalid");
    assert.doesNotMatch(complete.reply, /tried once more/, "it does not claim an attempt that did not happen");
    assert.equal(await usageRows("capped"), before + 2, "the first call and the spend that exhausted the allowance; nothing for the refused repair");
  });
});

test("a limited complimentary account cannot get a repair past its own allowance either: 40 credits, enforced", async () => {
  const before = config.compLimitedAccounts;
  config.compLimitedAccounts = parseCompLimitedAccounts(JSON.stringify({ "family@example.test": { monthlyCredits: 40, externalModels: false } }));
  try {
    await withCredits(async () => {
      // It can build (it is on Max's models) while it has credits ...
      queue.push(["A page.", '<<<PROJECT kind="web" entry="index.html">>>', file("index.html", "<p>hi</p>")].join("\n"));
      const first = await build("family", "Build a page");
      assert.equal(first.complete.artifact.status, "saved", "Build works for the limited account");
      // ... and when they are gone, neither the next turn's first call nor a repair gets past the credit check.
      bodies.length = 0;
      const rows = await usageRows("family");
      hooks.beforeReply = () => exhaustCredits("family");
      queue.push(modelReply("x", coasterSpec()), modelReply("x", coasterSpec()));
      const { complete } = await build("family", "Write the design as a markdown file");
      assert.equal(bodies.length, 1, "no repair call");
      assert.equal(complete.artifact.status, "invalid");
      assert.equal(await usageRows("family"), rows + 2);
      bodies.length = 0;
      const refused = await build("family", "Add another page");
      assert.equal(bodies.length, 0, "with the allowance gone, a new turn is refused before any model call");
      assert.ok(refused.error, JSON.stringify(refused));
    });
  } finally { config.compLimitedAccounts = before; }
});

// ---- A saved 3D model is described by VibhavGPT from the saved files, never by the model (2026-11-23 live smoke) --------------------------
// The exact replies and descriptions the real model wrote in the A+B smoke: it called a solid raised disc "a raised rim" and an object 8 mm
// tall "4 mm thick". None of that prose may reach the person, live or reloaded; the reply carries the measured overall bounds instead.
const SMOKE_A_PROSE = "Created a 3D printable circular coaster with a raised rim, 100 mm across and 4 mm thick. The raised rim is 6 mm high. Check the model in your slicer or CAD app before printing.";
const SMOKE_A_SPEC = '{"format": "vibhavgpt-model/1", "name": "Circular Coaster", "units": "mm", "parts": [\n    {"type": "cylinder", "radius":50, "height": 4},\n    {"type": "cylinder", "radius":48, "height": 6, "position": [0, 0, 2]}\n]}';
const SMOKE_B_PROSE = "Updated the 3D printable circular coaster to be 110 mm across and 5 mm thick, with a raised rim that is 6 mm high. Check the model in your slicer or CAD app before printing.\n\nUpdated the coaster dimensions to 110 mm across and 5 mm thick.";
const SMOKE_B_SPEC = '{"format": "vibhavgpt-model/1", "name": "Circular Coaster", "units": "mm", "parts": [\n    {"type": "cylinder", "radius":55, "height": 5},\n    {"type": "cylinder", "radius":53, "height": 6, "position": [0, 0, 2]}\n]}';
const reloadedReplies = async (user, conversationId) => ((await (await get(user, `/api/chat/conversations/${conversationId}`)).json()).history ?? []).filter((m) => m.role === "assistant").map((m) => m.content);
const UNVERIFIED = /raised rim|4 mm thick|5 mm thick|6 mm high|Created a 3D printable|Updated the (3D printable )?(circular )?coaster/;

test("the first run's solid raised disc is refused for its missing rim and repaired; the misleading prose never appears; replies are measured, live and reloaded", async () => {
  const ringCoaster = (R, base) => JSON.stringify({ format: "vibhavgpt-model/1", name: "Circular Coaster", units: "mm", parts: [{ type: "cylinder", radius: R, height: base }, { type: "ring", outerRadius: R, innerRadius: R - 3, height: 2, position: [0, 0, base] }] });
  queue.push(modelReply(SMOKE_A_PROSE, SMOKE_A_SPEC, "# Circular Coaster\n\n100 mm across."), modelReply("Fixed.", ringCoaster(50, 4)));
  const first = await build("modeler", "Make a 3D printable circular coaster, 100 mm across and 4 mm thick, with a raised rim");
  assert.equal(bodies.length, 2, "one repair");
  assertRepairOnSameRoute();
  assert.match(sentContext(1), /model\.stl: a raised rim was asked for, but the generated shape has none: its middle is 8 mm high and its edge 8 mm, so the edge does not rise above the middle\./, "the repair is told what was measured");
  assert.match(sentContext(1), /Build the rim as a ring part on top of the base at its edge: \{"type": "ring", "outerRadius": <the base's radius>/);
  assert.equal(first.complete.artifact.status, "saved");
  const expectedA = [
    "3D model saved as version 1 (model.json, model.stl, README.md).",
    "Saved model bounds: 100 × 100 × 6 mm.",
    "Raised rim, measured on the saved file: its edge rises 2 mm above its middle.",
    "These are the overall bounds of the saved file, not its thickness, rim height or any other feature, and not a check that it prints. VibhavOS does not verify that every feature you asked for is in the model: check the preview, and your slicer or CAD app, before printing.",
    "Open model.stl in the project panel to preview or download it.",
  ].join("\n\n");
  assert.equal(first.complete.reply, expectedA, "exactly VibhavOS's summary, nothing of the model's");
  assert.doesNotMatch(first.complete.reply, UNVERIFIED);
  assert.equal(await storedReply(first.complete.conversationId), first.complete.reply, "the stored reply is the live reply");
  assert.deepEqual(await reloadedReplies("modeler", first.complete.conversationId), [first.complete.reply], "and so is the reloaded one");

  // The edit: the first run's B is a solid disc again, which loses the rim the project has; it is refused and repaired too.
  queue.push(modelReply(SMOKE_B_PROSE, SMOKE_B_SPEC, "# Circular Coaster\n\n110 mm across."), modelReply("Fixed.", ringCoaster(55, 5)));
  bodies.length = 0;
  const second = await build("modeler", "Make it 110 mm across and 5 mm thick", first.complete.conversationId);
  assert.match(sentContext(0), /The current model has a raised rim and the person did not ask to remove it: keep it\./, "the edit is told to keep the rim");
  assert.match(sentContext(1), /the previous version has a raised rim and the request did not ask to remove it, but the generated shape has none/);
  assert.equal(second.complete.artifact.revision, 2);
  assert.match(second.complete.reply, /^3D model saved as version 2 \(model\.json, model\.stl, README\.md\)\.\n\nSaved model bounds: 110 × 110 × 7 mm\.\n\nRaised rim, measured on the saved file: its edge rises 2 mm above its middle\.\n\n/);
  assert.doesNotMatch(second.complete.reply, UNVERIFIED);
  assert.doesNotMatch(second.complete.reply, /Lettering/, "no limitation that does not apply");
  assert.deepEqual(await reloadedReplies("modeler", first.complete.conversationId), [first.complete.reply, second.complete.reply]);
  for (const reply of await reloadedReplies("modeler", first.complete.conversationId)) assert.doesNotMatch(reply, /Saving the 3D model/, "the placeholder never remains");
});
test("bounds are measured from the generated STL in millimetres, whatever units the description was drawn in", async () => {
  const cm = JSON.stringify({ format: "vibhavgpt-model/1", name: "Coaster", units: "cm", parts: [{ type: "cylinder", radius: 5, height: 0.4 }] });
  queue.push(modelReply("A coaster 10 cm across.", cm, "# Coaster"));
  const { complete } = await build("modeler", "Make a coaster 10 cm across");
  assert.match(complete.reply, /Saved model bounds: 100 × 100 × 4 mm \(the file is drawn in cm; STL files do not record units\)\./);
});

test("a correct rim (one stepped revolve) saves, and its reply still claims no feature, only bounds", async () => {
  const rim = JSON.stringify({ format: "vibhavgpt-model/1", name: "Coaster", units: "mm", parts: [{ type: "revolve", profile: [[0, 0], [50, 0], [50, 6], [47, 6], [47, 4], [0, 4]], segments: 96 }] });
  queue.push(modelReply("A coaster with a 2 mm raised rim around a 4 mm base.", rim, "# Coaster"));
  const { complete } = await build("modeler", "Make a 3D printable circular coaster, 100 mm across and 4 mm thick, with a raised rim");
  assert.equal(complete.artifact.status, "saved");
  assert.match(complete.reply, /Saved model bounds: 100 × 100 × 6 mm\./);
  assert.doesNotMatch(complete.reply, /2 mm raised rim|4 mm base/, "even a true claim is not repeated: it is not verified");
});

test("lettering with a real shape change: the measured summary and the lettering limitation, and nothing the model claimed", async () => {
  queue.push(modelReply("Made it 90 mm and engraved Haripriya on top.", JSON.stringify({ format: "vibhavgpt-model/1", name: "x", units: "mm", parts: [{ type: "cylinder", radius: 45, height: 4 }] })));
  const made = await build("modeler", "Make a coaster 90 mm across with the name Haripriya on it");
  assert.equal(made.complete.artifact.status, "saved");
  assert.match(made.complete.reply, /Saved model bounds: 90 × 90 × 4 mm\.[\s\S]*Lettering was not added: VibhavOS can't model raised lettering or engraving yet/);
  assert.doesNotMatch(made.complete.reply, /engraved Haripriya|Made it 90/);
  assert.equal(await storedReply(made.complete.conversationId), made.complete.reply);
});

// ---- The saved outcome survives a failed reply write (2026-11-23) ------------------------------------------------------------------------
// The version and its final reply are written in one transaction (saveRevision replyFor). These inject failures into the reply writes and
// reopen the conversation through the real API.
const { db: routeDb } = await import("../src/db/client.js");
const { messages: messagesTable } = await import("../src/db/schema.js");
const { BUILD_SAVE_STATUS_UNKNOWN_REPLY, THROUGH_HOLE_NOTICE } = await import("../src/build/artifacts.js");
// Every later write to a message by the route itself (outside the save's transaction) fails.
async function withRouteMessageWritesFailing(fn) {
  const original = routeDb.update;
  routeDb.update = function update(table) {
    if (table === messagesTable) return { set: () => ({ where: async () => { throw new Error("injected: message write failed"); } }) };
    return original.call(this, table);
  };
  try { return await fn(); } finally { routeDb.update = original; }
}
// The reply write inside the save's own transaction fails (so the whole save rolls back).
async function withInTransactionReplyFailing(fn) {
  const real = drizzle(client);
  setBuildDbForTest(new Proxy(real, { get(target, key) {
    if (key !== "transaction") return Reflect.get(target, key);
    return (work) => target.transaction((tx) => work(new Proxy(tx, { get(t, k) {
      if (k !== "update") return Reflect.get(t, k);
      return (table) => (table === messagesTable ? { set: () => ({ where: () => ({ returning: async () => { throw new Error("injected: reply write in the save failed"); } }) }) } : t.update(table));
    } })));
  } }));
  try { return await fn(); } finally { setBuildDbForTest(drizzle(client)); }
}
const versionsOf = async (conversationId) => Number((await client.query("SELECT count(*)::int AS n FROM build_revisions r JOIN build_projects p ON p.id = r.project_id WHERE p.conversation_id = $1", [conversationId])).rows[0].n);
const coasterSpec100 = JSON.stringify({ format: "vibhavgpt-model/1", name: "Coaster", units: "mm", parts: [{ type: "cylinder", radius: 50, height: 4 }] });

test("save succeeds and every later write to the message fails: a reload still shows the saved outcome, because the reply was saved with the version", async () => {
  setBuildDbForTest(drizzle(client));
  const before = await usageRows("modeler");
  queue.push(modelReply("A coaster.", coasterSpec100, "# Coaster"));
  const { complete } = await withRouteMessageWritesFailing(() => build("modeler", "Make a 3D printable coaster, 100 mm across and 4 mm thick"));
  assert.equal(complete.artifact.status, "saved");
  assert.match(complete.reply, /^3D model saved as version 1 [\s\S]*Saved model bounds: 100 × 100 × 4 mm\./);
  assert.deepEqual(await reloadedReplies("modeler", complete.conversationId), [complete.reply], "the reopened conversation shows the saved outcome, not 'Saving…'");
  assert.equal(await versionsOf(complete.conversationId), 1, "one version");
  assert.equal(await usageRows("modeler"), before + 1, "one model call, charged once");
});

test("the reply cannot be written in the save's transaction: the version rolls back with it, the failure reply is stored, and nothing is duplicated", async () => {
  const before = await usageRows("modeler");
  queue.push(modelReply("A coaster.", coasterSpec100, "# Coaster"));
  const { complete, error } = await withInTransactionReplyFailing(() => build("modeler", "Make a 3D printable coaster, 100 mm across"));
  assert.equal(complete, undefined, "the turn reports an error rather than a saved version");
  assert.ok(error, "an error event");
  const conversationId = (await client.query("SELECT id FROM conversations WHERE user_id = 'modeler' ORDER BY created_at DESC LIMIT 1")).rows[0].id;
  assert.equal(await versionsOf(conversationId), 0, "no version without its reply");
  assert.deepEqual(await reloadedReplies("modeler", conversationId), ["I couldn't save this build: something went wrong while saving it. Nothing was saved, so there is no project yet."], "the reopened conversation says it was not saved");
  assert.equal(await usageRows("modeler"), before + 1, "the one model call is charged once; nothing for the failed save");
});

test("both the in-transaction reply and the fallback failure reply fail: it says saving, then that the status is unavailable; never a claimed outcome", async () => {
  const before = await usageRows("modeler");
  queue.push(modelReply("A coaster.", coasterSpec100, "# Coaster"));
  const { complete } = await withRouteMessageWritesFailing(() => withInTransactionReplyFailing(() => build("modeler", "Make a 3D printable coaster, 90 mm across")));
  assert.equal(complete, undefined);
  const { id: conversationId } = (await client.query("SELECT id FROM conversations WHERE user_id = 'modeler' ORDER BY created_at DESC LIMIT 1")).rows[0];
  assert.equal(await versionsOf(conversationId), 0);
  assert.equal(await storedReply(conversationId), "Saving the 3D model…", "the stored text is VibhavGPT's placeholder, never the model's words");
  assert.deepEqual(await reloadedReplies("modeler", conversationId), ["Saving the 3D model…"], "right after, it is honestly still 'saving'");
  await client.query("UPDATE messages SET created_at = created_at - interval '5 minutes' WHERE conversation_id = $1", [conversationId]);
  assert.deepEqual(await reloadedReplies("modeler", conversationId), [BUILD_SAVE_STATUS_UNKNOWN_REPLY], "later, an unknown status, because nothing persisted establishes the outcome");
  assert.equal(await usageRows("modeler"), before + 1, "charged once");
});

// The save's transaction is held open (as a slow database would), so the build is still pending well past the grace period.
async function withSaveHeld(fn) {
  const real = drizzle(client);
  let arrived; const reached = new Promise((resolve) => { arrived = resolve; });
  let release; const gate = new Promise((resolve) => { release = resolve; });
  setBuildDbForTest(new Proxy(real, { get(target, key) {
    if (key !== "transaction") return Reflect.get(target, key);
    return async (work) => { arrived(); await gate; return target.transaction(work); };
  } }));
  try { return await fn({ reached, release }); } finally { setBuildDbForTest(drizzle(client)); }
}

test("a build still pending past the grace period is never reported as failed; when its save commits, the saved reply and exactly one version appear", async () => {
  const before = await usageRows("modeler");
  queue.push(modelReply("A coaster.", coasterSpec100, "# Coaster"));
  await withSaveHeld(async ({ reached, release }) => {
    const running = build("modeler", "Make a 3D printable coaster, 100 mm across, held");
    await reached; // the reply placeholder is stored; the save has not started
    const { id: conversationId } = (await client.query("SELECT id FROM conversations WHERE user_id = 'modeler' ORDER BY created_at DESC LIMIT 1")).rows[0];
    assert.equal(await storedReply(conversationId), "Saving the 3D model…");
    // Well past the grace period, still pending.
    await client.query("UPDATE messages SET created_at = created_at - interval '10 minutes' WHERE conversation_id = $1", [conversationId]);
    const pending = await reloadedReplies("modeler", conversationId);
    assert.deepEqual(pending, [BUILD_SAVE_STATUS_UNKNOWN_REPLY], "reopened while pending: the status is unavailable");
    assert.doesNotMatch(pending[0], /not saved|no (new )?version|failed|couldn't save|unchanged/i, "no claim of failure or of no version");
    assert.equal(await versionsOf(conversationId), 0, "(nothing has committed yet)");
    release(); // the original transaction now runs and commits
    const { complete } = await running;
    assert.equal(complete.artifact.status, "saved");
    assert.equal(complete.artifact.revision, 1);
    assert.deepEqual(await reloadedReplies("modeler", conversationId), [complete.reply], "reopened after the commit: the saved reply");
    assert.match(complete.reply, /^3D model saved as version 1 [\s\S]*Saved model bounds: 100 × 100 × 4 mm\./);
    assert.equal(await versionsOf(conversationId), 1, "exactly one version");
  });
  assert.equal(await usageRows("modeler"), before + 1, "charged once");
});

// ---- Holes through the object, washers and flat-sided rings are not supported: VibhavGPT says so, in its own words ------------------------

test("a washer: a solid stand-in is refused for its missing centre hole and repaired as a ring; the measured hole is reported, live and reloaded", async () => {
  const solid = JSON.stringify({ format: "vibhavgpt-model/1", name: "Washer", units: "mm", parts: [{ type: "cylinder", radius: 15, height: 2 }] });
  const washer = JSON.stringify({ format: "vibhavgpt-model/1", name: "Washer", units: "mm", parts: [{ type: "ring", outerRadius: 15, innerRadius: 5, height: 2 }] });
  queue.push(modelReply("Here is your washer, 30 mm across with a 10 mm hole through the middle.", solid), modelReply("Fixed.", washer));
  const { complete } = await build("washer", "Make a 3D printable washer, 30 mm across with a 10 mm hole through the middle");
  assert.match(sentContext(), /The request includes a hole through the centre \(a washer, spacer or flat-sided ring\)\. Build that part as a ring/, "the model is told");
  assert.equal(bodies.length, 2, "one repair");
  assert.match(sentContext(1), /model\.stl: a hole through the centre was asked for, but the generated shape is solid there\./);
  assert.equal(complete.artifact.status, "saved");
  assert.match(complete.reply, /Saved model bounds: 30 × 30 × 2 mm\.\n\nHole through the centre, measured on the saved file: present\./);
  assert.ok(!complete.reply.includes(THROUGH_HOLE_NOTICE), "a supported, measured hole gets no 'unverified' notice");
  assert.doesNotMatch(complete.reply, /Here is your washer|10 mm hole through the middle/, "the model's claim is not shown");
  assert.equal(await storedReply(complete.conversationId), complete.reply);
  assert.deepEqual(await reloadedReplies("washer", complete.conversationId), [complete.reply]);
});

test("a washer whose repair is still solid is not saved, and the reply says plainly why", async () => {
  const solid = JSON.stringify({ format: "vibhavgpt-model/1", name: "Washer", units: "mm", parts: [{ type: "cylinder", radius: 15, height: 2 }] });
  queue.push(modelReply("Here is your washer.", solid), modelReply("Here it is again.", solid));
  const { complete } = await build("washer", "Make a 3D printable washer, 30 mm across");
  assert.equal(bodies.length, 2);
  assert.equal(complete.artifact.status, "invalid");
  assert.equal(complete.artifact.code, "centre_hole_missing");
  assert.match(complete.reply, /^I couldn't save this build: the 3D design didn't have the hole through its centre: it came out solid there\. VibhavOS tried once more/);
  assert.equal(await versionsOf(complete.conversationId), 0);
});
test("an edit asking only for a hole: the shape did not change, so nothing is saved, and the notice says why", async () => {
  queue.push(modelReply("A coaster.", coasterSpec100, "# Coaster"));
  const made = await build("modeler", "Make a 3D printable coaster, 100 mm across and 4 mm thick");
  queue.push(modelReply("Added a keyring hole near the edge.", coasterSpec100, "# Coaster with a keyring hole"));
  const { complete } = await build("modeler", "Add a keyring hole near the edge", made.complete.conversationId);
  assert.equal(complete.artifact.status, "unchanged");
  assert.equal(complete.artifact.code, "feature_unsupported");
  assert.equal(complete.reply, `${THROUGH_HOLE_NOTICE} Because the shape itself did not change, nothing was saved and version 1 of your project is unchanged.`);
  assert.equal(await versionsOf(made.complete.conversationId), 1);
  assert.deepEqual((await reloadedReplies("modeler", made.complete.conversationId)).at(-1), complete.reply);
});

// ---- Actionable repair feedback, through the real route (2026-11-23, second real-model run) -----------------------------------------------
// The scripted corrected repair proves the plumbing (the instruction reaches the repair, a corrected file saves); it does not prove a real
// model will follow the instruction.
const RUN2_SPEC = await readFile(new URL("./fixtures/build-smoke-2026-11-23-run2/A-model.json", import.meta.url), "utf8");
const RUN2_PROSE = (await readFile(new URL("./fixtures/build-smoke-2026-11-23-run2/A-reply.txt", import.meta.url), "utf8")).trim();
const RIM_SPEC = JSON.stringify({ format: "vibhavgpt-model/1", name: "Circular Coaster", units: "mm", parts: [{ type: "cylinder", radius: 50, height: 4 }, { type: "revolve", profile: [[0, 4], [50, 4], [50, 6], [47, 6], [47, 4], [0, 4]] }] });
const RIM_PROMPT = "Make a 3D printable circular coaster, 100 mm across and 4 mm thick, with a raised rim";
const PLAIN_SYNTAX = /^I couldn't save this build: the 3D design came back in a form VibhavOS couldn't read\./;

test("the second run's missing-brace model.json gets an actionable repair instruction; a corrected repair saves, once, on the same route", async () => {
  const before = await usageRows("repairer");
  queue.push(modelReply(RUN2_PROSE, RUN2_SPEC, "# Circular Coaster"), modelReply("Fixed.", RIM_SPEC, "# Circular Coaster"));
  const { complete } = await build("repairer", RIM_PROMPT);
  assert.equal(bodies.length, 2, "exactly one repair");
  assertRepairOnSameRoute();
  assert.match(sentContext(1), /Your files could not be saved: model\.json: The model description is not valid JSON: it ended with an unclosed object \(opened at line 1, column 1\)\. Return the complete corrected file, including its closing brace\. The model was not saved\./);
  assert.doesNotMatch(sentContext(1), /column 219/, "the bare location that did not help is no longer the whole message");
  assert.equal(complete.artifact.status, "saved");
  assert.match(complete.reply, /^3D model saved as version 1 [\s\S]*Saved model bounds: 100 × 100 × 6 mm\./);
  assert.doesNotMatch(complete.reply, /brace|column|JSON|unclosed/, "no parser detail reaches the person");
  assert.equal(await storedReply(complete.conversationId), complete.reply);
  assert.equal(await usageRows("repairer"), before + 2, "two calls, each settled once");
});

test("the same malformed file repeated in the repair: nothing is saved, no second repair, and the reply is the truthful plain failure", async () => {
  const before = await usageRows("repairer");
  queue.push(modelReply(RUN2_PROSE, RUN2_SPEC), modelReply("Sure, let's fix the JSON formatting issue in `model.json`.", RUN2_SPEC), modelReply("never sent", RIM_SPEC));
  const { complete } = await build("repairer", RIM_PROMPT);
  assert.equal(bodies.length, 2, "one repair, then it stops");
  assertRepairOnSameRoute();
  assert.equal(complete.artifact.status, "invalid");
  assert.equal(complete.artifact.code, "model_json_syntax");
  assert.match(complete.reply, PLAIN_SYNTAX);
  assert.match(complete.reply, /VibhavOS tried once more and the second attempt had a problem too\. Nothing was saved, so there is no project yet\./);
  assert.doesNotMatch(complete.reply, /brace|column|unclosed|fix the JSON|Sure, let's/, "no parser detail and none of the model's words");
  assert.equal(await storedReply(complete.conversationId), complete.reply);
  assert.deepEqual(await reloadedReplies("repairer", complete.conversationId), [complete.reply]);
  assert.equal(await versionsOf(complete.conversationId), 0);
  assert.equal(await usageRows("repairer"), before + 2);
  queue.length = 0;
});

test("the same file in a reply cut off by the output limit is not repaired at all: a cut-off reply is never retried", async () => {
  finish = "length";
  queue.push(modelReply(RUN2_PROSE, RUN2_SPEC), modelReply("never sent", RIM_SPEC));
  const { complete } = await build("repairer", RIM_PROMPT);
  assert.equal(bodies.length, 1, "no repair for a cut-off reply");
  assert.equal(complete.artifact.code, "cut_off");
  assert.doesNotMatch(complete.reply, /brace|unclosed/);
  queue.length = 0;
});

// ---- A raised rim that is really there: created, edited, kept, measured (2026-11-23) ------------------------------------------------------
// The scripted model writes what each case needs; the route measures what it generates. A scripted success proves the representation, the
// checks and the plumbing, not that a real model will write it.
const { measureRound } = await import("../src/build/model-geometry.js");
const RUN3 = async (name) => readFile(new URL(`./fixtures/build-smoke-2026-11-23-run3/${name}`, import.meta.url), "utf8");
const plateWithRing = (R, base, width = 3, rise = 2) => JSON.stringify({ format: "vibhavgpt-model/1", name: "Circular Coaster", units: "mm", parts: [{ type: "cylinder", radius: R, height: base }, { type: "ring", outerRadius: R, innerRadius: R - width, height: rise, position: [0, 0, base] }] });
const savedStl = async (user, projectId, revision) => fileOf(user, projectId, revision, "model.stl");

test("create 100 mm with a 4 mm base and a raised rim, then edit to 110 mm and a 5 mm base: both measure as asked, and version 1 is unchanged", async () => {
  queue.push(modelReply("A coaster.", plateWithRing(50, 4)));
  const a = await build("rimmer", "Make a 3D printable circular coaster, 100 mm across and 4 mm thick, with a raised rim");
  assert.equal(bodies.length, 1, "no repair needed");
  assert.match(sentContext(), /The request includes a raised rim\. Build the rim as a ring part on top of the base at its edge/);
  assert.equal(a.complete.artifact.status, "saved");
  const v1 = measureRound(await savedStl("rimmer", a.complete.artifact.projectId, 1));
  assert.deepEqual([v1.diameter, v1.overallHeight, v1.centreThickness, v1.rimRise, v1.centreFlat], [[100, 100], 6, 4, 2, true]);

  queue.push(modelReply("Bigger.", plateWithRing(55, 5)));
  bodies.length = 0;
  const b = await build("rimmer", "Make it 110 mm across and 5 mm thick", a.complete.conversationId);
  assert.equal(bodies.length, 1);
  assert.match(sentContext(), /entry "model\.json"\)\. Change it rather than starting again/, "the edit is shown the description as the entry");
  assert.match(sentContext(), /<<<FILE path="model\.json">>>/);
  assert.match(sentContext(), /The current model has a raised rim and the person did not ask to remove it: keep it\./);
  assert.equal(b.complete.artifact.revision, 2);
  const v2 = measureRound(await savedStl("rimmer", a.complete.artifact.projectId, 2));
  assert.deepEqual([v2.diameter, v2.overallHeight, v2.centreThickness, v2.rimRise, v2.centreFlat], [[110, 110], 7, 5, 2, true]);
  const v1Again = measureRound(await savedStl("rimmer", a.complete.artifact.projectId, 1));
  assert.deepEqual([v1Again.diameter, v1Again.centreThickness, v1Again.rimRise], [[100, 100], 4, 2], "version 1 is still the original");
  assert.match(b.complete.reply, /Raised rim, measured on the saved file: its edge rises 2 mm above its middle\./);
});

test("the third run's outputs: A's solid layer is refused for its rim, B's draft with entry model.stl saves on the contract, B's zero-area profile is refused", async () => {
  // A: a plate plus a revolve that only climbs the outside, closed through the axis into a solid layer.
  queue.push(modelReply("A coaster.", await RUN3("A-model.json")), modelReply("Fixed.", plateWithRing(50, 4)));
  const a = await build("rimmer2", "Make a 3D printable circular coaster, 100 mm across and 4 mm thick, with a raised rim");
  assert.equal(bodies.length, 2);
  assert.match(sentContext(1), /a raised rim was asked for, but the generated shape has none: its middle is 6 mm high and its edge 6 mm/);
  assert.equal(a.complete.artifact.status, "saved");
  // B's first draft named entry "model.stl" and wrote only model.json: on the generated-entry contract that is accepted, and what is then
  // checked is its shape (a solid layer again, so the kept rim is missing), not its entry.
  const draftProject = (await RUN3("B-draft-project-line.txt")).trim();
  const draft = [draftProject.replace(/^<<<PROJECT kind="model" entry="model\.stl">>>$/, "") === "" ? "Updated." : "?", draftProject, file("model.json", await RUN3("B-draft-model.json")), file("README.md", "# Coaster")].join("\n");
  queue.push(draft, modelReply("Fixed.", await RUN3("B-repair-model.json")));
  bodies.length = 0;
  const b = await build("rimmer2", "Make it 110 mm across and 5 mm thick", a.complete.conversationId);
  assert.equal(bodies.length, 2);
  assert.doesNotMatch(sentContext(1), /is not among its files/, "the entry is no longer the problem");
  assert.match(sentContext(1), /the previous version has a raised rim and the request did not ask to remove it, but the generated shape has none/);
  // B's repair: a profile that encloses no area is refused (it would have added nothing); nothing is saved, and version 1 stays.
  assert.equal(b.complete.artifact.status, "invalid");
  assert.equal(b.complete.artifact.code, "model_schema");
  assert.match(b.complete.reply, /^I couldn't save this build: the 3D design used a shape or setting VibhavOS can't build yet/);
  assert.match(b.complete.reply, /Version 1 of your project is unchanged\./);
  assert.equal(await versionsOf(a.complete.conversationId), 1);
});

test("the generated-entry contract: model.stl is accepted only as the STL of a model.json in the same reply; any other missing entry is refused", async () => {
  const spec = plateWithRing(40, 3);
  const reply = (entry, files) => ["Made.", `<<<PROJECT kind="model" entry="${entry}">>>`, ...files].join("\n");
  // Named as the generated STL: saved in one call, and the saved entry is that STL.
  queue.push(reply("model.stl", [file("model.json", spec), file("README.md", "# x")]));
  const ok = await build("entrant", "Make a 3D printable coaster 80 mm across with a raised rim");
  assert.equal(bodies.length, 1, "no repair");
  assert.equal(ok.complete.artifact.status, "saved");
  assert.equal(ok.complete.artifact.entry, "model.stl");
  // An STL nothing generates: refused (then repaired, once).
  for (const [entry, files, note] of [
    ["other.stl", [file("model.json", spec)], "a different STL name"],
    ["model.stl", [file("lid.model.json", spec)], "lid.model.json generates lid.stl, not model.stl"],
    ["missing.html", [file("model.json", spec)], "an arbitrary missing file"],
  ]) {
    queue.push(reply(entry, files), reply(entry, files));
    bodies.length = 0;
    const { complete } = await build("entrant", "Make a 3D printable coaster 80 mm across");
    assert.equal(complete.artifact.status, "invalid", note);
    assert.equal(complete.artifact.code, "bad_entry", note);
    assert.equal(bodies.length, 2, `${note}: one repair, then it stops`);
    assert.match(sentContext(1), new RegExp(`The project's entry file \\(${entry.replace(".", "\\.")}\\) is not among its files`), note);
  }
});

test("asking to remove the rim is honoured and not checked for a rim; a square tray is not round, so nothing is claimed about its rim", async () => {
  queue.push(modelReply("A coaster.", plateWithRing(50, 4)));
  const a = await build("rimmer", "Make a 3D printable circular coaster, 100 mm across and 4 mm thick, with a raised rim");
  bodies.length = 0;
  queue.push(modelReply("Removed.", JSON.stringify({ format: "vibhavgpt-model/1", name: "Coaster", units: "mm", parts: [{ type: "cylinder", radius: 50, height: 4 }] })));
  const removed = await build("rimmer", "Remove the rim", a.complete.conversationId);
  assert.equal(bodies.length, 1);
  assert.doesNotMatch(sentContext(), /keep it\./, "no instruction to keep a rim the person asked to remove");
  assert.equal(removed.complete.artifact.status, "saved");
  assert.doesNotMatch(removed.complete.reply, /Raised rim/);
  const tray = JSON.stringify({ format: "vibhavgpt-model/1", name: "Tray", units: "mm", parts: [{ type: "box", size: [120, 80, 4], position: [0, 0, 2] }] });
  queue.push(modelReply("A tray.", tray));
  bodies.length = 0;
  const square = await build("rimmer", "Make a 3D printable rectangular tray, 120 by 80 mm, with a raised rim");
  assert.equal(bodies.length, 1, "not round: not checked, not refused");
  assert.equal(square.complete.artifact.status, "saved");
  assert.doesNotMatch(square.complete.reply, /Raised rim/, "and no rim is claimed");
});
