import assert from "node:assert/strict";
import test from "node:test";
import { buildConversationSearchPlan, buildCurrentInfoSearchQuery, buildSportsSearchQuery, currentInfoCategory, normalizeSearchSubject, requiresFreshSportsSearch, requiresFreshWebSearch, safeSportsFallback, scheduledSportsFallback, supportingSportsSource, verifySportsReply } from "../src/chat/web-search.js";

test("current sports score requests always force web search", () => {
  for (const query of [
    "What is the current NBA score?",
    "Did the Yankees win last night?",
    "Did Liverpool win their first 2 games in the Prem?",
    "Lakers vs. Celtics score today",
    "Show me today's sports scores",
    "What was the result of the football match?",
  ]) {
    assert.equal(requiresFreshSportsSearch(query), true, query);
  }
});

test("stable or non-sports questions do not force a sports search", () => {
  for (const query of [
    "Explain how basketball scoring works.",
    "Write a score for my short film.",
    "What is the capital of New York?",
  ]) {
    assert.equal(requiresFreshSportsSearch(query), false, query);
  }
});

test("current events are also forced to the web without a manual toggle", () => {
  assert.equal(requiresFreshWebSearch("What are the latest major headlines today?"), true);
  assert.equal(requiresFreshWebSearch("What is the current weather in Boston?"), true);
  assert.equal(requiresFreshWebSearch("Explain the history of basketball."), false);
});

test("current-info queries are categorized and rewritten for direct answers", () => {
  assert.equal(currentInfoCategory("What is the latest news today?"), "news");
  assert.equal(currentInfoCategory("What is the weather in Boston right now?"), "weather");
  assert.equal(currentInfoCategory("What is the current AAPL stock price?"), "market");
  assert.match(buildCurrentInfoSearchQuery("What is the current AAPL stock price?"), /timestamp and currency/i);
  assert.match(buildCurrentInfoSearchQuery("What is the weather in Boston right now?"), /official forecast/i);
});

test("sports search queries explicitly request a current result", () => {
  const query = buildSportsSearchQuery("Lakers vs Celtics score");
  assert.match(query, /completed match result and final score/i);
  assert.match(query, /exclude predictions/i);
});

test("opening Premier League questions expand informal wording into a result query", () => {
  const query = buildSportsSearchQuery("Did Liverpool win their first 2 games in the Prem?");
  assert.match(query, /Liverpool Premier League.*first 2 matches/i);
  assert.match(query, /20\d{2}-\d{2}/i);
  assert.match(query, /Requested team: Liverpool\./i);
  assert.match(query, /official league fixture or result pages only/i);
  assert.match(query, /Champions League, FA Cup/i);
});

test("a vague follow-up resolves against the prior topic and keeps its sports search intent", () => {
  const history = [
    { role: "user", content: "Did Liverpool win their first 2 games in the Prem?" },
    { role: "assistant", content: "I couldn't verify a reliable current result from the available web sources." },
  ];
  const plan = buildConversationSearchPlan("Check any web source you want", history);
  assert.equal(plan.isContinuation, true);
  assert.equal(plan.continuationNeedsSearch, true);
  assert.match(plan.subject, /Liverpool.*first 2 games.*Prem/i);
  assert.match(plan.query, /Liverpool Premier League.*first 2 matches/i);
  assert.match(plan.query, /Requested team: Liverpool\./i);
  assert.match(plan.query, /official league fixture or result pages only/i);
  assert.doesNotMatch(plan.query, /check any web source/i);
});

test("a sports score must preserve the number order from a search result", () => {
  const search = { results: [{ title: "Game final", url: "https://scores.example/game", content: "Yankees 7, Giants 0 on opening day." }] };
  assert.equal(supportingSportsSource("The Yankees won 7-0.", search)?.url, "https://scores.example/game");
  assert.equal(supportingSportsSource("The Yankees won 0-7.", search), null);
  assert.match(safeSportsFallback(), /couldn't verify/i);
});

test("a winner-only reply is not discarded just because it states no score", () => {
  const search = { results: [{ title: "Inter 2-1 Roma", url: "https://scores.example/inter-roma", content: "Inter beat Roma 2-1 at San Siro." }] };

  // The reported bug: "who won ...?" invites a winner, not a scoreline, and a
  // reply with no digits produced zero claims, which the old gate treated as
  // a verification failure and replaced with the couldn't-verify message.
  const winnerOnly = verifySportsReply("Inter won today's match against Roma.", search);
  assert.equal(winnerOnly.ok, true);
  assert.equal(winnerOnly.reason, "no-score-claim");
  assert.equal(winnerOnly.source, null);

  // A stated score still has to be corroborated, in the source's own order.
  assert.equal(verifySportsReply("Inter beat Roma 2-1.", search).ok, true);
  assert.equal(verifySportsReply("Inter beat Roma 2-1.", search).source?.url, "https://scores.example/inter-roma");
  assert.equal(verifySportsReply("Roma beat Inter 4-0.", search).ok, false);
  assert.equal(verifySportsReply("Roma beat Inter 4-0.", search).reason, "unsupported-score");

  // With nothing retrieved there is no grounding for naming a winner either.
  assert.equal(verifySportsReply("Inter won.", { results: [] }).ok, false);
  assert.equal(verifySportsReply("Inter won.", { results: [] }).reason, "no-results");
});

test("opening Serie A questions use a current-season opener query", () => {
  for (const question of [
    "Who won the first Serie A game of the season this season?",
    "Who won the first Serie A match this season?",
    "What was the result of the first game in Serie A this season?",
  ]) {
    const plan = buildConversationSearchPlan(question, []);
    assert.equal(plan.sports, true, question);
    assert.match(plan.query, /Serie A 2026-27 opening match first game result final score and winner/i, question);
  }
});

test("obvious search typos are normalized before intent and query construction", () => {
  const serie = buildConversationSearchPlan("who won the first game of the serirea this season", []);
  assert.equal(serie.sports, true);
  assert.match(serie.subject, /Serie A/i);
  assert.match(serie.query, /Serie A 2026-27 opening match/i);

  const prem = buildConversationSearchPlan("did Liverpol win the first two games in the premir league?", []);
  assert.equal(prem.sports, true);
  assert.match(prem.subject, /Liverpool.*Premier League/i);
  assert.match(prem.query, /Liverpool Premier League.*first 2 matches/i);

  const weather = buildConversationSearchPlan("what's the weahter in Boston today?", []);
  assert.equal(weather.current, true);
  assert.match(weather.query, /weather in Boston today/i);

  const market = buildConversationSearchPlan("what's the latest stcok price for AAPL?", []);
  assert.equal(market.current, true);
  assert.match(market.query, /stock price for AAPL/i);
  assert.equal(normalizeSearchSubject("recieve latest news"), "receive latest news");
});

function seededIndex(length, seed) {
  return (seed * 1103515245 + 12345 >>> 0) % length;
}

function transpose(value, seed) {
  const index = seededIndex(value.length - 1, seed);
  return `${value.slice(0, index)}${value[index + 1]}${value[index]}${value.slice(index + 2)}`;
}

function removeCharacter(value, seed) {
  const index = seededIndex(value.length, seed);
  return `${value.slice(0, index)}${value.slice(index + 1)}`;
}

function doubleCharacter(value, seed) {
  const index = seededIndex(value.length, seed);
  return `${value.slice(0, index)}${value[index]}${value.slice(index)}`;
}

function adjacentKey(value, seed) {
  const rightKey = { q: "w", w: "e", e: "r", r: "t", t: "y", y: "u", u: "i", i: "o", o: "p", p: "[", a: "s", s: "d", d: "f", f: "g", g: "h", h: "j", j: "k", k: "l", l: ";", z: "x", x: "c", c: "v", v: "b", b: "n", n: "m", m: "," };
  const indexes = [...value].map((character, index) => rightKey[character] ? index : -1).filter((index) => index >= 0);
  const index = indexes[seededIndex(indexes.length, seed)];
  return `${value.slice(0, index)}${rightKey[value[index]]}${value.slice(index + 1)}`;
}

test("fuzzy search normalization resolves a generated typo matrix across domains", () => {
  const matrix = [
    { canonical: "Serie A", base: "seriea", operation: transpose, seed: 7 },
    { canonical: "Premier League", base: "premierleague", operation: removeCharacter, seed: 12 },
    { canonical: "Bundesliga", base: "bundesliga", operation: doubleCharacter, seed: 4 },
    { canonical: "Liverpool", base: "liverpool", operation: adjacentKey, seed: 8 },
    { canonical: "Real Madrid", base: "realmadrid", operation: transpose, seed: 3 },
    { canonical: "weather", base: "weather", operation: transpose, seed: 2 },
    { canonical: "forecast", base: "forecast", operation: removeCharacter, seed: 5 },
    { canonical: "temperature", base: "temperature", operation: doubleCharacter, seed: 9 },
    { canonical: "stock", base: "stock", operation: adjacentKey, seed: 4 },
    { canonical: "Nasdaq", base: "nasdaq", operation: adjacentKey, seed: 2 },
  ];
  for (const item of matrix) {
    const typo = item.operation(item.base, item.seed);
    const normalized = normalizeSearchSubject(`please search ${typo} today`);
    assert.match(normalized, new RegExp(item.canonical.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), `${item.canonical}: ${typo} -> ${normalized}`);
  }
});

test("scheduled sports fallback explains that NFL Week 1 has not happened yet", () => {
  const search = {
    scheduledSources: [{
      title: "NFL Week 1 schedule",
      url: "https://www.nfl.com/schedules/2026/REG1/",
      evidence: { status: "scheduled", eventDate: "2026-09-10", excerpts: ["The season opener is scheduled for September 10, 2026 at 8:20 PM ET."] },
    }],
  };
  const reply = scheduledSportsFallback(search, "What are the NFL Week 1 results?", new Date("2026-09-09T12:00:00Z"));
  assert.match(reply, /NFL Week 1 hasn't happened yet/i);
  assert.match(reply, /September 10, 2026 at 8:20 PM ET/i);
});

test("scheduled-event handling is model-agnostic for all branded tiers", () => {
  const search = {
    scheduledSources: [{
      title: "NFL Week 1 schedule",
      url: "https://www.nfl.com/schedules/2026/REG1/",
      evidence: { status: "scheduled", eventDate: "2026-09-10", excerpts: ["The season opener is scheduled for September 10, 2026 at 8:20 PM ET."] },
    }],
  };
  for (const model of ["lumen", "nova", "nebula"]) {
    const reply = scheduledSportsFallback(search, `NFL Week 1 winner (${model})`, new Date("2026-09-09T12:00:00Z"));
    assert.match(reply, /hasn't happened yet/i, model);
    assert.match(reply, /September 10, 2026 at 8:20 PM ET/i, model);
  }
});

test("elections are not sports and a winner must appear in retrieved evidence",()=>{
  assert.equal(buildConversationSearchPlan("Who won the election today?").sports,false);
  assert.equal(requiresFreshWebSearch("Who won the election today?"),true);
  assert.equal(verifySportsReply("Napoli won.",{results:[{content:"Inter 2-1 Roma"}]}).ok,false);
});

test("a same-day schedule never proves a match has not started",()=>{
  const now=new Date("2026-12-13T18:40:00Z");
  const scheduledSources=[{evidence:{status:"scheduled",eventDate:"2026-12-13",excerpts:["Kickoff at 11:30 AM"]}}];
  const reply=scheduledSportsFallback({scheduledSources},"who won in serie a today",now);
  assert.match(reply,/couldn’t verify/);
  assert.doesNotMatch(reply,/hasn't happened|11:30/);
  assert.equal(scheduledSportsFallback({results:[{}],scheduledSources},"who won",now),safeSportsFallback());
});

test("independent scorelines require the correct source for each game",()=>{
  const results=[{content:"Inter 3-3 Torino"},{content:"Roma 2-1 Milan"}];
  assert.ok(verifySportsReply("Inter 3-3 Torino [1]. Roma 2-1 Milan [2].",{results}).ok);
  assert.equal(verifySportsReply("Inter 3-3 Torino [2]. Roma 2-1 Milan [1].",{results}).ok,false);
  assert.equal(verifySportsReply("Inter 3-3 Torino [1]. Roma 1-2 Milan [2].",{results}).ok,false);
});

test("an answer cannot deny a verified final or assemble a score from dates or separate games",()=>{
  const results=[{content:"2026-12-13 Inter 3-3 Torino. Roma 2-1 Milan.",evidence:{status:"final"}}];
  assert.equal(verifySportsReply("That event hasn't happened yet.",{results}).ok,false);
  assert.equal(verifySportsReply("Inter 12-13 Torino",{results}).ok,false);
  assert.equal(verifySportsReply("Inter 3-1 Torino",{results}).ok,false);
  assert.equal(verifySportsReply("On 2026-12-13 Inter 3-3 Torino",{results}).ok,true);
});


test("short contextual follow-ups preserve current search intent", async () => {
  const { buildConversationSearchPlan } = await import("../src/chat/web-search.js");
  const sports = buildConversationSearchPlan("What about Inter?", [{role:"user",content:"Who won in Serie A today?"}]);
  assert.equal(sports.continuationNeedsSearch, true);
  assert.equal(sports.sports, true);
  assert.match(sports.query, /Inter/);
  const news = buildConversationSearchPlan("What about France?", [{role:"user",content:"What are the latest election results today?"}]);
  assert.equal(news.continuationNeedsSearch, true);
  assert.match(news.query, /France/);
});

test("date-only follow-ups keep the public topic within the six-turn date window", () => {
  const user = (content) => ({ role: "user", content });
  const question = user("What major discoveries has NASA announced in the past seven days?");
  const step = user("What about the week before that?");
  const next = "And the week before that?";
  const plan = buildConversationSearchPlan(next, [question, { role: "assistant", content: "Other text" }, step]);
  assert.equal(plan.continuationNeedsSearch, true);
  assert.match(plan.query, /NASA/);
  assert.doesNotMatch(plan.query, /Other text/);
  assert.match(buildConversationSearchPlan("A week earlier?", [question, step]).query, /NASA/);
  for (const history of [
    [],
    [question, ...Array(6).fill(step)],
    [question, user("What did ESA announce this month?"), step],
    [question, user("Tell me about jazz"), step],
    [user("Summarize my private NASA inbox this week"), step],
    [user("Don't search for NASA news this week"), step],
  ]) assert.doesNotMatch(buildConversationSearchPlan(next, history).query, /NASA/i);
});

// Production, 2026-12-15: "What major discoveries has NASA announced in the past seven days?" and "What about the week before that?".
test("a named period becomes dates from the server's day, and a follow-up steps back from the period already asked about", async () => {
  const { conversationWindow, windowIn, withoutPeriodWords, isDirectoryPage, datedWithin } = await import("../src/search/date-window.js");
  const today = "2026-12-15";
  const asked = "What major discoveries has NASA announced in the past seven days?";
  assert.deepEqual(conversationWindow(asked, [], today), { from: "2026-12-09", to: "2026-12-15" });
  const history = [{ role: "user", content: asked, createdAt: "2026-12-15T11:30:00Z" }, { role: "assistant", content: "Answer." }];
  assert.deepEqual(conversationWindow("What about the week before that?", history, today), { from: "2026-12-02", to: "2026-12-08" });
  // Asked again the next day, the follow-up still steps back from the period the question named on the day it was asked.
  assert.deepEqual(conversationWindow("What about the week before that?", history, "2026-12-16"), { from: "2026-12-02", to: "2026-12-08" });
  const twice = [...history, { role: "user", content: "What about the week before that?" }, { role: "assistant", content: "Answer." }];
  assert.deepEqual(conversationWindow("And the week before that?", twice, today), { from: "2026-11-25", to: "2026-12-01" });
  assert.deepEqual(conversationWindow("Any news over the last 2 weeks?", [], today), { from: "2026-12-02", to: "2026-12-15" });
  assert.deepEqual(conversationWindow("What happened yesterday?", [], today), { from: "2026-12-14", to: "2026-12-14" });
  assert.deepEqual(conversationWindow("What has launched this month?", [], today), { from: "2026-12-01", to: "2026-12-15" });
  for (const text of ["Summarize the events of the last three months of World War II", "What's the score today?", "Explain photosynthesis"]) {
    assert.equal(conversationWindow(text, history, today), null, text);
  }
  // A question that changes the subject leaves nothing to step back from.
  assert.equal(conversationWindow("the week before that?", [...history, { role: "user", content: "Tell me about jazz" }], today), null);
  assert.equal(windowIn("the past seven days", "not-a-date"), null);
  assert.equal(withoutPeriodWords(`${asked} What about the week before that?`), "What major discoveries has NASA announced?");
  for (const url of ["https://www.nasa.gov/news/", "https://www.nasa.gov/news/recently-published/", "https://science.nasa.gov/blogs/", "https://www.space.com/news?page=2", "https://www.nasa.gov/"]) {
    assert.equal(isDirectoryPage({ url, title: "Story" }), true, url);
  }
  assert.equal(isDirectoryPage({ url: "https://www.nasa.gov/news-release/nasa-webb-finds-water/", title: "NASA's Webb Finds Water" }), false);
  assert.equal(isDirectoryPage({ url: "https://example.org/x/y", title: "News Releases | NASA" }), true);
  const window = { from: "2026-12-09", to: "2026-12-15" };
  assert.equal(datedWithin("2026-12-10", window), true);
  assert.equal(datedWithin("2026-11-30", window), false);
  assert.equal(datedWithin(null, window), false, "an undated page is not evidence for a period");
});

test("calendar periods use complete local weeks and months, rolling counts still include today", async () => {
  const { conversationWindow } = await import("../src/search/date-window.js");
  const range = text => conversationWindow(text, [], "2024-03-06");
  assert.deepEqual(range("last week"), { from: "2024-02-26", to: "2024-03-03" });
  assert.deepEqual(range("last month"), { from: "2024-02-01", to: "2024-02-29" });
  assert.deepEqual(range("last 7 days"), { from: "2024-02-29", to: "2024-03-06" });
  assert.equal(range("past 0 days"), null);
  const history = [{ role: "user", content: "NASA news this month", createdAt: "2024-03-01T01:00:00Z" }];
  const previous = zone => conversationWindow("The month before that?", history, "2024-03-06", zone);
  assert.deepEqual(previous("America/New_York"), { from: "2024-01-01", to: "2024-01-31" });
  assert.deepEqual(previous("Asia/Kolkata"), { from: "2024-02-01", to: "2024-02-29" });
  assert.equal(conversationWindow("What happened the week before Apollo 11?", history, "2024-03-06"), null);
});

test("date changes retain the public topic without combining conflicting periods", () => {
  const user = content => ({ role: "user", content });
  const first = user("What major discoveries has NASA announced in the past seven days?");
  const next = user("What about the last 2 weeks?");
  const plan = buildConversationSearchPlan(next.content, [first]);
  assert.equal(plan.continuationNeedsSearch, true);
  assert.match(plan.query, /NASA/);
  assert.doesNotMatch(plan.query, /seven days/i);
  const step = user("The week before that?");
  assert.match(buildConversationSearchPlan(step.content, [first, next]).query, /NASA/);
  assert.match(buildConversationSearchPlan("Yesterday?", [first, next, step]).query, /NASA/);
  assert.doesNotMatch(buildConversationSearchPlan("Yesterday?", [user("Don't search for NASA news today")]).query, /NASA/);
});

test("ordinary opt-outs stop automatic web lookup", async () => {
  const { declinesWebSearch } = await import("../src/chat/web-search.js");
  for (const clause of ["No searching", "Don't use Brave search", "without performing an online search", "Do not run a web search", "Skip internet searches"]) {
    const text = "Latest space news. " + clause;
    assert.equal(declinesWebSearch(text), true, clause);
    assert.equal(requiresFreshWebSearch(text), false);
  }
  assert.equal(declinesWebSearch("Why are there no search results?"), false);
});
