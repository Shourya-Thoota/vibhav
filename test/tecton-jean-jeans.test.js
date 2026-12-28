// Batch 5 regression: the owner's "Jean Jeans" store, end to end through the REAL chat router and /api/build over a real Postgres (PGlite).
// Only the model upstream (a queue of fixed replies) and the photo search (a stub) are scripted. No paid request is made; nothing is bought.
//
// What went wrong before:
//   - Photos: Tecton was told to use no images from other sites, and the preview allows images only from inside the document, so "real stock
//     photos" came out as hotlinked or invented addresses that showed as broken images.
//   - Follow-ups: every follow-up had to write back every file it was shown. "Add prices and a cart" to a real store meant rewriting the whole
//     store in one reply, which ran past the reply's length limit, was cut off, failed its one repair the same way, and lost the change.
//   - A Retry after a dropped connection started a second, separately charged build of the same change while the first was still running.

import test, { mock, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { FOLLOW_UP, PHOTO_IDS, firstBuildReply, followUpReply, mismatchedReply, openverseStub } from "./fixtures/jean-jeans.js";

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
const { BUILD_PROTOCOL_INSTRUCTION } = await import("../src/build/artifacts.js");
const { default: express } = await import("express");

const encoder = new TextEncoder();
const queue = [];
const hooks = { beforeReply: null };
let finish = "stop";
const bodies = [];
const photoRequests = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const href = String(url);
  if (href.startsWith(config.providerBaseUrls.paid)) {
    if (href.includes("/generation")) return new Response("{}", { status: 404 });
    bodies.push(JSON.parse(init.body));
    const text = queue.length ? queue.shift() : "";
    if (hooks.beforeReply) { const run = hooks.beforeReply; hooks.beforeReply = null; await run(init?.signal); }
    return new Response(new ReadableStream({ start(c) {
      for (let i = 0; i < text.length; i += 400) c.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(i, i + 400) } }] })}\n\n`));
      c.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }], usage: { prompt_tokens: 50, completion_tokens: 200 } })}\n\n`));
      c.close();
    } }), { headers: { "Content-Type": "text/event-stream" } });
  }
  const photo = openverseStub(href);
  if (photo) { photoRequests.push({ href, init }); return photo; }
  if (href.startsWith("http://127.0.0.1")) return realFetch(url, init);
  throw new Error(`Unexpected outbound request in test: ${new URL(href).host}`);
};
const verifyRoute = () => resetRoutePolicyStateForTests("tecton", {
  status: "verified", reason: "verified", model: TECTON_MODEL, hosts: "cloudflare", checkedAt: Date.now(),
  evidence: { endpoint: { provider_name: "Cloudflare" }, dataPolicy: { training: false, retainsPrompts: false, safetyRetention: false } }, allowedHosts: ["cloudflare"], verifiedHosts: ["cloudflare"], positiveEvidence: false,
});
for (const user of ["jean", "jean2"]) {
  await client.query(`INSERT INTO "user" (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [user, `${user}@example.com`]);
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled) VALUES ($1, false) ON CONFLICT DO NOTHING", [user]);
  await client.query("INSERT INTO subscriptions (user_id, subscription_id, tier, status, current_period_ends_at) VALUES ($1, $2, 'pro', 'active', now() + interval '20 days')", [user, `sub_${user}`]);
}
const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.authSession = { user: { id: req.get("x-test-user") } }; next(); });
app.use("/api/chat", chatRouter);
app.use("/api/build", createBuildRouter());
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
after(async () => { globalThis.fetch = realFetch; await new Promise((resolve) => server.close(resolve)); server.closeAllConnections?.(); await client.close(); });
beforeEach(() => { bodies.length = 0; queue.length = 0; photoRequests.length = 0; finish = "stop"; resetRoutePolicyStateForTests(); verifyRoute(); });

const parseEvents = (text) => text.split("\n\n").map((b) => ({ event: b.match(/^event:\s*(.+)$/m)?.[1], data: b.match(/^data:\s*(.+)$/m)?.[1] })).filter((e) => e.event && e.data).map((e) => ({ event: e.event, data: JSON.parse(e.data) }));
const post = (user, message, conversationId, init = {}) => realFetch(`${baseUrl}/api/chat/stream`, {
  method: "POST", ...init, headers: { "Content-Type": "application/json", "x-test-user": user, ...(init.headers ?? {}) },
  body: JSON.stringify({ message, model: "tecton", mode: "build", ...(conversationId ? { conversationId } : {}) }),
});
async function build(user, message, conversationId = null) {
  const events = parseEvents(await (await post(user, message, conversationId)).text());
  return { complete: events.find((e) => e.event === "complete")?.data, error: events.find((e) => e.event === "error")?.data, events };
}
const get = (user, path) => realFetch(`${baseUrl}${path}`, { headers: { "x-test-user": user } });
const projectOf = async (user, conversationId) => (await (await get(user, `/api/build/conversations/${conversationId}/project`)).json()).project;
const fileOf = async (user, projectId, revision, path) => (await get(user, `/api/build/projects/${projectId}/revisions/${revision}/file?path=${encodeURIComponent(path)}`)).text();
const previewOf = async (user, projectId, revision) => get(user, `/api/build/projects/${projectId}/revisions/${revision}/preview`);
const sentContext = (index = 0) => bodies[index].messages.map((m) => m.content).join("\n");
const usageEvents = async (user) => Number((await client.query("SELECT count(*)::int AS n FROM usage_events WHERE user_id = $1", [user])).rows[0].n);

let store = null;
let v1Files = null;

test("1-2. a jeans store is generated: its photos are real, credited and load in the preview", async () => {
  queue.push(firstBuildReply);
  const { complete } = await build("jean", "Build a functional jeans e-commerce website called Jean Jeans, with product photos and fit filters.");
  assert.equal(complete.artifact.status, "saved");
  assert.equal(complete.artifact.revision, 1);
  store = complete;
  const paths = complete.artifact.files.map((file) => file.path);
  assert.deepEqual([...paths].sort(), ["CREDITS.md", "app.js", "index.html", "styles.css"], "the store's files and the photo credits");

  const app = await fileOf("jean", complete.artifact.projectId, 1, "app.js");
  assert.doesNotMatch(app, /stock:/, "every stock: photo was resolved");
  assert.equal((app.match(/https:\/\/api\.openverse\.org\/v1\/images\/[0-9a-f-]{36}\/thumb\//g) ?? []).length, 4, "four product photos");
  const credits = await fileOf("jean", complete.artifact.projectId, 1, "CREDITS.md");
  assert.match(credits, /# Photo credits/);
  assert.match(credits, /Fixture Photographer, BY 4\.0, https:\/\/example\.org\/photo\/0 <!-- openverse:/);
  assert.equal(photoRequests.filter((r) => r.href.includes("license_type=commercial") && r.href.includes("mature=false")).length, 4, "one search per subject, commercial-use licences only");
  for (const { init } of photoRequests) assert.equal(init.headers["User-Agent"], "VibhavGPT-Build/1.0", "a generic client name, nothing about the person");
  assert.doesNotMatch(photoRequests.map((r) => r.href).join(" "), /Jean%20Jeans|e-commerce/i, "only the photo subjects leave the server");

  const preview = await previewOf("jean", complete.artifact.projectId, 1);
  assert.equal(preview.status, 200);
  const { html } = await preview.json();
  assert.match(html, /default-src 'none'/, "the preview's own policy is unchanged");
  assert.match(html, /img-src data: blob:/);
  assert.doesNotMatch(html, /api\.openverse\.org|stock:/, "no photo is loaded from another site by the page itself");
  assert.equal((html.match(/data:image\/jpeg;base64,/g) ?? []).length, 4, "the four photos are inlined");
  assert.match(html, /Denim that fits the way you live/);
  v1Files = { app, html: await fileOf("jean", complete.artifact.projectId, 1, "index.html"), css: await fileOf("jean", complete.artifact.projectId, 1, "styles.css") };
});

test("3-5. the follow-up (real photos, prices, a working cart) edits the existing store instead of starting again", async () => {
  assert.ok(store, "runs after the store is generated");
  queue.push(followUpReply);
  const before = await usageEvents("jean");
  const { complete } = await build("jean", FOLLOW_UP, store.conversationId);
  assert.equal(bodies.length, 1, "one model call: no repair was needed");
  assert.equal(await usageEvents("jean") - before, 1, "and one charge");
  const context = sentContext(0);
  assert.match(context, /The current project \(version 1, kind "web", entry "index.html"\)/, "the follow-up was given the project");
  assert.match(context, /<<<FILE path="app\.js">>>[\s\S]*const products = \[/, "with its code");
  assert.match(context, /Make only the change asked for, with EDIT blocks/);
  assert.match(context, /stock:/, "and told how to ask for photos");

  assert.equal(complete.artifact.status, "saved");
  assert.equal(complete.artifact.revision, 2);
  assert.equal(complete.artifact.projectId, store.artifact.projectId, "the same project");
  const id = store.artifact.projectId;
  const app = await fileOf("jean", id, 2, "app.js");
  const page = await fileOf("jean", id, 2, "index.html");
  const css = await fileOf("jean", id, 2, "styles.css");
  // The edit kept what it did not touch: the product photos, the filters and the rest of the stylesheet are exactly as they were.
  for (const line of v1Files.app.split("\n").filter((l) => /image: "https:|data-fit|function render/.test(l))) assert.ok(app.includes(line), `kept: ${line.trim()}`);
  for (const rule of v1Files.css.split("\n")) assert.ok(css.includes(rule), `the stylesheet keeps: ${rule}`);
  assert.ok(page.includes('<div class="filters" role="group" aria-label="Filter by fit">'));
  // Prices and a cart that can add, change quantities, remove and total.
  assert.match(app, /"indigo-slim": 79, "stonewash-straight": 69, "black-wide": 85, "raw-straight": 120/);
  for (const need of [/function renderCart/, /function change\(id, by\)/, /\.matches\("\.remove"\)/, /cart-total/, /no payment was taken/]) assert.match(app, need);
  assert.match(page, /id="cart-count"/);
  assert.match(page, /class="hero-photo" src="https:\/\/api\.openverse\.org\/v1\/images\/[0-9a-f-]{36}\/thumb\/"/, "the new hero photo is a real one");
  const credits = await fileOf("jean", id, 2, "CREDITS.md");
  assert.equal((credits.match(/<!-- openverse:/g) ?? []).length, new Set([...`${app}${page}`.matchAll(/images\/([0-9a-f-]{36})\/thumb/g)].map((m) => m[1])).size, "one credit per photo used");
  assert.doesNotMatch(complete.reply ?? "", /<<<|FIND|REPLACE/, "the reply shows no edit markers");

  const { html } = await (await previewOf("jean", id, 2)).json();
  assert.equal((html.match(/data:image\/jpeg;base64,/g) ?? []).length, 5, "the hero and four product photos are inlined");
  assert.match(html, /Add to cart/);
  assert.ok(PHOTO_IDS.some((pid) => app.includes(pid)));
});

test("6. a failed edit keeps the last working version, says so, and offers a way forward", async () => {
  assert.ok(store);
  queue.push(mismatchedReply, mismatchedReply);
  const { complete } = await build("jean", "Show the prices in euros", store.conversationId);
  assert.equal(bodies.length, 2, "one repair was tried");
  assert.match(sentContext(1), /copy each FIND text exactly from the current file/, "the repair was told exactly what to fix");
  assert.equal(complete.artifact.status, "invalid");
  assert.equal(complete.artifact.code, "edit_mismatch");
  assert.match(complete.reply, /Version 2 of your project is unchanged/);
  assert.match(complete.reply, /try the change again/);
  const project = await projectOf("jean", store.conversationId);
  assert.equal(project.current.revision, 2, "the working version stays current");
  assert.match(await fileOf("jean", store.artifact.projectId, 2, "app.js"), /function renderCart/);
  assert.equal((await previewOf("jean", store.artifact.projectId, 2)).status, 200, "and still previews");
});

test("6b. a cut-off reply saves nothing and keeps the last working version", async () => {
  finish = "length";
  queue.push(followUpReply.slice(0, 900));
  const { complete, error } = await build("jean", "Add a size selector", store.conversationId);
  assert.equal(error, undefined);
  assert.equal(complete.artifact.status, "invalid");
  assert.equal(complete.artifact.code, "cut_off");
  assert.doesNotMatch(complete.reply, /<<<|FIND|REPLACE/, "no raw edit markers are shown");
  assert.match(complete.reply, /Version 2 of your project is unchanged/);
  assert.equal((await projectOf("jean", store.conversationId)).current.revision, 2);
});

test("a Retry while the last change is still being written is refused, not charged twice; the page can follow the running one", async () => {
  let second = null;
  hooks.beforeReply = async () => {
    const before = bodies.length;
    second = await post("jean", FOLLOW_UP, store.conversationId);
    second = { status: second.status, body: await second.json(), calls: bodies.length - before };
  };
  queue.push("I can make that change. Which colour would you like?");
  const first = await build("jean", "Change the accent colour", store.conversationId);
  assert.ok(first.complete, "the first change finished");
  assert.equal(second.status, 409);
  assert.equal(second.body.code, "build_in_progress");
  assert.match(second.body.replyId, /^[0-9a-f-]{36}$/);
  assert.equal(second.body.replyId, first.events.find((e) => e.event === "reply").data.replyId, "it names the running reply");
  assert.equal(second.calls, 0, "no model call was made for the retry");
  assert.doesNotMatch(second.body.error, /\b(?:openrouter|cloudflare|openverse)\b/i, "no vendor names");
  // Once the first has finished, the same project can be changed again.
  queue.push("Sure. Which size range?");
  const after = await build("jean", "Add a size selector", store.conversationId);
  assert.ok(after.complete);
});

test("stopping a change part way saves nothing: the last working version stays current", async () => {
  const controller = new AbortController();
  hooks.beforeReply = async () => { controller.abort(); await new Promise((resolve) => setTimeout(resolve, 50)); };
  queue.push(followUpReply.replace("Added a hero photo", "Added a different hero photo"));
  await post("jean", "Add a hero photo", store.conversationId, { signal: controller.signal }).then((r) => r.text()).catch(() => null);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const project = await projectOf("jean", store.conversationId);
  assert.equal(project.current.revision, 2, "no partial version was saved");
});

test("Tecton is told to build complete, working apps and how to use real photos", () => {
  assert.match(BUILD_PROTOCOL_INSTRUCTION, /never lorem ipsum, never an empty section/);
  assert.match(BUILD_PROTOCOL_INSTRUCTION, /a cart adds, removes and changes quantities and keeps the item count and the total/);
  assert.match(BUILD_PROTOCOL_INSTRUCTION, /stock:dark blue slim fit jeans/);
  assert.match(BUILD_PROTOCOL_INSTRUCTION, /never ask for real payment details/);
  assert.match(BUILD_PROTOCOL_INSTRUCTION, /<<<EDIT path="app\.js">>>/);
  assert.doesNotMatch(BUILD_PROTOCOL_INSTRUCTION, /write the complete project every time/);
});
