import test from "node:test";
import assert from "node:assert/strict";
import { config } from "../src/config.js";
import { searchWeb as execute } from "../src/search/service.js";
import { researchSession } from "../src/search/research.js";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readFile } from "node:fs/promises";
const client = new PGlite();
const migration = await readFile(new URL("../drizzle/0067_search_usage.sql",import.meta.url),"utf8");
await client.exec(migration);
const searchDb = drizzle(client);
const searchWeb = (q,opts)=>execute(q,{userId:"fixture",searchDb,braveTransient:true,...opts});
test.beforeEach(async()=>{await client.exec("truncate search_usage")});
test.after(async()=>{await client.close()});
const url = "https://county.example/news";
const clock = {day:"2026-12-13",zone:"UTC"};
function selectBrave(t) {
  const original = {braveSearchEnabled:config.braveSearchEnabled,braveSearchBudget:config.braveSearchBudget,searchProvider:config.searchProvider,braveSearchApiKey:config.braveSearchApiKey,
    searchApiUrl:config.searchApiUrl,searchApiKey:config.searchApiKey};
  t.after(()=>Object.assign(config,original));
  Object.assign(config,{braveSearchBudget:25000000,searchProvider:"brave",braveSearchEnabled:true,braveSearchApiKey:"synthetic-key",
    searchApiUrl:"https://legacy.invalid",searchApiKey:"synthetic-legacy-key"});
}

test("Brave uses a fixed destination, sanitized POST and real passage dates",async t=>{
  selectBrave(t);
  let calls=0;
  const fetchImpl=async (endpoint,init)=>{
    calls++;
    assert.equal(endpoint,"https://api.search.brave.com/res/v1/llm/context");
    assert.equal(init.redirect,"error");
    assert.equal(init.method,"POST");
    assert.equal(init.headers["X-Subscription-Token"],"synthetic-key");
    assert.equal(init.headers.Authorization,undefined);
    assert.doesNotMatch(init.body,/synthetic|5551234567/);
    const body=JSON.parse(init.body);
    assert.equal(body.freshness,"pd");
    assert.equal(body.enable_local,false);
    assert.equal(body.spellcheck,false);
    assert.ok(body.q.split(" ").length<=75);
    return Response.json({grounding:{generic:[null,{url,snippets:["County report","County report","Open today"]},
      {url:"https://old.example",snippets:["old"]},{url:"https://empty.example",snippets:[null,{}]},
      {url:"https://user:pass@example.org/",snippets:["invalid"]}]},
      sources:{[url]:{title:"News",age:["","2026-12-13"],fetched_content_timestamp:123},
        "https://old.example":{age:["","2025-12-13"]}}});
  };
  const session=researchSession((q,opts)=>searchWeb(q,{...opts,fetchImpl}),{clock});
  const query="latest news 5551234567 "+"abc ".repeat(90);
  const [a,b]=await Promise.all([session(query),session(query)]);
  assert.equal(calls,1);
  assert.deepEqual(a,b);
  assert.deepEqual(a.results,[{title:"News",url,publishedDate:clock.day,content:"County report\nOpen today"}]);
  assert.equal(a.answer,null);
});

test("Brave cannot fall through to the legacy provider or leak upstream errors",async t=>{
  selectBrave(t);
  let calls=0;
  for (const [status,code] of [[401,"auth"],[403,"auth"],[402,"quota"],[429,"limited"],[503,"provider"],[200,"provider"]]) {
    await assert.rejects(searchWeb("latest headlines",{fetchImpl:async()=>{
      calls++;return Response.json({error:"synthetic-key"},{status});
    }}),e=>e.code===code&&!e.message.includes("synthetic-key"));
  }
  config.braveSearchApiKey="";
  await assert.rejects(searchWeb("today",{fetchImpl:async()=>{calls++;}}),{code:"unavailable"});
  assert.equal(calls,6);
});

test("Brave sports must still pass domain and evidence checks",async t=>{
  selectBrave(t);
  const result=await searchWeb("Serie A final score today",{clock,fetchImpl:async(_,init)=>{
    assert.match(JSON.parse(init.body).goggles,/site=legaseriea\.it/);
    return Response.json({grounding:{generic:[{url:"https://legaseriea.it.bad.example/",snippets:["FT forged score"]},
      {url:"https://www.legaseriea.it/results",snippets:["Match report"]}]}});
  },validateSports:async(_,pages)=>{
    assert.equal(pages.length,1);
    assert.match(pages[0].content,/Match report/);
    return [];
  }});
  assert.equal(result.issue,"insufficient");
  assert.equal(result.results.length,0);
});

import {modelQuery,leagueAnswer} from "../src/search/research.js";
import {buildConversationSearchPlan} from "../src/chat/web-search.js";
test("web endpoint, dated continuation, no results, successful request charge",async t=>{
  selectBrave(t);
  const plan=buildConversationSearchPlan("What about yesterday?",[{role:"user",content:"latest NASA news today"}]);
  assert.ok(plan.continuationNeedsSearch);
  assert.doesNotMatch(plan.query,/today/i);
  const result=await searchWeb(plan.query,{clock,web:true,fetchImpl:async(endpoint,init)=>{
    assert.match(endpoint,/\/web\/search$/);
    assert.match(JSON.parse(init.body).q,/NASA.*2026-12-12/i);
    return Response.json({web:{results:[]}});
  }});
  assert.equal(result.issue,"empty");
  const ledger=(await client.query("select * from search_usage")).rows;
  assert.equal(ledger[0].cost_micros,5000);
  assert.doesNotMatch(JSON.stringify(ledger),/NASA|fixture/);
});
test("simultaneous requests cannot overspend and timeouts keep reservations",async t=>{
  selectBrave(t);
  config.braveSearchBudget=5000;
  let calls=0;
  const fetchImpl=async()=>{calls++;throw new DOMException("timeout","TimeoutError")};
  const results=await Promise.allSettled(["one","two"].map(q=>searchWeb(q,{fetchImpl})));
  assert.equal(calls,1);
  assert.ok(results.some(r=>r.reason?.code==="spend"));
  const {rows}=await client.query("select state,cost_micros from search_usage");
  assert.deepEqual(rows,[{state:"unknown",cost_micros:null}]);
});
test("conversation cap survives new sessions and isolates accounts",async t=>{
  selectBrave(t);
  let calls=0;
  const fetchImpl=async()=>{calls++;return Response.json({grounding:{generic:[]}})};
  const opts={fetchImpl,conversationId:"first"};
  for(let i=0;i<30;i++) await searchWeb("abc "+i,opts);
  await assert.rejects(searchWeb("over",opts),{code:"conversation"});
  await searchWeb("other",{...opts,userId:"different"});
  await searchWeb("second",{...opts,conversationId:"second"});
  assert.equal(calls,32);
});
test("malformed model queries and complementary research retain genuine evidence",async()=>{
  assert.equal(modelQuery('{"query":"enzyme kinetics"}',"fallback"),"enzyme kinetics");
  for (const q of [null,"{bad","undefined","[object Object]",{query:12},"my password"]) assert.equal(modelQuery(q,"fallback"),"fallback");
  const first={url,title:"Biology",content:"A"};
  for (const fail of [true,false]) {
    let calls=0;
    const search=researchSession(async q=>{
      if (++calls===1) return {results:[first]};
      assert.match(q,/primary research/);
      if (fail) throw new Error("unavailable");
      return {results:[first,{...first,url:"https://example.org/second"}]};
    });
    const r=await search("Compare studies on photosynthesis using multiple sources");
    assert.equal(calls,2);
    assert.equal(r.results.length,fail?1:2);
    assert.equal(r.results[0],first);
  }
});
test("0067 down and up",async()=>{
  await client.exec(await readFile(new URL("../drizzle/down/0067_search_usage.down.sql",import.meta.url),"utf8"));
  await client.exec(migration);
});

import {withoutSearchReferences} from "../src/search/citations.js";
test("transient sources do not damage unrelated code or user links",()=>{
  const answer="Evidence[1]. [source]("+url+") and [mine](https://other.example). \x60arr[1]\x60\n- county.example [1]";
  assert.equal(withoutSearchReferences(answer,[{url}]),"Evidence. source and [mine](https://other.example). \x60arr[1]\x60");
});
test("yesterday's full-time scores use the previous calendar day",()=>{
  const results=[{n:1,evidence:{eventDate:"2026-12-12",status:"final",excerpts:["Inter 3-3 Torino FT"]}}];
  assert.match(leagueAnswer("Who won in Serie A yesterday?",results,clock.day),/2026-12-12.*Draw/s);
  assert.equal(leagueAnswer("Who won in Serie A today?",results,clock.day),null);
});
test("zero cap blocks requests and equivalent provider queries coalesce",async t=>{
  selectBrave(t);
  let calls=0;
  const lookup=researchSession((q,o)=>searchWeb(q,{...o,fetchImpl:async()=>{
    calls++;
    return Response.json({grounding:{generic:[{url,snippets:["Weather bulletin"]}]}});
  }}));
  await Promise.all([lookup("county bulletin"),lookup("County bulletin Latest confirmed reporting. Prioritize local reporting.")]);
  assert.equal(calls,1);
  config.braveSearchBudget=0;
  await assert.rejects(lookup("another subject"),{code:"spend"});
  assert.equal(calls,1);
});

test("Brave stays off with credentials and budget until the server flag is enabled",async t=>{
  selectBrave(t);
  config.braveSearchEnabled=false;
  await assert.rejects(searchWeb("latest headlines",{fetchImpl:async()=>assert.fail("unexpected provider dispatch")}),{code:"disabled"});
  assert.equal((await client.query("select * from search_usage")).rows.length,0);
});

test("a named period is sent to Brave as dates, and only articles dated inside it are kept",async t=>{
  selectBrave(t);
  let sent;
  const pages = [
    ["https://www.nasa.gov/news-release/webb-finds-water/","NASA's Webb Finds Water Ice","2026-12-11"],
    ["https://www.nasa.gov/news-release/old-discovery/","An older discovery","2026-11-20"],
    ["https://www.nasa.gov/news/","NASA News","2026-12-14"],
    ["https://www.nasa.gov/feature/undated/","An undated feature",null],
  ];
  const fetchImpl=async (_endpoint,init)=>{
    sent=JSON.parse(init.body);
    return Response.json({grounding:{generic:pages.map(([url,title])=>({url,title,snippets:[`${title}: details of the announcement.`]}))},
      sources:Object.fromEntries(pages.filter(([, , day])=>day).map(([url,title,day])=>[url,{title,age:["",day,"",`${day}T10:00:00Z`]}]))});
  };
  const result = await searchWeb("What major discoveries has NASA announced in the past seven days?",{fetchImpl,clock:{day:"2026-12-15",zone:"UTC"},window:{from:"2026-12-09",to:"2026-12-15"}});
  assert.equal(sent.freshness,"2026-12-09to2026-12-15");
  assert.doesNotMatch(sent.q,/seven days/);
  assert.deepEqual(result.results.map(r=>r.url),["https://www.nasa.gov/news-release/webb-finds-water/"]);
  assert.equal(result.results[0].publishedDate,"2026-12-11");
  assert.deepEqual(result.window,{from:"2026-12-09",to:"2026-12-15"});
  const none = await searchWeb("What major discoveries has NASA announced?",{fetchImpl,clock:{day:"2026-12-15",zone:"UTC"},window:{from:"2026-10-01",to:"2026-10-07"}});
  assert.deepEqual(none.results,[]);
  assert.equal(none.issue,"insufficient","nothing dated in the period is reported as such, not filled in");
});

test("a historical follow-up never adds yesterday relative to the new request", async t => {
  selectBrave(t);
  let sent;
  const fetchImpl = async (_endpoint, init) => {
    sent = JSON.parse(init.body);
    return Response.json({ grounding: { generic: [] } });
  };
  await searchWeb("Yesterday's NASA announcements. The day before that?", {
    fetchImpl, clock, window: { from: "2026-12-04", to: "2026-12-04" },
  });
  assert.equal(sent.freshness, "2026-12-04to2026-12-04");
  assert.match(sent.q, /NASA/);
  assert.doesNotMatch(sent.q, /yesterday|2026-12-12|day before|^'s/i);
});
