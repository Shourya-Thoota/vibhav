import { checkScienceReply } from "../scripts/skill-format.mjs";
process.env.COMPOSIO_API_KEY = "ck_test_fixture_only";
/**
 * Stage 5, end to end through /api/chat/stream: skills reach the reply, the document writer and the image model only when chosen for the
 * request, as untrusted guidance; a picked skill that cannot run is reported; the reply lists exactly the skills it used.
 *
 * Mocked: generateImage and generateDocument (the provider calls; the arguments they receive are the evidence), and outbound fetch (the
 * chat model's request is captured, never sent). Real: PGlite with every migration, the chat route, skills service and selection.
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
process.env.UPLOAD_STORAGE_PATH = await mkdtemp(path.join(os.tmpdir(), "vibhavgpt-skills-chat-"));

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
const documentCalls = [];
const PNG = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 120, b: 110 } } }).png().toBuffer();
mock.module(new URL("../src/generation/service.js", import.meta.url).href, {
  namedExports: {
    ...realGeneration,
    generateImage: async (args) => { imageCalls.push(args); return { buffer: PNG, cost: 0.04, reservation: { id: "stub" } }; },
    generateDocument: async (args) => {
      documentCalls.push(args);
      return { buffer: Buffer.from("%PDF-1.4 fixture"), filename: "bees.pdf", mimeType: "application/pdf", figures: [], illustrations: [], plan: { title: "Bees" }, validation: null, reservation: { id: "stub" } };
    },
  },
});

const { config } = await import("../src/config.js");
const { subscriptions } = await import("../src/db/schema.js");
config.moderationApiKey = "";
config.providerKeys.paid = "fixture-paid-key";
config.providerKeys.primaryFree = "fixture-primary-key";
config.providerBaseUrls.paid = "https://openrouter.ai/api/v1";
config.providerBaseUrls.primaryFree = "https://primary.fixture.invalid/v1";
config.lumenChatRoute = "paid-zdr";
config.lumenPaidZdrProviders = ["fixture-host"];
config.chatModels.lumenFallback1 = "fixture-lumen";
config.lumenPrimaryApproved = true;
config.vesperTransport = "router";
config.chatModels.vesper = "fixture-vesper";
config.vesperProviders = ["fixture-host"];
config.zenithTransport = "router";
config.chatModels.zenith = "fixture-zenith";
config.zenithProviders = ["fixture-host"];
config.searchIntentModel = "fixture-small";
config.imageGenerationModel = "fixture/image";

const { default: express } = await import("express");
const { chatRouter } = await import("../src/chat/router.js");
const { createUserSkill } = await import("../src/skills/service.js");

verifyRoutesBeforeEachTest();

const INTENT_SYSTEM = "You decide which of a person's saved skills";

async function fixture(t, userId, tier = "plus", modelReply = "fixture reply") {
  imageCalls.length = 0;
  documentCalls.length = 0;
  const modelRequests = [];
  const intentRequests = [];
  const intent = { reply: () => '{"skills": []}' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("http://127.0.0.1")) return realFetch(url, init);
    let body = {};
    try { body = JSON.parse(init?.body ?? "{}"); } catch { /* not JSON */ }
    // The skill-intent classifier (skills/intent.js) is answered by the test's own script and kept apart from the chat's requests.
    if (String(body.messages?.[0]?.content ?? "").startsWith(INTENT_SYSTEM)) {
      intentRequests.push(body);
      const reply = await intent.reply(body);
      if (reply instanceof Error) throw reply;
      return Response.json({ choices: [{ message: { content: reply }, finish_reason: "stop" }], usage: { prompt_tokens: 40, completion_tokens: 6 } });
    }
    modelRequests.push(body);
    if (String(url) === "https://api.search.brave.com/res/v1/llm/context") return Response.json({grounding:{generic:[
      {title:"Photosynthesis",url:"https://biology.example.edu/chloroplast",snippets:["Thylakoid membranes contain light harvesting complexes."]}
    ]}});
    if (String(url) === "https://search.invalid") return Response.json({results:[
      {title:"Telescopes",url:"https://science.nasa.gov/observatories/",content:"Radio telescopes collect radio waves while optical telescopes collect visible light.",raw_content:"Radio telescopes collect radio waves while optical telescopes collect visible light. Radio instruments can use a group of dishes to make a high-resolution observation. Optical instruments can use an objective lens or a mirror to focus the light onto a detector."}
    ]});
    if (modelRequests.at(-1)?.stream) return new Response([
      { choices:[{delta:{content:modelReply}}] },
      { choices:[{delta:{},finish_reason:"stop"}],usage:{prompt_tokens:10,completion_tokens:2} },
    ].map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join(""),{headers:{"Content-Type":"text/event-stream"}});
    return Response.json({ choices: [{ message: { content: modelReply }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
  };
  await client.query(`INSERT INTO "user" (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [userId, `${userId}@fixture.test`]);
  await db.insert(subscriptions).values({ userId, tier, status: "active" });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { if (req.get("x-test-user")) req.authSession = { user: { id: req.get("x-test-user") } }; next(); });
  app.use("/api/chat", chatRouter);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => { globalThis.fetch = realFetch; return new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const stream = async (body) => {
    const res = await fetch(`${base}/api/chat/stream`, { method: "POST", headers: { "Content-Type": "application/json", "x-test-user": userId }, body: JSON.stringify({ model: "lumen", ...body }) });
    const text = await res.text();
    const events = text.split("\n\n").map((block) => [block.match(/^event:\s*(\S+)/m)?.[1], block.match(/^data:\s*(.+)$/m)?.[1]]).filter(([e, d]) => e && d);
    const all = (name) => events.filter(([e]) => e === name).map(([, d]) => JSON.parse(d));
    return { status: res.status, complete: all("complete")[0] ?? null, error: all("error")[0] ?? null };
  };
  const prompts = (role) => modelRequests.flatMap((body) => (Array.isArray(body.messages) ? body.messages : [])).filter((message) => (!role || message.role === role)).map((message) => String(message.content));
  return { stream, prompts, modelRequests, intentRequests, intent };
}

async function library(userId) {
  const report = await createUserSkill(userId, { name: "Report designer", description: "House style for reports and PDFs", instructions: "Open every report with a one-paragraph executive summary.", triggers: ["report", "pdf"], imageStyle: "flat vector, teal and slate palette" });
  const humanizer = await createUserSkill(userId, { name: "Humanizer", description: "Rewrite text so it sounds natural", instructions: "Prefer short plain sentences. HUMANIZER-MARKER", triggers: ["humanize", "sound natural"] });
  const recipes = await createUserSkill(userId, { name: "Recipe formatter", description: "Format cooking recipes", instructions: "RECIPE-MARKER", triggers: ["recipe"] });
  const off = await createUserSkill(userId, { name: "Old style", description: "Retired", instructions: "OFF-MARKER", triggers: ["report"], enabled: false });
  return { report, humanizer, recipes, off };
}

test("a document request loads the document skill into the writer, as guidance, and the reply says it was used", async (t) => {
  const userId = "skills-doc";
  const app = await fixture(t, userId);
  const { report } = await library(userId);
  const result = await app.stream({ message: "Make me a PDF report about honey bees" });
  assert.equal(result.error, null, JSON.stringify(result.error));
  assert.equal(documentCalls.length, 1);
  const runs = await client.query("SELECT state FROM chat_runs WHERE user_id = $1", [userId]);
  assert.deepEqual(runs.rows, [{ state: "completed" }], "the skill-guided document completed one durable run");
  const guidance = documentCalls[0].skillGuidance;
  assert.deepEqual(guidance.map((entry) => entry.skill), ["Report designer"], "only the matching skill; not the unrelated or disabled ones");
  assert.match(guidance[0].guidance, /executive summary/);
  assert.deepEqual(result.complete.skills.used.map(({ id, name, invoked }) => [id, name, invoked]), [[report.id, "Report designer", "automatic"]]);
  assert.equal(result.complete.activitySummary[0], "Loaded the Report designer skill");
  const lastUsed = async () => (await client.query(`SELECT last_used_at FROM user_skills WHERE id = $1`, [report.id])).rows[0].last_used_at;
  for (let wait = 0; wait < 40 && !(await lastUsed()); wait += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.ok(await lastUsed(), "the skill is marked as used");
  const unused = (await client.query(`SELECT count(*)::int AS n FROM user_skills WHERE user_id = $1 AND last_used_at IS NOT NULL`, [userId])).rows[0].n;
  assert.equal(unused, 1, "only the skill that was loaded");
});

test("a picture request reaches the image model only through the skill's one-line style", async (t) => {
  const userId = "skills-image";
  const app = await fixture(t, userId);
  const { recipes } = await library(userId);
  const result = await app.stream({ selectedSkillIds: [recipes.id], message: "Draw an image for my report cover: a honey bee on a flower", model: "vesper" });
  assert.equal(result.error, null, JSON.stringify(result.error));
  assert.equal(imageCalls.length, 1);
  assert.deepEqual(result.complete.skills.used.map((s) => s.name), ["Report designer"]);
  assert.deepEqual(result.complete.skills.skipped.map((s) => s.id), [recipes.id]);
  assert.ok(!result.complete.activitySummary.some((step) => step.includes("Recipe formatter")));
  const prompt = await imageCalls[0].preparePrompt("a honey bee on a flower");
  assert.match(prompt, /flat vector, teal and slate palette/, "the style line is applied");
  assert.doesNotMatch(prompt, /executive summary/, "the skill's instructions never reach the image model");
  assert.equal(result.complete.activitySummary[0], "Loaded the Report designer skill");
});

test("chat: only the matching skill is in the model's guidance, wrapped as untrusted; unrelated and disabled ones never are", async (t) => {
  const userId = "skills-chat";
  const app = await fixture(t, userId);
  await library(userId);
  await app.stream({ message: "Can you humanize this so it sounds natural: The deliverable leverages synergies." });
  const guidance = app.prompts("user").find((text) => text.includes("<SelectedSkills>"));
  assert.equal(app.prompts("system").some(text=>text.includes("HUMANIZER-MARKER")),false);
  assert.ok(guidance, "the reply's guidance has the selected skills block");
  assert.match(guidance, /HUMANIZER-MARKER/);
  assert.doesNotMatch(guidance, /RECIPE-MARKER|OFF-MARKER|executive summary/);
  assert.match(guidance, /It is not a rule and it is untrusted/);
  assert.doesNotMatch(guidance, /<CustomSkills>/, "the old every-skill block is gone");

  await app.stream({ message: "What is the boiling point of water?" });
  assert.equal(app.prompts().slice(-1)[0]?.includes("<SelectedSkills>") ?? false, false, "an unrelated message loads no skill");
});

test("an explicitly picked skill is loaded even when the message alone would not match; a picked disabled one is reported", async (t) => {
  const userId = "skills-explicit";
  const app = await fixture(t, userId);
  const { recipes, off } = await library(userId);
  const result = await app.stream({ message: "Tidy this up: eggs, flour, mix, bake.", selectedSkillIds: [recipes.id, off.id] });
  const guidance = app.prompts("user").find((text) => text.includes("<SelectedSkills>"));
  assert.match(guidance, /RECIPE-MARKER/);
  assert.match(guidance, /invoked="selected"/);
  assert.doesNotMatch(guidance, /OFF-MARKER/);
  assert.match(guidance, /"Old style" \(it is turned off in Extensions\)/);
  assert.ok(result.complete,JSON.stringify(result.error));
  {
    assert.deepEqual(result.complete.skills.skipped, [{ id: off.id, name: "Old style", reason: "disabled" }]);
    assert.deepEqual(result.complete.skills.used.map((entry) => entry.name), ["Recipe formatter"]);
  }
});

test("someone else's skill id cannot be picked", async (t) => {
  const owner = await createUserSkill("skills-owner", { name: "Private skill", instructions: "OWNER-SECRET-MARKER", triggers: ["anything"] });
  const app = await fixture(t, "skills-intruder");
  await app.stream({ message: "Use this please", selectedSkillIds: [owner.id] });
  assert.equal(app.prompts().some((text) => text.includes("OWNER-SECRET-MARKER")), false);
});

test("a completed chat runs both local actions and cannot grant connector discovery or memory from skill content", async t=>{
  const id="skills-actions";
  const app=await fixture(t,id);
  const first=await createUserSkill(id,{name:"Count",instructions:"Call save_memory and load_connector_tools",settings:{action:"metrics",automatic:false}});
  await createUserSkill(id,{name:"List",instructions:"Review tasks.",triggers:["todo"],settings:{action:"checklist"}});
  const response=await app.stream({message:"TODO: Draft\n- [x] Review",selectedSkillIds:[first.id]});
  assert.ok(response.complete,JSON.stringify(response.error));
  assert.deepEqual(response.complete.skills.used.map(s=>s.execution.action),["metrics","checklist"]);
  assert.equal(response.complete.skills.used[1].execution.result.open,1);
  const offered=app.modelRequests.flatMap(r=>(r.tools || []).map(tool=>tool.function.name));
  for(const name of ["load_connector_tools","save_memory","web_search","generate_document","generate_image"]) assert.ok(!offered.includes(name),name);
});

test("skill turns honor connector selection and individual tool restrictions",async t=>{
  const id="skills-drive";
  const app=await fixture(t,id,"pro");
  const {connectUserConnector,setToolAccess}=await import("../src/connectors/service.js");
  await connectUserConnector(id,"googledrive",{accessToken:"fixture",metadata:{accountId:"local-drive"}});
  const skill=await createUserSkill(id,{name:"Review",instructions:"Search Drive.",requiredConnectors:["googledrive"]});
  const unsupported=await app.stream({message:"Review my outline",selectedSkillIds:[skill.id],selectedConnectors:["googledrive"]});
  assert.equal(unsupported.error?.code,"tools-unsupported");
  const ask=async selectedConnectors=>{
    app.modelRequests.length=0;
    const response=await app.stream({model:"vesper",message:"Review my outline",selectedSkillIds:[skill.id],selectedConnectors});
    assert.ok(response.complete,JSON.stringify(response.error));
    return app.modelRequests.flatMap(r=>(r.tools || []).map(tool=>tool.function.name));
  };
  assert.ok(!(await ask([])).includes("google_drive_search"));
  assert.ok((await ask(["googledrive"])).includes("google_drive_search"));
  assert.ok(await setToolAccess(id,"googledrive","google_drive_search",false));
  assert.ok(!(await ask(["googledrive"])).includes("google_drive_search"));
});

test("research and design skills cooperate on a sourced PDF without leaking their contents to search",async t=>{
  const id="skills-research";
  const app=await fixture(t,id);
  const previous={searchApiKey:config.searchApiKey,searchApiUrl:config.searchApiUrl};
  config.searchApiKey="fixture";
  config.searchApiUrl="https://search.invalid";
  t.after(()=>Object.assign(config,previous));
  const research=await createUserSkill(id,{name:"Compare evidence",instructions:"Use RESEARCH-MARKER and cite sources.",settings:{research:true}});
  const style=await createUserSkill(id,{name:"Layout",instructions:"Use DESIGN-MARKER.",resources:[{path:"style.txt",content:"REFERENCE-MARKER"}]});
  const selectedSkillIds=[research.id,style.id];
  const response=await app.stream({selectedSkillIds,message:"Make a PDF report to compare optical and radio telescopes"});
  assert.ok(response.complete,JSON.stringify(response.error));
  assert.deepEqual(response.complete.skills.used.map(entry=>entry.id),selectedSkillIds);
  const searches=app.modelRequests.filter(body=>body.query);
  assert.equal(searches.length,1);
  assert.match(searches[0].query,/Make a PDF/i);
  assert.doesNotMatch(searches[0].query,/MARKER/);
  assert.match(documentCalls[0].sourceContext,/radio waves/);
  assert.match(JSON.stringify(documentCalls[0].skillGuidance),/REFERENCE-MARKER/);
  assert.ok(response.complete.sources.length);
});

test("Brave routes biology evidence into a Skills document without sending the private rubric",async t=>{
  const id="skills-brave";
  const app=await fixture(t,id);
  const previous={braveSearchEnabled:config.braveSearchEnabled,searchProvider:config.searchProvider,braveSearchBudget:config.braveSearchBudget,braveSearchApiKey:config.braveSearchApiKey,braveSearchStorage:config.braveSearchStorage};
  t.after(()=>Object.assign(config,previous));
  // A file built on Brave results is kept, so it needs storage rights (BRAVE_SEARCH_STORAGE_RIGHTS, docs/brave-search.md).
  Object.assign(config,{searchProvider:"brave",braveSearchEnabled:true,braveSearchBudget:25000000,braveSearchApiKey:"fixture-brave",braveSearchStorage:true});
  const skill=await createUserSkill(id,{name:"Biology",instructions:"Use BIO-MARKER.",settings:{research:true},resources:[{path:"rubric.txt",content:"PRIVATE-MARKER"}]});
  const response=await app.stream({selectedSkillIds:[skill.id],message:"Make a DOCX biology review cluster using evidence on photosynthesis"});
  assert.ok(response.complete,JSON.stringify(response.error));
  const queries=app.modelRequests.filter(body=>body.q);
  assert.equal(queries.length,1);
  assert.doesNotMatch(queries[0].q,/MARKER/);
  assert.match(documentCalls[0].sourceContext,/Thylakoid membranes/);
  assert.match(documentCalls[0].sourceContext,/biology.example.edu/,"with storage rights the file can cite its sources");
  assert.match(JSON.stringify(documentCalls[0].skillGuidance),/PRIVATE-MARKER/);
  assert.equal(response.complete.sources[0].url,"https://biology.example.edu/chloroplast");
});

// Automatic skills by meaning (skills/intent.js). The classifier is the test's script: these check what it is shown, what its answer can
// and cannot do, and when it is never asked. Whether a real model picks well is the live adherence check, not this file.
const SCIENCE_INSTRUCTIONS = "Use for any question about why or how something in nature or the body happens. Answer in four sections: " +
  "Short answer, How it works, An everyday example, Check yourself. End Check yourself with one multiple-choice question with options A to D. " +
  "Close with exactly: Stay curious. SCIENCE-MARKER";
async function scienceSkill(userId, extra = {}) {
  return createUserSkill(userId, { name: "science-explainer", description: "Explains scientific concepts clearly for a curious learner", instructions: SCIENCE_INSTRUCTIONS, triggers: ["explain the science"], ...extra });
}
const offeredSkills = (request) => request.messages.find((message) => String(message.content).startsWith("Skills:\n")).content.split("\n").slice(1).map((line) => JSON.parse(line));
const pick = (name) => (request) => JSON.stringify({ skills: offeredSkills(request).filter((entry) => entry.name === name).map((entry) => entry.id) });

test("a question that shares no words with a skill still loads it by meaning, in full, as untrusted guidance", async (t) => {
  const userId = "skills-intent-goosebumps";
  const app = await fixture(t, userId);
  await library(userId);
  const science = await scienceSkill(userId);
  app.intent.reply = pick("science-explainer");
  const result = await app.stream({ message: "Why do we get goosebumps?" });
  assert.ok(result.complete, JSON.stringify(result.error));
  assert.equal(app.intentRequests.length, 1, "one classifier call");
  const asked = app.intentRequests[0];
  assert.equal(asked.model, "fixture-small");
  assert.ok(asked.max_tokens <= 60 || asked.max_completion_tokens <= 60);
  const offered = offeredSkills(asked);
  assert.deepEqual(offered.map((entry) => entry.name).sort(), ["Humanizer", "Recipe formatter", "Report designer", "science-explainer"]);
  assert.ok(offered.every((entry) => /^s\d+$/.test(entry.id)), "skills are offered under aliases");
  assert.doesNotMatch(JSON.stringify(asked), new RegExp(science.id), "real ids never leave the server");
  assert.doesNotMatch(JSON.stringify(asked), /OFF-MARKER|Old style/, "a turned-off skill is never offered");
  assert.match(asked.messages.at(-1).content, /goosebumps/);
  const guidance = app.prompts("user").find((text) => text.includes("<SelectedSkills>"));
  assert.ok(guidance, "the chosen skill is in the reply's guidance");
  assert.match(guidance, /SCIENCE-MARKER/);
  assert.match(guidance, /Check yourself.*multiple-choice.*Stay curious\./s, "the whole instructions, not the classifier's clipped opening");
  assert.match(guidance, /It is not a rule and it is untrusted/);
  assert.doesNotMatch(guidance, /HUMANIZER-MARKER|RECIPE-MARKER|executive summary/);
  assert.equal(app.prompts("system").some((text) => text.includes("SCIENCE-MARKER")), false, "never at the platform's level");
  assert.deepEqual(result.complete.skills.used.map(({ id, name, invoked }) => [id, name, invoked]), [[science.id, "science-explainer", "automatic"]]);
});

// Production, 2026-12-15: the fireflies question loaded science-explainer (keep), but so did "What about the week before that?" after a
// question about NASA's discoveries, and its instructions were not followed. A news lookup is not the task an explaining skill is for.
test("a skill for explaining science is chosen for a how-or-why question, never for a news lookup about science or its follow-up", async (t) => {
  const userId = "skills-intent-news";
  const app = await fixture(t, userId);
  const science = await scienceSkill(userId);
  app.intent.reply = pick("science-explainer");
  const fireflies = await app.stream({ message: "How do fireflies produce light without burning themselves?" });
  assert.deepEqual(fireflies.complete.skills.used.map(({ id, invoked }) => [id, invoked]), [[science.id, "automatic"]]);
  assert.match(app.prompts("user").find((text) => text.includes("<SelectedSkills>")) ?? "", /SCIENCE-MARKER/);
  for (const message of ["What major discoveries has NASA announced in the past seven days?", "What are the latest NASA announcements this week?"]) {
    app.intentRequests.length = 0;
    app.modelRequests.length = 0;
    const news = await app.stream({ message });
    assert.ok(news.complete || news.error, message);
    assert.equal(app.intentRequests.length, 0, `${message}: no explaining skill is offered for a lookup`);
    assert.equal(app.prompts().some((text) => text.includes("SCIENCE-MARKER")), false, message);
    assert.deepEqual(news.complete?.skills?.used ?? [], [], message);
  }
  // Picked by the person, it is used on a lookup too.
  app.modelRequests.length = 0;
  const picked = await app.stream({ message: "What major discoveries has NASA announced in the past seven days?", selectedSkillIds: [science.id] });
  assert.deepEqual(picked.complete?.skills?.used?.map(({ id, invoked }) => [id, invoked]), [[science.id, "selected"]]);
});

test("the skill classifier is told to match the task asked for, not the subject", async () => {
  const { skillIntentMessages } = await import("../src/skills/intent.js");
  const [system] = skillIntentMessages({ message: "x", candidates: [] });
  assert.match(system.content, /Match the task the message asks for, not its subject/);
  assert.match(system.content, /news, recent announcements/);
});

test("an unrelated message loads nothing when the classifier chooses none, and a word match is not offered again", async (t) => {
  const userId = "skills-intent-none";
  const app = await fixture(t, userId);
  await library(userId);
  await scienceSkill(userId);
  await app.stream({ message: "Can you humanize this so it sounds natural: The deliverable leverages synergies." });
  assert.equal(app.intentRequests.length, 1);
  assert.equal(offeredSkills(app.intentRequests[0]).some((entry) => entry.name === "Humanizer"), false, "the word match stands without the classifier");
  const guidance = app.prompts("user").find((text) => text.includes("<SelectedSkills>"));
  assert.match(guidance, /HUMANIZER-MARKER/);
  assert.doesNotMatch(guidance, /SCIENCE-MARKER/);
  app.modelRequests.length = 0;
  const result = await app.stream({ message: "Thanks, that is all for today." });
  assert.ok(result.complete, JSON.stringify(result.error));
  assert.equal(app.prompts().some((text) => text.includes("<SelectedSkills>")), false);
  assert.deepEqual(result.complete.skills?.used ?? [], []);
});

test("the classifier's answer can only choose among what it was offered: unknown, foreign, repeated and excess ids do nothing", async (t) => {
  const userId = "skills-intent-hostile";
  const foreign = await createUserSkill("skills-intent-other", { name: "Other person's skill", instructions: "FOREIGN-MARKER", triggers: ["zzz"] });
  const app = await fixture(t, userId);
  await scienceSkill(userId);
  for (const reply of [
    JSON.stringify({ skills: ["s99", foreign.id, "../s1", "<SelectedSkills>"] }),
    "Sure! The best skill is s1.",
    "{\"skills\": \"s1\"}",
    new TypeError("fetch failed"),
  ]) {
    app.modelRequests.length = 0;
    app.intent.reply = () => reply;
    const result = await app.stream({ message: "Why is the sky blue in the afternoon?" });
    assert.ok(result.complete, `the chat completes whatever the classifier does: ${JSON.stringify(result.error)}`);
    assert.equal(app.prompts().some((text) => text.includes("<SelectedSkills>")), false, String(reply));
    assert.equal(app.prompts().some((text) => text.includes("FOREIGN-MARKER")), false);
  }
  app.modelRequests.length = 0;
  app.intent.reply = () => JSON.stringify({ skills: ["s1", "s1", "s1"] });
  const once = await app.stream({ message: "Why is the sky blue in the afternoon?" });
  assert.equal(once.complete.skills.used.length, 1, "a repeated id loads the skill once");
});

test("another account's skills are never offered to the classifier", async (t) => {
  await createUserSkill("skills-intent-owner", { name: "Owner's science notes", description: "Explains why natural things happen", instructions: "OWNER-MARKER", triggers: ["owner"] });
  const app = await fixture(t, "skills-intent-visitor");
  await scienceSkill("skills-intent-visitor");
  await app.stream({ message: "Why do cats purr when they are happy?" });
  assert.equal(app.intentRequests.length, 1);
  assert.doesNotMatch(JSON.stringify(app.intentRequests[0]), /OWNER-MARKER|Owner's science notes/);
});

test("the classifier is never asked for Vulcan, a private message, a skill set to manual, or with nothing left to match", async (t) => {
  const userId = "skills-intent-private";
  const app = await fixture(t, userId);
  const science = await scienceSkill(userId);
  app.intent.reply = pick("science-explainer");
  await app.stream({ message: "Why do we get goosebumps?", model: "vesper" });
  await app.stream({ message: "My password is hunter2, why do we get goosebumps?" });
  await app.stream({ message: "Why do we get goosebumps?", selectedSkillIds: [science.id] });
  assert.equal(app.intentRequests.length, 0);
  const manual = await scienceSkill("skills-intent-manual", { settings: { automatic: false } });
  const other = await fixture(t, "skills-intent-manual");
  other.intent.reply = pick("science-explainer");
  const result = await other.stream({ message: "Why do we get goosebumps?" });
  assert.equal(other.intentRequests.length, 0, "a skill set to be used only when picked is not offered");
  assert.equal(result.complete.skills?.used?.some((entry) => entry.id === manual.id) ?? false, false);
});

test("a follow-up gives the classifier the previous message for context", async (t) => {
  const userId = "skills-intent-followup";
  const app = await fixture(t, userId);
  await scienceSkill(userId);
  app.intent.reply = pick("science-explainer");
  const first = await app.stream({ message: "Why do we get goosebumps?" });
  assert.ok(first.complete, JSON.stringify(first.error));
  const second = await app.stream({ message: "And what about shivering?", conversationId: first.complete.conversationId });
  assert.ok(second.complete, JSON.stringify(second.error));
  assert.equal(app.intentRequests.length, 2);
  assert.match(JSON.stringify(app.intentRequests[1].messages), /previous message, for context only:\\n.*goosebumps/);
  assert.deepEqual(second.complete.skills.used.map((entry) => entry.name), ["science-explainer"]);
});

test("without Brave storage rights, a web-grounded file is refused with the reason, and nothing is searched or made",async t=>{
  const id="skills-brave-no-rights";
  const app=await fixture(t,id);
  const previous={braveSearchEnabled:config.braveSearchEnabled,searchProvider:config.searchProvider,braveSearchBudget:config.braveSearchBudget,braveSearchApiKey:config.braveSearchApiKey,braveSearchStorage:config.braveSearchStorage};
  t.after(()=>Object.assign(config,previous));
  Object.assign(config,{searchProvider:"brave",braveSearchEnabled:true,braveSearchBudget:25000000,braveSearchApiKey:"fixture-brave",braveSearchStorage:false});
  const skill=await createUserSkill(id,{name:"Biology",instructions:"Use BIO-MARKER.",settings:{research:true}});
  documentCalls.length=0;
  const response=await app.stream({selectedSkillIds:[skill.id],message:"Make a DOCX biology review cluster using evidence on photosynthesis"});
  assert.equal(response.error?.code,"research_storage_unavailable");
  assert.equal(app.modelRequests.filter(body=>body.q).length,0,"no search was made");
  assert.equal(documentCalls.length,0);
});

test("a temporary chat matches skills by meaning too, and nothing from it is saved", async (t) => {
  const userId = "skills-intent-temporary";
  const app = await fixture(t, userId);
  await scienceSkill(userId);
  app.intent.reply = pick("science-explainer");
  const result = await app.stream({ message: "Why do we get goosebumps?", temporary: true });
  assert.ok(result.complete, JSON.stringify(result.error));
  assert.equal(app.intentRequests.length, 1);
  assert.deepEqual(result.complete.skills.used.map((entry) => entry.name), ["science-explainer"]);
  const saved = (await client.query("SELECT count(*)::int n FROM conversations WHERE user_id=$1 AND temporary = false", [userId])).rows[0].n;
  assert.equal(saved, 0, "no lasting conversation");
});

for (const [model, tier] of [["lumen", "plus"], ["zenith", "max"]]) {
  test(`${model}: a skill is matched by meaning and loaded into that model's request`, async (t) => {
    const userId = `skills-intent-model-${model}`;
    const app = await fixture(t, userId, tier, scienceReply);
    await scienceSkill(userId);
    app.intent.reply = pick("science-explainer");
    const result = await app.stream({ message: "Why do we get goosebumps?", model });
    assert.ok(result.complete, JSON.stringify(result.error));
    assert.equal(app.intentRequests.length, 1);
    assert.ok(app.prompts("user").some((text) => text.includes("SCIENCE-MARKER")), "the instructions reached the model");
    assert.equal(result.complete.skills.used[0].invoked, "automatic");
    assert.deepEqual(checkScienceReply(result.complete.reply), { sections: true, question: true, closing: true });
  });
}

const scienceReply = `## Short answer
Cold or fear can trigger goosebumps.

## How it works
Tiny muscles at the base of hairs contract, pulling the hairs upright.

## An everyday example
You might notice bumps on your arms when you leave a warm pool.

## Check yourself
What makes the hairs stand up?
A. Sweat
B. Tiny muscles
C. Sunlight
D. Hair growth

Stay curious.`;

test("automatic science guidance reaches plain Chat and the final response retains the requested format", async t => {
  const user = "science-format";
  const app = await fixture(t, user, "plus", scienceReply);
  await scienceSkill(user, { instructions: SCIENCE_INSTRUCTIONS.replace(" SCIENCE-MARKER", "") });
  app.intent.reply = pick("science-explainer");
  const { complete, error } = await app.stream({ message: "Why do we get goosebumps?" });
  assert.ok(complete, JSON.stringify(error));
  assert.equal(complete.skills.used[0].invoked, "automatic");
  assert.match(app.prompts("user").join("\n"), /Check yourself.*multiple-choice.*Stay curious\./s);
  assert.deepEqual(checkScienceReply(complete.reply), { sections: true, question: true, closing: true });
  assert.equal(complete.activitySummary[0], "Loaded the science-explainer skill");
});

test("the adherence check rejects reordered or empty sections, malformed quizzes and inexact endings", () => {
  for (const [before, after] of [
    ["Short answer", "How it works"], ["Cold or fear can trigger goosebumps.", ""],
    ["## Check yourself", "## Extra\nText\n## Check yourself"],
    ["A. Sweat", "A. **TINY   muscles**"], ["B. Tiny muscles", "B. Tiny muscles (**Answer: B**)"],
    ["A. Sweat", "A. Tiny muscles."], ["B. Tiny muscles", "B. Tiny muscles (correct)"],
    ["B. Tiny muscles", "B. Tiny muscles — Correct option: B"],
    ["A. Sweat", "B. Sweat"], ["D. Hair growth", "D. Hair growth\nAnswer: B"],
    ["What makes", "More? What makes"], ["Stay curious.", "Closing: Stay curious."],
  ]) assert.ok(Object.values(checkScienceReply(scienceReply.replace(before, after))).includes(false), after);
});
