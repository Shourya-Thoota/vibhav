import assert from "node:assert/strict";
import test from "node:test";
import { config } from "../src/config.js";
import { searchOptionsFor, searchWeb } from "../src/search/service.js";
import { buildConversationSearchPlan } from "../src/chat/web-search.js";

test("sports use general retrieval for scoreboards; news retains recency filtering", () => {
  assert.deepEqual(searchOptionsFor("What is the live NBA score today?"), { topic: "general", searchDepth: "advanced" });
  assert.deepEqual(searchOptionsFor("Did the Lakers win their last game?"), { topic: "general", searchDepth: "advanced" });
  assert.deepEqual(searchOptionsFor("latest breaking news"), { topic: "news", timeRange: "day", searchDepth: "advanced" });
  assert.deepEqual(searchOptionsFor("Liverpool first 2 Premier League matches 2026-27 results"), { topic: "general", searchDepth: "advanced" });
  assert.deepEqual(searchOptionsFor("Explain basketball rules"), { searchDepth: "basic" });
});

test("current information keeps only authoritative, direct-answer sources", async () => {
  const originalKey = config.searchApiKey;
  config.searchApiKey = "test-key";
  let request;
  try {
    const result = await searchWeb("What is the current AAPL stock price? Current quote or market data.", {
      fetchImpl: async (_url, options) => {
        request = JSON.parse(options.body);
        return new Response(JSON.stringify({
          answer: "An unverified summary",
          results: [
            { title: "AAPL price target prediction", url: "https://example.com/aapl", content: "Speculation" },
            { title: "Apple Inc. (AAPL) Stock Price", url: "https://finance.yahoo.com/quote/AAPL", content: "Direct quote" },
            { title: "Apple Inc. (AAPL)", url: "https://finance.yahoo.com/quote/AAPL/history", content: "Not a quote" },
            { title: "AAPL stock discussion", url: "https://forum.example/aapl", content: "Opinion" },
          ],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });
    assert.deepEqual(request.include_domains, ["nasdaq.com", "finance.yahoo.com", "marketwatch.com", "reuters.com"]);
    assert.deepEqual(result.results.map((item) => item.url), ["https://finance.yahoo.com/quote/AAPL"]);
    assert.equal(result.answer, null);
  } finally {
    config.searchApiKey = originalKey;
  }
});

test("search removes clearly stale season pages before they reach chat", async () => {
  const originalKey = config.searchApiKey;
  config.searchApiKey = "test-key";
  let request;
  try {
    const result = await searchWeb("live Premier League score today", {
      validateSports: async (_query, candidates) => candidates,
      fetchImpl: async (_url, options) => {
        request = JSON.parse(options.body);
        return new Response(JSON.stringify({
          answer: "A stale 2024-25 summary",
          results: [
            { title: "2024-25 standings", url: "https://stale.example", content: "Old season" },
            { title: "Lakers prediction and betting odds", url: "https://prediction.example", content: "Not a final result" },
            { title: "Liverpool Champions League result", url: "https://ucl.example", content: "A different competition" },
            { title: "Live game", url: "https://www.espn.com/current", content: "Current result" },
          ],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });
    assert.equal(request.topic, "general");
    assert.equal(request.time_range, undefined);
    assert.equal(request.search_depth, "advanced");
    assert.ok(request.include_domains.includes("premierleague.com"));
    assert.deepEqual(result.results.map((item) => item.url), ["https://www.espn.com/current"]);
    assert.equal(result.answer, null);
  } finally {
    config.searchApiKey = originalKey;
  }
});

test("a switched-model vague follow-up sends the search provider the original sports subject, not the follow-up alone", async () => {
  const originalKey = config.searchApiKey;
  config.searchApiKey = "test-key";
  let request;
  try {
    const plan = buildConversationSearchPlan("Check any web source you want", [
      { role: "user", content: "Did Liverpool win their first 2 games in the Prem?" },
      { role: "assistant", content: "I couldn't verify a reliable current result." },
    ]);
    await searchWeb(plan.query, {
      fetchImpl: async (_url, options) => {
        request = JSON.parse(options.body);
        return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });
    assert.match(request.query, /Liverpool Premier League.*first 2 matches/i);
    assert.doesNotMatch(request.query, /Exclude|predictions|betting|Requested team/i);
    assert.doesNotMatch(request.query, /check any web source/i);
    assert.ok(request.include_domains.includes("premierleague.com"));
  } finally {
    config.searchApiKey = originalKey;
  }
});

test("opening-game and recent-team questions generate a team-scoped result query", () => {
  const opening = buildConversationSearchPlan("Did Liverpool win their first two Premier League games this season?");
  assert.match(opening.query, /Liverpool Premier League.*first 2 matches/i);
  assert.match(opening.query, /Requested team: Liverpool\./i);
  assert.match(opening.query, /Opening fixtures/i);

  const recent = buildConversationSearchPlan("Did the Yankees win their most recent completed game?");
  assert.match(recent.query, /Yankees latest completed game final score/i);
  assert.match(recent.query, /Requested team: Yankees\./i);
});

test("Serie A opener queries use advanced sports retrieval and Italian-league sources", async () => {
  const originalKey = config.searchApiKey;
  config.searchApiKey = "test-key";
  let request;
  try {
    await searchWeb("Serie A 2026-27 opening match first game result final score and winner. Official league results only.", {
      validateSports: async (_query, candidates) => candidates,
      fetchImpl: async (_url, options) => {
        request = JSON.parse(options.body);
        return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });
    assert.match(request.query, /Serie A 2026-27 opening match first game result/i);
    assert.equal(request.topic, "general");
    assert.equal(request.search_depth, "advanced");
    assert.ok(request.include_domains.includes("legaseriea.it"));
    assert.ok(request.include_domains.includes("gazzetta.it"));
  } finally {
    config.searchApiKey = originalKey;
  }
});

test("team-scoped sports retrieval drops unrelated result pages", async () => {
  const originalKey = config.searchApiKey;
  config.searchApiKey = "test-key";
  try {
    const result = await searchWeb("Yankees latest completed game final score. Requested team: Yankees.", {
      validateSports: async (_query, candidates) => candidates.filter((item) => item.url.endsWith("/yankees")),
      fetchImpl: async () => new Response(JSON.stringify({
        results: [
          { title: "Yankees September predictions", url: "https://www.espn.com/prediction", content: "Yankees might win" },
          { title: "Angels at Pirates final", url: "https://www.mlb.com/game/other", content: "Final score" },
          { title: "Yankees at Red Sox final", url: "https://www.mlb.com/game/yankees", content: "New York Yankees won 4-2" },
        ],
      }), { status: 200, headers: { "Content-Type": "application/json" } }),
    });
    assert.deepEqual(result.results.map((item) => item.url), ["https://www.mlb.com/game/yankees"]);
  } finally {
    config.searchApiKey = originalKey;
  }
});

test("sports result retrieval rejects international pronostics and preview domains", async () => {
  const originalKey = config.searchApiKey;
  config.searchApiKey = "test-key";
  try {
    const result = await searchWeb("Cagliari vs Lecce latest result final score", {
      validateSports: async (_query, candidates) => candidates,
      fetchImpl: async () => new Response(JSON.stringify({
        results: [
          { title: "Cagliari vs Lecce pronostics and betting tips", url: "https://www.football-pronostics.example/cagliari-lecce", content: "Predictions and odds" },
          { title: "Cagliari - Lecce match preview", url: "https://www.example.com/preview/cagliari-lecce", content: "Preview and probable lineups" },
          { title: "Cagliari 2-1 Lecce: Serie A match report", url: "https://www.reuters.com/sports/soccer/cagliari-lecce-result", content: "Final score and match report" },
        ],
      }), { status: 200, headers: { "Content-Type": "application/json" } }),
    });
    assert.deepEqual(result.results.map((item) => item.url), ["https://www.reuters.com/sports/soccer/cagliari-lecce-result"]);
  } finally {
    config.searchApiKey = originalKey;
  }
});

test("academic scores and schedules stay out of sports, news, and market filters", async t => {
  const originalKey = config.searchApiKey;
  config.searchApiKey = "fixture";
  t.after(() => { config.searchApiKey = originalKey; });
  const source = { title: "How to prepare", url: "https://satsuite.collegeboard.org/practice", content: "Practice guide" };
  for (const message of [
    "How to plan my time before SAT",
    "My current SAT score is 1200. How can I improve my target score?",
    "Make a study schedule for today. I take the SAT tomorrow.",
    "Help me plan my study time before the exam. My latest practice test was yesterday.",
    "I need a study plan for my ACT test tonight.",
  ]) {
    const plan = buildConversationSearchPlan(message);
    assert.equal(plan.sports, false, message);
    assert.equal(plan.current, false, message);
    assert.equal(plan.query, message);
  }
  for (const query of ["Current SAT score release dates", "SAT target score study schedule", "PSAT scores today"]) {
    const result = await searchWeb(query, {
      fetchImpl: async (_url, options) => {
        const body = JSON.parse(options.body);
        assert.equal(body.query, query);
        assert.equal(body.include_domains, undefined);
        assert.equal(body.time_range, undefined);
        return Response.json({ results: [source] });
      },
      validateSports: () => assert.fail("Exam queries must never use the sports validator"),
    });
    assert.equal(result.results[0].url, source.url);
  }
});

test("exam logistics, explicit lookups, and sports on Saturday retain their own routes", () => {
  for (const prompt of ["When is the next SAT?", "SAT registration deadline", "Search online for SAT study tips"]) {
    const plan = buildConversationSearchPlan(prompt);
    assert.equal(plan.sports, false);
    assert.equal(plan.current, true);
  }
  assert.equal(buildConversationSearchPlan("Lakers vs Celtics score on Sat").sports, true);
  assert.equal(buildConversationSearchPlan("NBA finals schedule today").sports, true);
  const followUp = buildConversationSearchPlan("Look it up", [{role:"user",content:"SAT scoring rules"}]);
  assert.equal(followUp.continuationNeedsSearch, true);
  assert.equal(followUp.query, "SAT scoring rules");
});

test("general lookups retain their topic, dates and usable evidence across the provider boundary", async t => {
  const original = config.searchApiKey;
  config.searchApiKey = "fixture";
  t.after(() => { config.searchApiKey = original; });
  for (const question of ["Train schedule today", "Who won the Oscars?", "latest game releases on Steam", "latest AI models", "Who is the current CEO of Apple?", "Search for target audience examples", "Search for market research techniques"]) {
    const plan = buildConversationSearchPlan(question);
    assert.equal(plan.sports, false, question);
    assert.equal(plan.current, true, question);
    const found = await searchWeb(plan.query, { fetchImpl: async (_, init) => {
      const request = JSON.parse(init.body);
      assert.equal(request.query.toLowerCase(), question.toLowerCase());
      assert.equal(request.include_domains, undefined);
      return Response.json({ results: [null, {url:"https://example.org/bad", content:{}},
        {url:"https://example.org/source", raw_content:"An archive covering 2018-01-01 through today."}] });
    }});
    assert.equal(found.results.length, 1);
    assert.match(found.results[0].content, /2018/);
  }
});

test("follow-up lookups resolve a public topic and withhold private history", () => {
  const plan = content => buildConversationSearchPlan("Look it up", [{role:"user",content}]);
  assert.equal(plan("Eiffel Tower height").query, "Eiffel Tower height");
  assert.equal(plan("Eiffel Tower height").continuationNeedsSearch, true);
  assert.equal(plan("My inbox contains a private address").query, "");
});

test("current public questions dispatch without the intent model and preserve wording", () => {
  for (const question of ["Who is president of France?", "current world population", "what happened today in Paris",
    "current mortgage rates", "what is happening right now in Brazil", "when is the next eclipse", "how much is gold today",
    "Search for a movie ticket in New York", "Search for whether a feather floats", "latest matcha recipe",
    "compare the latest laptop prices", "current research on whether exercise works"]) {
    const plan = buildConversationSearchPlan(question);
    assert.equal(plan.current, true, question);
    assert.equal(plan.subject, question);
    assert.equal(plan.sports, false);
  }
  for (const question of ["my current inbox","Rewrite this current notice","Explain current flow in a circuit"]) {
    assert.equal(buildConversationSearchPlan(question).current,false,question);
  }
});

test("official search endpoint uses bearer auth, preserves local sources and honors date scope", async t => {
  const original = {searchApiUrl:config.searchApiUrl, searchApiKey:config.searchApiKey};
  t.after(()=>Object.assign(config,original));
  config.searchApiUrl="https://api.tavily.com/search";
  config.searchApiKey="synthetic-test";
  for (const [query,range] of [["latest local news","day"],["news from this week","week"],["local news in 2024",undefined],["yesterday's news",undefined]]) {
    const result=await searchWeb(query,{fetchImpl:async(url,init)=>{
      const body=JSON.parse(init.body);
      assert.equal(init.headers.Authorization,"Bearer synthetic-test");
      assert.equal(init.redirect,"error");
      assert.equal(init.body.includes("synthetic-test"),false);
      assert.equal(body.time_range,range);
      assert.equal(body.include_domains,undefined);
      return Response.json({results:[{url:"https://county.example/report",content:"County report",published_date:range?new Date().toISOString():"2024-11-05"}]});
    }});
    assert.equal(result.results.length,1,query);
  }
  await assert.rejects(searchWeb("current events",{fetchImpl:async()=>Response.json({error:"private",results:[{url:"https://bad.example",content:"wrong"}]})}), e=>e.code==="provider" && !e.message.includes("private"));
});

test("historical election results and in-progress matches preserve the requested timeframe", () => {
  assert.equal(searchOptionsFor("who won the election in 2024").timeRange, undefined);
  const live = buildConversationSearchPlan("Official NBA live score right now");
  assert.equal(live.sports, true);
  assert.doesNotMatch(live.query, /final|completed/);
});
