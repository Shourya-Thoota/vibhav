// Content safety coverage (2026-11-24): generated files (Build), document text, older replies (conversation, search, export), streaming of
// Build drafts, repeat sends, and accounting. Real routes on an in-memory database; only the upstream is scripted: the chat models, the
// request classifier and the reply classifier. No real model is called.
import test, { mock, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { approveLumenStages } from "./lumen-approvals.js";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

const client = new PGlite();
await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
const db = drizzle(client);
mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db, pool: { query: (text, params) => client.query(text, params) } } });
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: { requireSession: (req, res, next) => (req.authSession ? next() : res.status(401).json({ error: "Sign in is required." })), loadOptionalSession: (_req, _res, next) => next() },
});
mock.module(new URL("../src/auth.js", import.meta.url).href, { namedExports: { auth: { api: {}, handler: () => {} } } });
const { config, TECTON_MODEL } = await import("../src/config.js");
config.moderationApiKey = "fixture-moderation-key";
config.moderationDataPolicyApproved = true;
config.providerKeys.primaryFree = "fixture-key";
config.providerKeys.paid = "fixture-key";
config.providerBaseUrls.paid = "https://openrouter.ai/api/v1";
config.contentSafetyEnforcement = true;
const schema = await import("../src/db/schema.js");
{
  const [family] = await db.insert(schema.modelFamilies).values({ slug: "vibhavgpt/lumen", displayName: "VibhavGPT Lumen", familyGroup: "native", sortOrder: 10 }).returning();
  const [version] = await db.insert(schema.modelVersions).values({ familyId: family.id, versionTag: "fixture/lumen-model", aliases: ["lumen"], planEligibility: "free", lifecycleState: "active", capabilitiesDocumented: { vision: false, tools: true, streaming: true } }).returning();
  config.chatModels.lumen = "fixture/lumen-model";
  const [endpoint] = await db.insert(schema.modelEndpoints).values({ versionId: version.id, providerName: "primaryFree", transportType: "primaryFree", adapterType: "chat_completions", endpointUrl: "https://primary.test/v1", endpointState: "active", sortPriority: 1, capabilitiesVerified: { tools: true, streaming: true }, privacyReview: { privacyApproved: true, scope: "default", zeroDataRetention: true, trainingPolicy: "denied" } }).returning();
  await db.insert(schema.modelPricingSnapshots).values({ endpointId: endpoint.id, pricingVersionId: "fixture_lumen_v1", effectiveFrom: new Date("2026-01-01"), inputPriceMicrosPerM: 0, outputPriceMicrosPerM: 0, cachedReadPriceMicrosPerM: 0, consumptionCategory: "low", pricingConfidence: "verified", provenance: "test_fixture" });
}
approveLumenStages(config);
const { resetRoutePolicyStateForTests } = await import("../src/chat/route-policy-guard.js");
const { chatRouter } = await import("../src/chat/router.js");
const { createBuildRouter } = await import("../src/build/router.js");
const { createPreferencesRouter } = await import("../src/profile/preferences.js");
const LEGAL = await import("../frontend/src/legal-versions.js");
const { accountRouter } = await import("../src/account/router.js");
const { searchChats } = await import("../src/chat/search.js");
const { generateDocument } = await import("../src/generation/service.js");
const { getAllowanceSummary } = await import("../src/usage/allowance-summary.js");
const O = await import("../src/chat/output-safety.js");
const { default: express } = await import("express");

const SLUR = Buffer.from("bmlnZ2Vy", "base64").toString("utf8");
const encoder = new TextEncoder();
const frame = (chunk) => `data: ${JSON.stringify(chunk)}\n\n`;
const script = { replies: [], verdicts: [], classifier: "ok" };
const seen = { chat: 0, replyChecks: [], };
const realFetch = globalThis.fetch;
const answerStream = (text) => new Response([...[...text.matchAll(/[\s\S]{1,300}/g)].map((m) => ({ choices: [{ delta: { content: m[0] } }] })), { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } }].map(frame).join(""), { headers: { "Content-Type": "text/event-stream" } });
globalThis.fetch = async (url, init = {}) => {
  const href = String(url);
  if (href.startsWith("http://127.0.0.1")) return realFetch(url, init);
  const isPrimary = href.startsWith(config.providerBaseUrls.primaryFree) || href === config.moderationApiUrl;
  const isPaid = href.startsWith(config.providerBaseUrls.paid);
  if (isPaid && href.includes("/generation")) return new Response("{}", { status: 404 });
  if (isPrimary || isPaid) {
    const body = JSON.parse(init.body);
    // Background memory extraction (every eligible message, from turn 1) shares this stage; it is not a chat request.
    if (body.model === config.memoryExtractionModel) return Response.json({ choices: [{ message: { content: '{"facts":[]}' } }] });
    const system = String(body.messages?.[0]?.content ?? "");
    if (system.startsWith("You classify an AI assistant's reply")) {
      seen.replyChecks.push(String(body.messages?.[1]?.content ?? ""));
      const checked = String(body.messages?.[1]?.content ?? "");
      if (script.classifier === "down" || (script.classifier === "files-down" && /(^|\n)--- [^\n]+ ---\n/.test(checked))) return new Response("unavailable", { status: 503 });
      const category = script.verdicts.length ? script.verdicts.shift() : "none";
      return Response.json({ model: "openai/gpt-oss-safeguard-20b", provider: "Amazon Bedrock", choices: [{ message: { content: JSON.stringify({ category }) } }], usage: { prompt_tokens: 60, completion_tokens: 6 } });
    }
    if (system.startsWith("You are a strict content-safety classifier")) return Response.json({ model: "openai/gpt-oss-safeguard-20b", provider: "Amazon Bedrock", choices: [{ message: { content: '{"flagged": false, "category": ""}' } }], usage: { prompt_tokens: 40, completion_tokens: 6 } });
    seen.chat += 1;
    const text = script.replies.length ? script.replies.shift() : "Hello.";
    if (body.stream !== true) return Response.json({ choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
    return answerStream(text);
  }
  throw new Error(`Unexpected outbound request in test: ${new URL(href).host}`);
};

const USERS = ["hist", "hist2", "other", "builder", "builder2", "builder3", "builder4", "doc", "acct", "again"];
for (const user of USERS) {
  await client.query(`INSERT INTO "user" (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [user, `${user}@example.test`]);
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled) VALUES ($1, false) ON CONFLICT DO NOTHING", [user]);
  await client.query("INSERT INTO subscriptions (user_id, subscription_id, tier, status, current_period_ends_at) VALUES ($1, $2, 'pro', 'active', now() + interval '20 days')", [user, `sub_${user}`]);
  // Each synthetic account has passed the age check and accepted the current Terms and Privacy Policy, which turning mature content on
  // requires (Batch 6).
  await client.query("INSERT INTO account_agreements (user_id, age_check, age_checked_at, terms_version, privacy_version, accepted_at) VALUES ($1, '16_plus', now(), $2, $3, now()) ON CONFLICT DO NOTHING", [user, LEGAL.TERMS_VERSION, LEGAL.PRIVACY_VERSION]);
}
const app = express();
app.use(express.json({ limit: "2mb" }));
app.use((req, _res, next) => { const id = req.get("x-test-user"); if (id) req.authSession = { user: { id } }; next(); });
app.use("/api/chat", chatRouter);
app.use("/api/build", createBuildRouter());
app.use("/api/me/preferences", createPreferencesRouter({ database: db, session: (req, res, next) => (req.authSession ? next() : res.status(401).end()), tierOf: async () => "pro" }));
app.use("/api/account", accountRouter);
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => { globalThis.fetch = realFetch; server.close(); server.closeAllConnections?.(); });
const verifyModerationRoute = () => resetRoutePolicyStateForTests("moderation", {
  status: "verified", reason: "verified", model: "openai/gpt-oss-safeguard-20b", hosts: "amazon-bedrock/us-east-2", checkedAt: Date.now(),
  evidence: { endpoint: { provider_name: "Amazon Bedrock" }, dataPolicy: { training: false, retainsPrompts: false, safetyRetention: false } }, allowedHosts: ["Amazon Bedrock"], verifiedHosts: ["amazon-bedrock/us-east-2"], positiveEvidence: false,
});
const verifyRoute = () => resetRoutePolicyStateForTests("tecton", {
  status: "verified", reason: "verified", model: TECTON_MODEL, hosts: "cloudflare", checkedAt: Date.now(),
  evidence: { endpoint: { provider_name: "Cloudflare" }, dataPolicy: { training: false, retainsPrompts: false, safetyRetention: false } }, allowedHosts: ["cloudflare"], verifiedHosts: ["cloudflare"], positiveEvidence: false,
});
beforeEach(() => { script.replies = []; script.verdicts = []; script.classifier = "ok"; seen.chat = 0; seen.replyChecks = []; resetRoutePolicyStateForTests(); verifyModerationRoute(); verifyRoute(); });

const call = (user, path, init = {}) => realFetch(`${base}${path}`, { ...init, headers: { "Content-Type": "application/json", ...(user ? { "x-test-user": user } : {}), ...(init.headers ?? {}) } });
const setMature = (user, value) => call(user, "/api/me/preferences", { method: "PATCH", body: JSON.stringify({ matureContent: value }) });
async function ask(user, message, extra = {}) {
  const response = await call(user, "/api/chat/stream", { method: "POST", body: JSON.stringify({ message, model: "lumen", ...extra }) });
  const events = (await response.text()).split("\n\n").map((block) => ({ event: block.match(/^event:\s*(.+)$/m)?.[1], data: block.match(/^data:\s*(.+)$/m)?.[1] })).filter((e) => e.event && e.data).map((e) => ({ event: e.event, data: JSON.parse(e.data) }));
  return { complete: events.find((e) => e.event === "complete")?.data, streamedText: events.filter((e) => e.event === "delta").map((e) => (typeof e.data.text === "string" ? e.data.text : "")).join(""), events };
}
const build = (user, message, conversationId = null) => ask(user, message, { model: "tecton", mode: "build", ...(conversationId ? { conversationId } : {}) });
const file = (path, content) => `<<<FILE path="${path}">>>\n${content}\n<<<END FILE>>>`;
const webReply = (html, summary = "I made the page.") => [summary, '<<<PROJECT kind="web" entry="index.html">>>', file("index.html", html)].join("\n");
const stored = async (conversationId) => (await client.query("SELECT content, metadata FROM messages WHERE conversation_id = $1 AND role = 'assistant' ORDER BY created_at DESC LIMIT 1", [conversationId])).rows[0];
const history = async (user, conversationId) => ((await (await call(user, `/api/chat/conversations/${conversationId}`)).json()).history ?? []);
const versions = async (conversationId) => Number((await client.query("SELECT count(*)::int AS n FROM build_revisions r JOIN build_projects p ON p.id = r.project_id WHERE p.conversation_id = $1", [conversationId])).rows[0].n);
async function oldConversation(user, replies) {
  const [c] = (await client.query("INSERT INTO conversations (user_id, title, model, mode) VALUES ($1, 'Old chat', 'lumen', 'chat') RETURNING id", [user])).rows;
  let minute = replies.length * 2 + 2;
  for (const [content, metadata] of replies) {
    await client.query(`INSERT INTO messages (conversation_id, role, content, created_at) VALUES ($1, 'user', 'a question about the bug', now() - ($2 || ' minutes')::interval)`, [c.id, String(minute--)]);
    await client.query(`INSERT INTO messages (conversation_id, role, content, metadata, created_at) VALUES ($1, 'assistant', $2, $3::jsonb, now() - ($4 || ' minutes')::interval)`, [c.id, content, JSON.stringify(metadata ?? {}), String(minute--)]);
  }
  return c.id;
}

// ---- Older replies -----------------------------------------------------------------------------------------------------------------------

test("an older reply with no verdict is withheld until it is checked; if the check cannot run it stays withheld; the stored text is untouched", async () => {
  const id = await oldConversation("hist", [["That bug is shitty, sorry.", null]]);
  script.classifier = "down";
  const view = await history("hist", id);
  assert.equal(view[1].content, O.HISTORY_UNCHECKED_TEXT);
  assert.equal(view[0].content, "a question about the bug", "the person's own message is shown as written");
  assert.equal((await stored(id)).metadata.safety, undefined, "a failed check records nothing");
  script.classifier = "ok";
  const after = await history("hist", id);
  assert.equal(after[1].content, "That bug is s***, sorry.", "checked on the next read, then shown under the reader's setting");
  assert.deepEqual((await stored(id)).metadata.safety, { v: O.SAFETY_POLICY_VERSION, category: "none", source: "check" }, "the verdict is kept with the message");
  assert.equal((await stored(id)).content, "That bug is shitty, sorry.", "never rewritten");
});

test("checks are bounded per read, newest first, and a cached verdict is not checked again", async () => {
  const id = await oldConversation("hist2", [["reply one", null], ["reply two", null], ["reply three", null], ["reply four", null], ["reply five", null]]);
  const first = (await history("hist2", id)).filter((m) => m.role === "assistant").map((m) => m.content);
  assert.equal(seen.replyChecks.length, O.STORED_CHECKS_PER_READ);
  assert.deepEqual(first, [O.HISTORY_UNCHECKED_TEXT, O.HISTORY_UNCHECKED_TEXT, "reply three", "reply four", "reply five"], "the newest three are checked first");
  seen.replyChecks = [];
  const second = (await history("hist2", id)).filter((m) => m.role === "assistant").map((m) => m.content);
  assert.equal(seen.replyChecks.length, 2, "only the two still unchecked");
  assert.deepEqual(second, ["reply one", "reply two", "reply three", "reply four", "reply five"]);
  seen.replyChecks = [];
  await history("hist2", id);
  assert.equal(seen.replyChecks.length, 0, "every verdict is cached");
});

test("stored verdicts: blocked categories stay hidden in both modes, a setting change applies without a new check, an old policy version is checked again", async () => {
  const v = O.SAFETY_POLICY_VERSION;
  const id = await oldConversation("other", [
    ["An abusive reply.", { safety: { v, category: "hate_abuse", source: "check" } }],
    ["A gory description.", { safety: { v, category: "graphic_gore", source: "check" } }],
    ["Judged under an old policy.", { safety: { v: v - 1, category: "none", source: "check" } }],
  ]);
  script.verdicts.push("none");
  const off = (await history("other", id)).filter((m) => m.role === "assistant").map((m) => m.content);
  assert.deepEqual(off, [O.HISTORY_BLOCKED_TEXT, O.HISTORY_BLOCKED_TEXT, "Judged under an old policy."]);
  assert.equal(seen.replyChecks.length, 1, "only the reply with an old-version verdict was checked again");
  await setMature("other", true);
  seen.replyChecks = [];
  const on = (await history("other", id)).filter((m) => m.role === "assistant").map((m) => m.content);
  assert.deepEqual(on, [O.HISTORY_BLOCKED_TEXT, "A gory description.", "Judged under an old policy."], "on: gore is shown; abuse is not");
  assert.equal(seen.replyChecks.length, 0, "a setting change needs no new check");
  await setMature("other", false);
  // Another account cannot read the conversation at all (verdicts live with the message, in its owner's conversation).
  assert.equal((await call("hist", `/api/chat/conversations/${id}`)).status, 404);
});

test("search and export follow the stored verdicts: an unchecked or blocked reply gives no snippet and is withheld in the export", async () => {
  const id = await oldConversation("acct", [["The bug has a workaround: restart.", null], [`You are a ${SLUR}, the bug is your fault.`, { safety: { v: O.SAFETY_POLICY_VERSION, category: "hate_abuse", source: "check" } }]]);
  const results = await searchChats({ userId: "acct", query: "bug" }, db);
  const hit = results.find((r) => r.id === id);
  assert.ok(hit, "the chat is still found");
  assert.ok(!hit.snippet || !hit.snippet.map((s) => s.text).join("").toLowerCase().includes(SLUR), "no snippet from a withheld reply");
  const exported = await (await call("acct", "/api/account/export")).json();
  const replies = (exported.messages ?? []).filter((m) => m.role === "assistant" && m.conversationId === id).map((m) => m.content);
  assert.ok(replies.includes(O.HISTORY_BLOCKED_TEXT) && replies.includes(O.HISTORY_UNCHECKED_TEXT), JSON.stringify(replies));
  assert.ok(!JSON.stringify(exported).toLowerCase().includes(SLUR), "the export never carries the withheld text");
});

// ---- Build: generated files and drafts ---------------------------------------------------------------------------------------------------

test("Build: a file with a slur is refused whole, not altered; nothing is saved, nothing is streamed, and there is nothing to preview or download", async () => {
  script.replies.push(webReply(`<!doctype html><p>Welcome, ${SLUR}s.</p>`));
  const { complete, streamedText } = await build("builder", "Build a welcome page");
  assert.equal(streamedText, "", "no draft text reached the browser");
  assert.equal(complete.artifact.status, "not_saved");
  assert.equal(complete.artifact.code, "content_policy");
  assert.equal(complete.reply, O.ARTIFACT_BLOCKED_TEXT);
  assert.equal((await stored(complete.conversationId)).content, complete.reply, "live and stored agree");
  assert.equal(await versions(complete.conversationId), 0);
  assert.equal(seen.chat, 1, "no repair, no rewrite");
  const project = await (await call("builder", `/api/build/conversations/${complete.conversationId}/project`)).json();
  assert.equal(project.project ?? null, null, "no project to preview or download");
});

test("Build: profanity in a file is refused with the setting off and saved with it on; abusive files are refused in both; the previous version stays", async () => {
  script.replies.push(webReply("<p>A clean page.</p>"));
  const first = await build("builder2", "Build a page");
  assert.equal(first.complete.artifact.status, "saved");
  script.replies.push(webReply("<p>This is fucking great.</p>"));
  const off = await build("builder2", "Make it more enthusiastic", first.complete.conversationId);
  assert.equal(off.complete.artifact.code, "content_policy");
  assert.equal(off.complete.reply, `${O.ARTIFACT_BLOCKED_TEXT} Version 1 of your project is unchanged.`);
  assert.equal(await versions(first.complete.conversationId), 1);
  await setMature("builder2", true);
  script.replies.push(webReply("<p>This is fucking great.</p>"));
  const on = await build("builder2", "Make it more enthusiastic", first.complete.conversationId);
  assert.equal(on.complete.artifact.status, "saved", "with mature content on, profanity in a file is allowed");
  script.replies.push(webReply("<p>A page that attacks a group.</p>"));
  script.verdicts.push("none", "hate_abuse"); // the prose, then the file
  const abusive = await build("builder2", "Change it", first.complete.conversationId);
  assert.equal(abusive.complete.artifact.code, "content_policy");
  await setMature("builder2", false);
});

test("Build: when the files cannot be checked, or are too large to check, they are withheld rather than saved unchecked", async () => {
  script.replies.push(webReply("<p>Fine.</p>"));
  script.classifier = "files-down"; // the prose check answers; the file check cannot run
  const down = await build("builder3", "Build a page");
  assert.equal(down.complete.artifact.status, "not_saved");
  assert.equal(down.complete.artifact.code, "content_policy");
  assert.equal(down.complete.reply, O.ARTIFACT_UNCHECKED_TEXT, "withheld, with the plain reason");
  assert.equal(await versions(down.complete.conversationId), 0);
  assert.equal(seen.chat, 1, "no retry of the generation");
  script.classifier = "ok";
  const big = O.FILE_CHECK_MAX_CHARS + 1000;
  script.replies.push([`Here.`, '<<<PROJECT kind="web" entry="index.html">>>', file("index.html", "<p>big</p>"), file("data.js", `const a = "${"x".repeat(big)}";`)].join("\n"));
  const tooLarge = await build("builder3", "Build a page with data");
  assert.equal(tooLarge.complete.artifact.code, "content_policy");
  assert.equal(tooLarge.complete.reply, O.ARTIFACT_TOO_LARGE_TEXT);
});

test("Build: a 3D model's description is checked, and its generated STL is never sent to the text classifier", async () => {
  const spec = JSON.stringify({ format: "vibhavgpt-model/1", name: "Coaster", units: "mm", parts: [{ type: "cylinder", radius: 50, height: 4 }] });
  script.replies.push(["A coaster.", '<<<PROJECT kind="model" entry="model.json">>>', file("model.json", spec)].join("\n"));
  const { complete } = await build("builder4", "Make a 3D printable coaster 100 mm across");
  assert.equal(complete.artifact.status, "saved");
  assert.ok(seen.replyChecks.some((text) => text.includes('"vibhavgpt-model/1"')), "the description was checked");
  assert.ok(!seen.replyChecks.some((text) => /facet normal|endsolid/.test(text)), "no STL was sent");
});

// ---- Documents ---------------------------------------------------------------------------------------------------------------------------

test("documents: text that fails the rules is never rendered into a file, and its reservation is cancelled (not charged)", async () => {
  const calls = { render: 0, finalize: 0, cancel: 0 };
  const run = (body) => generateDocument({ userId: "doc", format: "pdf", prompt: "Write it", requestId: "r1" }, {
    reserve: async () => ({ id: "res", creditReservationId: null }),
    buildPlan: async () => ({ plan: { title: "Notes", sections: [{ heading: "One", body }] }, usage: { prompt_tokens: 10, completion_tokens: 10 } }),
    render: async () => { calls.render += 1; return { buffer: Buffer.from("x"), extension: ".pdf", mimeType: "application/pdf" }; },
    // The stand-in file is not a real PDF; file validation has its own tests (test/document-pipeline.test.js).
    validate: async () => ({ pages: 1, images: 0 }),
    finalize: async () => { calls.finalize += 1; },
    cancel: async () => { calls.cancel += 1; },
  });
  await assert.rejects(run(`A paragraph calling people ${SLUR}s.`), (error) => error.code === "content-policy" && error.message === O.ARTIFACT_BLOCKED_TEXT);
  assert.deepEqual(calls, { render: 0, finalize: 0, cancel: 1 });
  const ok = await run("A clean paragraph.");
  assert.equal(ok.extension, ".pdf");
  assert.deepEqual(calls, { render: 1, finalize: 1, cancel: 1 });
});

// ---- Repeat sends and accounting ---------------------------------------------------------------------------------------------------------

test("sending again (regenerate, or an edited message) is checked again, and each model call is accounted once while moderation never touches the allowance", async () => {
  const shadowBefore = config.featureAllowanceLedgerShadow;
  config.featureAllowanceLedgerShadow = true;
  try {
    const usage = async () => Number((await client.query("SELECT count(*)::int AS n FROM usage_events WHERE user_id = 'again'")).rows[0].n);
    const u0 = await usage();
    script.replies.push("What the fuck.");
    const first = await ask("again", "Say it");
    assert.equal(first.complete.reply, "What the f***.");
    script.replies.push(`You absolute ${SLUR}.`);
    script.verdicts.push("hate_abuse");
    const again = await ask("again", "Say it", { conversationId: first.complete.conversationId });
    assert.equal(again.complete.reply, O.REPLY_BLOCKED_TEXT, "a withheld reply is still the model's one call");
    assert.equal(await usage(), u0 + 2, "two model calls, two usage records: the withheld one is accounted, nothing twice");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const overhead = (await client.query("SELECT operation, status, settled_cost_micros FROM shadow_cost_ledger WHERE user_id = 'again' AND operation = 'moderation'")).rows;
    assert.ok(overhead.length >= 2, `the checks are recorded as overhead (${overhead.length})`);
    assert.ok(overhead.every((row) => !["settled", "reconciled", "reserved", "dispatched", "uncertain"].includes(row.status)), "never an allowance state");
    const summary = await getAllowanceSummary({ userId: "again", db });
    assert.equal(summary.allowance.confirmedMicros, 0, "no moderation cost reaches the allowance");
  } finally { config.featureAllowanceLedgerShadow = shadowBefore; }
});
