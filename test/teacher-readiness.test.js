// Real upload, skill selection, chat stream, storage, rendering, metering and download.
// Only model output, authentication and the local database transport use fixtures.
import {writeFile, mkdir} from "node:fs/promises";
import JSZip from "jszip";
import {cases, diagram, instructions, rubric, curriculum, packet} from "./support/teacher-packets.js";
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
let current, mode, drafts, imageCalls;
mock.module(new URL("../src/generation/service.js", import.meta.url).href, {
  namedExports: {
    ...realGeneration,
    generateDocument: (args,deps)=>realGeneration.generateDocument(args,{
      ...deps,buildPlan:(request,hooks)=>buildDocumentPlan(request,{...hooks,
        callModel:async (_model,messages)=>{
          const input=JSON.parse(messages.at(-1).content);
          if (!input.document) drafts.push(input);
          const plan=packet(current,mode);
          if (messages[0].content.startsWith("For a student assessment")) {
            plan.sections = plan.sections.slice(0, 2);
            plan.questions = current.questions.map((item, index) => {
              if (Array.isArray(item)) {
                const [prompt, ...options] = item;
                return { prompt, options, points: 1 };
              }
              return { prompt: item + (mode === "revision" && index === 3 ? " " + current.revision : ""), options: [], points: 2 };
            });
          }
          if(mode==="leak") plan.sections.push({heading:"Answer key",body:"1 B, 2 C"});
          if(mode==="unread") plan.sections[0].body="I could not read the source.";
          let result=plan;
          if (mode==="key" && messages[0].content.startsWith('Write only {"answers"')) {
            const evidence=current.rows.map(row=>row.join(" | "));
            const calculations={
              energy:{operation:"percentage",values:[180,1800]},
              osmosis:{operation:"percent_change",values:[20,22.4]},
              circulation:{operation:"scaled_difference",values:[19,14,200,100]},
            };
            result={ answers:current.questions.map((_,index)=>({
              question:index+1,
              ...(index<2?{choice:current.answers[index].charCodeAt(0)-65}:{}),
              evidence:index===2&&current.id==="circulation"?[...evidence,"Oxygen content means the volume of oxygen carried in 100 mL of blood."]:evidence,
              calculations:index===2?[calculations[current.id]]:[],
            })) };
          }
          const content=JSON.stringify(input.document ? {valid:true}:result);
          return {data:{choices:[{message:{content},finish_reason:"stop"}],usage:{prompt_tokens:75,completion_tokens:200}}};
        }})
    }),
    generateImage: args=>realGeneration.generateImage(args,{fetchImpl:async (url,init)=>{
      imageCalls.push(JSON.parse(init.body));
      if(mode==="failure") return Response.json({data:[]});
      const data=await diagram(current);
      return Response.json({data:[{b64_json:data.toString("base64")}],usage:{cost:0}});
    }})
  }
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
  imageCalls = []; drafts = [];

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

// A turn whose reply holds the given pictures, as the chat image path stores them.
const output=process.env.TEACHER_OUTPUT;
for (const c of cases) test("teacher packet • "+c.title,async t=>{
  current=c;
  const userId="teacher-"+c.id;
  const app=await fixture(t,userId,{tier:"max"});
  const skill=await createUserSkill(userId,{name:"Biology review",description:"Create classroom biology review packets",instructions,
    triggers:["biology review"],resources:[{path:"references/rubric.md",content:rubric}]});
  const form=new FormData();
  form.append("files",new Blob([curriculum(c)],{type:"text/plain"}),"curriculum.txt");
  const upload=await fetch(app.base+"/api/uploads",{method:"POST",headers:{"x-test-user":userId},body:form});
  const body=await upload.json();
  assert.equal(upload.status,201,JSON.stringify(body));
  let conversationId,original,first;
  for (mode of ["initial","revision","key"]) {
    const message={
      initial:"Create a biology review DOCX with shared biology cluster questions from my curriculum. Generate one image with accurate labels. Keep the key separate." + (c.id === "circulation" ? " Use 200 mL of blood as the volume in the exercise." : ""),
      revision:"Create a revised biology review DOCX. Preserve the existing picture and all content. Add this prompt to question 4. "+c.revision,
      key:"Create a separate teacher answer key DOCX for the previous biology review packet with explanations and scoring. Use text only."
    }[mode];
    const result=await app.stream({message,conversationId,...(mode==="initial"?{attachmentIds:[body.attachments[0].id]}:{selectedSkillIds:[skill.id]})});
    assert.equal(result.error,null,JSON.stringify(result.error));
    const data=result.complete;
    assert.ok(data?.attachment?.id,JSON.stringify(data?.reply));
    conversationId=data.conversationId;
    const used=data.skills.used[0];
    assert.equal(used.id,skill.id);
    assert.deepEqual(used.references,["rubric.md"]);
    assert.equal(used.invoked,mode==="initial"?"automatic":"selected");
    const input=drafts.at(-1);
    assert.ok(input.skillGuidance[0].guidance.includes(rubric));
    assert.ok(input.skillGuidance[0].guidance.includes(instructions));
    assert.ok(input.sourceContext.includes(c.passage),"curriculum missing from "+mode);
    for (const row of c.rows) assert.ok(input.sourceContext.includes(row.join(" | ")));
    if(mode!=="initial") assert.ok(JSON.stringify(input.priorDocument).includes(c.questions[2]),"missing prior question");
    if(mode==="key") assert.ok(JSON.stringify(input.priorDocument).includes(c.revision));
    const response=await app.get(data.attachment.downloadUrl);
    assert.equal(response.status,200);
    assert.equal((await app.get(data.attachment.downloadUrl,"other-user")).status,404);
    const bytes=Buffer.from(await response.arrayBuffer());
    const zip=await JSZip.loadAsync(bytes,{checkCRC32:true});
    const xml=await zip.file("word/document.xml").async("string");
    const text=xml.replace(/<[^>]+>/g,"");
    assert.doesNotMatch(text,/sandbox:|\[DOCX|placeholder|could not generate|omitted/i);
    const pictures=zip.file(/^word\/media\/.*\.png$/);
    if(mode!=="key") {
      assert.match(xml,/<w:tbl>/);
      assert.match(xml,/<a:blip r:embed=/);
      assert.equal(pictures.length,1);
      const png=await pictures[0].async("nodebuffer");
      assert.deepEqual(await sharp(png).removeAlpha().raw().toBuffer(),await sharp(await diagram(c)).removeAlpha().raw().toBuffer());
      assert.ok(text.includes(c.passage));
      for (const item of [...c.rows.flat(),...c.questions.flat(),c.caption]) assert.ok(text.includes(item),item);
      assert.doesNotMatch(text,/Scoring|Teacher answer key/);
      if(mode==="initial"){original=text; first=data.attachment.downloadUrl;}
      else {
        assert.equal(text.replace(" "+c.revision,""),original);
        assert.equal(input.availableImages[0].ref,"image-1");
        assert.ok(text.includes(c.revision));
        assert.notEqual(first,data.attachment.downloadUrl);
      }
    } else {
      assert.equal(pictures.length,0);
      for (const [index, answer] of c.answers.slice(0,2).entries()) assert.ok(text.includes(`Correct answer: ${answer[0]}. ${c.questions[index][answer.charCodeAt(0)-64]}`));
      assert.match(text, c.id==="energy"?/= 10%/:c.id==="osmosis"?/= 12%/:/= 10/);
      assert.match(text,/Source evidence:/);
      assert.match(text,/Award up to 2 points/);
    }
    if(output && mode!=="initial") {
      await mkdir(output,{recursive:true});
      await writeFile(path.join(output,c.id+(mode==="key"?"-key":"-student")+".docx"),bytes);
    }
  }
  assert.equal(await getCreditBalance(userId),0);
  assert.equal(imageCalls.length,1);
  assert.equal(drafts.length,3);
  const rows=await client.query("SELECT model,count(*)::int AS n FROM usage_events WHERE user_id=$1 AND model IN ('__image__','__document__') GROUP BY model ORDER BY model",[userId]);
  assert.deepEqual(rows.rows,[{model:"__document__",n:3},{model:"__image__",n:1}]);
});

test("Free cannot bypass document eligibility with a classroom prompt",async t=>{
  const app=await fixture(t,"free-teacher",{tier:"free"});
  const r=await app.stream({message:"Create a biology review DOCX for my class."});
  assert.ok(r.error || !r.complete?.attachment);
  assert.match(r.error?.error || r.complete?.reply || "",/plan|Plus|upgrade|available|limit/i);
  assert.equal(drafts.length,0);
  assert.equal(imageCalls.length,0);
});

test("Plus overage refuses without credit, refunds failed illustration and debits once on success",async t=>{
  current=cases[0];
  const userId="plus-teacher";
  const app=await fixture(t,userId);
  await db.insert(usageEvents).values(Array.from({length:20},()=>({userId,model:"__document__"})));
  const message="Create a biology review DOCX about meadow energy. Generate one image of the food chain.";
  mode="initial";
  const denied=await app.stream({message});
  assert.match(denied.error?.error || denied.complete?.reply || "",/credit|limit/i);
  assert.equal(drafts.length,0);
  assert.equal(imageCalls.length,0);
  await db.insert(creditLedger).values({userId,credits:1,kind:"stripe_purchase",externalReference:"stripe_checkout:cs_test_teacher"});
  mode="failure";
  const failed=await app.stream({message});
  assert.ok(imageCalls.length>0);
  assert.equal(failed.complete?.attachment,undefined);
  assert.match(failed.complete?.reply || failed.error?.error || "",/No document was delivered/);
  assert.equal((await client.query("SELECT count(*)::int n FROM attachments WHERE user_id=$1",[userId])).rows[0].n,0);
  assert.equal(await getCreditBalance(userId),1);
  mode="initial";
  const success=await app.stream({message});
  assert.ok(success.complete?.attachment?.id,JSON.stringify(success.error));
  assert.equal(await getCreditBalance(userId),0);
});

test("fixture answer calculations agree with the synthetic tables",()=>{
  const [energy,water,blood]=cases.map(c=>c.rows.map(row=>Number(row.at(-1).replaceAll(",",""))));
  assert.equal(energy[1]*100/energy[0],15);
  assert.equal(energy[2]*100/energy[1],10);
  assert.equal(energy[1]-energy[2],1620);
  assert.equal(Math.round((water[0]-20)*100/20),12);
  assert.equal(water[1],20);
  assert.ok(water[2]<20);
  assert.equal((blood[1]-blood[0])*2,10);
  assert.equal(blood[1],blood[2]);
  assert.deepEqual(cases.map(c=>c.answers.slice(0,2).map(a=>a[0])),[["B","C"],["D","A"],["A","C"]]);
});

// A student draft that puts the answer key in its own section is corrected, not refused (owner P0, 2026-12-14: "The student draft included
// answers that were meant to be separate" failed the whole request). The section is removed before the file is made, so the student file
// that is delivered has no answers in it.
test("a student draft with an answer-key section is delivered without it",async t=>{
  mode="leak";
  current=cases[0];
  const userId="guard-leak";
  const app=await fixture(t,userId);
  const result=await app.stream({message:"Create a student-only DOCX and keep the answer key separate."});
  assert.ok(result.complete?.attachment?.id,JSON.stringify(result.error));
  assert.doesNotMatch(result.complete.reply,/included answers/);
  const response=await app.get(result.complete.attachment.downloadUrl);
  assert.equal(response.status,200);
  const zip=await JSZip.loadAsync(Buffer.from(await response.arrayBuffer()),{checkCRC32:true});
  const text=(await zip.file("word/document.xml").async("string")).replace(/<[^>]+>/g," ");
  assert.doesNotMatch(text,/Answer key|1 B, 2 C/i,"the student file has no answer key");
  assert.equal((await client.query("SELECT count(*)::int n FROM attachments WHERE user_id=$1 AND kind='generated-file'",[userId])).rows[0].n,1);
});

for(const [scenario,message,reason] of [
  ["replacement","Make a revised DOCX. Preserve the existing picture.",/verify reuse/],
  ["unread","Create a DOCX review from my curriculum.",/source was not read/]
]) test("no classroom file or completed claim on "+scenario,async t=>{
  mode=scenario;
  current=cases[0];
  const userId="guard-"+scenario;
  const app=await fixture(t,userId);
  const result=await app.stream({message});
  assert.match(result.complete?.reply || "",reason);
  assert.doesNotMatch(result.complete.reply,/I created|download|sandbox:|\.docx/i);
  assert.equal(result.complete.attachment,undefined);
  assert.equal(imageCalls.length,0);
  assert.equal((await client.query("SELECT count(*)::int n FROM attachments WHERE user_id=$1",[userId])).rows[0].n,0);
});

// Independent HTTP entry point. Only these tests run with --test-name-pattern='^direct DOCX'.
async function postDocument(app,userId,fields) {
  const response=await fetch(app.base+"/api/generation/document",{
    method:"POST",headers:{"content-type":"application/json","x-test-user":userId},
    body:JSON.stringify({format:"docx",...fields}),
  });
  return {status:response.status,data:await response.json()};
}
for(const c of cases) test("direct DOCX • "+c.id+" • verified image, revision and answer key",async t=>{
  current=c;
  const userId="direct-"+c.id;
  const app=await fixture(t,userId,{tier:"max"});
  let conversationId, firstText, originalImage;
  for (mode of ["initial","revision","key"]) {
    const prompt={
      initial:"Create a student-only biology review DOCX about "+c.title+". Generate one labeled image. Keep the answer key separate.",
      revision:"Create a revised biology review DOCX. Preserve the existing picture and all questions. Add this to question 4. "+c.revision,
      key:"Create a separate teacher answer key DOCX for the previous packet with scoring and explanations.",
    }[mode];
    const {status,data}=await postDocument(app,userId,{prompt,conversationId});
    assert.equal(status,201,JSON.stringify(data.error));
    assert.ok(data.attachment.id);
    assert.ok(data.message.id);
    assert.doesNotMatch(data.message.content,/\$\{|sandbox:|\[DOCX/);
    if(conversationId) assert.equal(data.conversationId,conversationId);
    conversationId=data.conversationId;
    const records=(await client.query("SELECT kind FROM attachments WHERE message_id=$1 AND conversation_id=$2 AND user_id=$3 ORDER BY kind",[data.message.id,conversationId,userId])).rows;
    assert.deepEqual(records.map(r=>r.kind),mode==="initial"?["generated-file","generated-image"]:["generated-file"]);
    assert.equal(data.figures.included,mode==="key"?0:1);
    assert.deepEqual(data.figures.omitted,[]);
    assert.equal(imageCalls.length,1);
    const download=await app.get(data.attachment.downloadUrl);
    assert.equal(download.status,200);
    assert.equal((await app.get(data.attachment.downloadUrl,"different-teacher")).status,404);
    const bytes=Buffer.from(await download.arrayBuffer());
    const zip=await JSZip.loadAsync(bytes,{checkCRC32:true});
    const xml=await zip.file("word/document.xml").async("string");
    const text=xml.replace(/<[^>]+>/g,"");
    const pictures=zip.file(/^word\/media\/.*\.png$/);
    if(mode!=="initial") assert.ok(JSON.stringify(drafts.at(-1).priorDocument).includes(c.questions[2]));
    if(mode==="key"){
      assert.equal(pictures.length,0);
      assert.ok(JSON.stringify(drafts.at(-1).priorDocument).includes(c.revision));
      for (const answer of [...c.answers.map(a=>a.replace(/^[A-D]   /,"")),...c.rubric]) assert.ok(text.includes(answer));
    }else{
      assert.equal(pictures.length,1);
      assert.match(xml,/<w:tbl>/);
      assert.match(xml,/<a:blip r:embed=/);
      const image=await pictures[0].async("nodebuffer");
      if(mode==="initial"){
        firstText=text;
        originalImage=image;
        assert.deepEqual(await sharp(image).removeAlpha().raw().toBuffer(),await sharp(await diagram(c)).removeAlpha().raw().toBuffer());
      }else{
        assert.deepEqual(image,originalImage);
        assert.ok(text.includes(c.revision));
        assert.equal(text.replace(" "+c.revision,""),firstText);
      }
      for(const item of [c.passage,c.caption,...c.rows.flat(),...c.questions.flat()]) assert.ok(text.includes(item),item);
    }
    if(output){
      await mkdir(output,{recursive:true});
      await writeFile(path.join(output,c.id+"-"+mode+".docx"),bytes);
    }
  }
  assert.equal(drafts.length,3);
  const other=await postDocument(app,"different-teacher",{conversationId,prompt:"Make a DOCX with an image."});
  assert.equal(other.status,404);
  assert.equal(imageCalls.length,1);
  assert.equal(drafts.length,3);
});
test("direct DOCX • reject private model and unsupported format despite forged image policy",async t=>{
  const userId="direct-block";
  const app=await fixture(t,userId);
  for(const [model,format,reason] of [["vulcan","docx","images-off"],["lumen","txt","format"]]){
    const {data}=await postDocument(app,userId,{model,format,prompt:"Generate one image for a document.",imagePolicy:{illustrations:true},availableImages:[{ref:"image-1"}]});
    assert.equal(data.code,"illustration-"+reason);
    assert.equal(data.attachment,undefined);
  }
  assert.equal(drafts.length,0);
  assert.equal(imageCalls.length,0);
});
test("direct DOCX • no image retry or false receipt on empty provider response",async t=>{
  current=cases[0];
  mode="failure";
  const userId="direct-empty";
  const app=await fixture(t,userId);
  const {status,data}=await postDocument(app,userId,{prompt:"Generate one image for a meadow DOCX."});
  assert.equal(status,502);
  assert.match(data.error,/No document was delivered/);
  assert.equal(data.attachment,undefined);
  assert.equal(imageCalls.length,1);
  assert.equal((await client.query("SELECT count(*)::int n FROM attachments WHERE user_id=$1",[userId])).rows[0].n,0);
});
