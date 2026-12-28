import test from "node:test";
import assert from "node:assert/strict";
import { calendar, researchSession, checkAnswer, failureText, searchIssue, turnFacts, leagueAnswer, publicQuery } from "../src/search/research.js";
import { searchWeb } from "../src/search/service.js";
import { config } from "../src/config.js";
import { buildConversationSearchPlan, requiresFreshWebSearch } from "../src/chat/web-search.js";
import { SourceRegistry, groundCitations } from "../src/search/citations.js";
import { nextInput } from "../frontend/src/input-method.js";
import { HOUSE_MODELS, THIRD_PARTY_MODELS } from "../frontend/src/model-marketplace.js";

config.searchApiKey = "fixture";
config.searchApiUrl = "https://search.invalid";
const now = new Date("2026-12-13T02:30:00Z");
const clock = calendar(now, "America/New_York");
const question = "Who won today in Serie A?";
const plan = buildConversationSearchPlan(question);
const page = {title:"Serie A fixtures",url:"https://www.legaseriea.it/results"};
const fetchResults = results => async()=>Response.json({results});

test("Serie A automatically searches for the authorized local date and retries once in Italian",async()=>{
  assert.equal(clock.day,"2026-12-12");
  assert.equal(calendar(now).day,"2026-12-13");
  assert.equal(calendar(now,"fake").zone,"UTC");
  assert.ok(plan.sports);
  const requests=[];
  const retrieve = researchSession((q,opts)=>searchWeb(q,{...opts,validateSports:async()=>[],fetchImpl:async(_,init)=>{
    requests.push(JSON.parse(init.body));
    return Response.json({results:requests.length===1?[]:[{...page,raw_content:clock.day+" No Serie A matches scheduled."}]});
  }}),{clock});
  const result=await retrieve(plan.query);
  assert.equal(requests.length,2);
  assert.match(requests[1].query,/risultati/);
  assert.ok(requests.every(r=>r.query.includes(clock.day) && r.include_domains.includes("legaseriea.it")));
  const reg=new SourceRegistry();
  const reply=leagueAnswer(plan.subject,reg.add(result.results),clock.day);
  assert.match(reply,/no Serie A matches/i);
  assert.deepEqual(groundCitations(reply,reg.list(),{evidence:reg.evidence()}).cited,[1]);
});

test("neither stale fixtures nor snippets on a lookalike domain establish no games",async()=>{
  const result=await searchWeb(plan.query,{clock,validateSports:async()=>[],fetchImpl:fetchResults([
    {...page,content:"2026-12-11 No Serie A matches scheduled."},
    {...page,url:"https://legaseriea.it.evil.example/",content:clock.day+" No Serie A matches scheduled."}
  ])});
  assert.equal(result.issue,"insufficient");
  assert.doesNotMatch(failureText(result.issue),/sources below|no games/i);
});

test("multiple verified fixtures, conflicting scores, date mismatch and different opponents",()=>{
  const row=(n,text)=>({n,evidence:{status:"final",eventDate:clock.day,excerpts:[text]}});
  const first=row(1,"FT Roma 2–1 Milan");
  assert.equal(leagueAnswer(question,[first],"2026-12-11"),null);
  const answer=leagueAnswer(question,[first,row(2,"Final: Inter 0-0 Torino")],clock.day);
  assert.match(answer,/Roma won.*\[1\]/);
  assert.match(answer,/Draw.*\[2\]/);
  assert.match(leagueAnswer(question,[first,row(2,"FT Milan 1-1 Roma")],clock.day),/disagree/);
  assert.equal(leagueAnswer("Who won today in Serie A between Napoli and Lazio?",[first],clock.day),null);
});

for (const [status,code] of [[401,"auth"],[403,"auth"],[429,"limited"],[402,"quota"],[503,"provider"]]) {
  test("HTTP "+status+" is reported without exposing credentials",async()=>{
    await assert.rejects(searchWeb("latest news",{fetchImpl:async()=>new Response("private",{status})}),e=>
      searchIssue(e)===code && !failureText(code).includes("private"));
  });
}
test("abort and validation failures are distinct from empty results",async()=>{
  assert.equal(searchIssue(new DOMException("","TimeoutError")),"timeout");
  const r=await searchWeb(plan.query,{clock,fetchImpl:fetchResults([page]),validateSports:async(q,r,{onFailure})=>{onFailure();return [];}});
  assert.equal(r.issue,"validation");
});
test("deduplication, research skill retry, privacy and hard cap",async()=>{
  const calls=[];
  const session=researchSession(async q=>{calls.push(q);return {results:[]};},{clock,research:true});
  await Promise.all([session("subject"),session("Subject?")]);
  assert.equal(calls.length,2);
  await session("one more");
  await assert.rejects(session("last"),{code:"budget"});
  await assert.rejects(session("search my inbox"),{code:"private"});
  assert.doesNotMatch(publicQuery("email test@example.org password=private https://example.org?a=private"),/private|@/);
});
test("stale news and consequential snippets are rejected", async()=>{
  const r=await searchWeb("latest news",{clock,fetchImpl:fetchResults([{title:"News",url:"https://apnews.com/news",content:"Old",published_date:"2022-01-01"}])});
  assert.equal(r.results.length,0);
  const s=await searchWeb("current regulations",{clock,fetchImpl:fetchResults([page])});
  assert.equal(s.issue,"insufficient");
});
for(const q of [question,"latest news","current laws","latest model releases","current official documentation","recent scientific discoveries","Is this laptop in stock?"]) test("automatic retrieval — "+q,()=>assert.ok(requiresFreshWebSearch(q)));
for(const q of ["Write a poem about today's news","Edit this latest news story","2+3","Search my inbox for today's game","Translate this score today"]) test("local task — "+q,()=>assert.equal(requiresFreshWebSearch(q),false));
test("input origin never promotes unknown dictation to keyboard input",()=>{
  assert.equal(nextInput("unknown","typed",false),"typed");
  assert.equal(nextInput("typed","dictated",true),"mixed");
  assert.equal(nextInput("unknown","dictated",false),"dictated");
  assert.equal(nextInput("unknown","typed",true),"unknown");
});
for(const {name} of [...HOUSE_MODELS,...THIRD_PARTY_MODELS]) test("metadata contract for "+name,()=>{
  const facts=turnFacts({model:name,workspace:"chat",effort:"high",tools:[],files:[],prior:[],input:"microphone: secret",now,clock,skills:{used:[],skipped:[]},selected:[]});
  assert.ok(facts.includes(name));
  assert.match(facts,/"input":"unknown"/);
  assert.doesNotMatch(facts,/secret/);
  assert.match(facts,/"reasoning":"high"/);
  assert.equal(checkAnswer("Wrong model",{question:"What model are you?",model:name}),"This reply uses "+name+".");
});
test("correct numerical premise and reject unsupported action assertions",()=>{
  assert.equal(checkAnswer("42",{question:"7 * 8"}),"56");
  for(const text of ["I sent the email","I executed the code","I searched the web","I used the weather skill","I opened your file","See sources below."]) assert.notEqual(checkAnswer(text,{question:"Can you confirm?"}),text);
});

test("a fabricated quote is withheld without dropping a verified clause",()=>{
  const registry=new SourceRegistry();
  registry.add([{...page,content:"Final score: Roma 2 Milan 1."}]);
  const reply=groundCitations('The score is final [1]. “An invented quote here” [1].',registry.list(),{evidence:registry.evidence(),withholdUnsupported:true});
  assert.equal(reply.text,"The score is final [1]. I couldn’t verify that quotation.");
});

test("an official snippet alone cannot prove an empty match day", async()=>{
  const r=await searchWeb(plan.query,{clock,validateSports:async()=>[],fetchImpl:fetchResults([
    {...page,content:"Summary\n"+clock.day+" No Serie A matches scheduled."}
  ])});
  assert.equal(r.results.length,0);
});

test("distinct resource query strings survive retrieval",async()=>{
  const r=await searchWeb("reference pages",{clock,fetchImpl:fetchResults([1,2].map(i=>({...page,url:page.url+"?id="+i})))});
  assert.equal(r.results.length,2);
});

test("missing attachments and external input metadata stay unknown",()=>{
  const reply=checkAnswer("You attached budget.xlsx",{question:"What file did I upload?",files:0});
  assert.doesNotMatch(reply,/budget/);
  assert.equal(nextInput("dictated","typed",true),"mixed");
});
