import { reserveSearch } from "./usage.js";
import { braveRequest, braveResults } from "./brave.js";
import { examTopic, sportsContext } from "./subject.js";
import { consequential, emptySchedule, providerSubject } from "./research.js";
import { isWebUrl, sourceKey } from "./citations.js";
import { config } from "../config.js";
import { SPORTS_DOMAINS, validateSportsEvidence } from "./sports-evidence.js";
import { datedWithin, isDirectoryPage, withoutPeriodWords } from "./date-window.js";

const MAX_RESULTS = 5;
const CURRENT_INFO = /\b(?:current|latest|live|today(?:'s)?|tonight(?:'s)?|now|right\s+now|recent|breaking|last\s+night|yesterday|last\s+(?:game|match|fixture)|this\s+(?:morning|afternoon|evening|week)|tomorrow)\b/i;
const NEWS_OR_SPORTS = /\b(?:news|headlines?|politics|election|sports?|nba|nfl|mlb|nhl|mls|epl|premier\s+league|serie\s+a|la\s+liga|bundesliga|ligue\s*1|eredivisie|soccer|football|basketball|baseball|hockey|cricket|tennis)\b/i;
const RESULT_INTENT = /\b(?:score|scores|result|results|final|did\s+.+?\s+win|who\s+won|first\s+\d+\s+games?)\b/i;
const LOW_QUALITY_CURRENT_PAGE = /\b(?:prediction|forecast(?:ing)?|price\s+target|betting|odds|opinion|editorial|commentary|how\s+to)\b/i;

export function searchOptionsFor(query) {
  const text = String(query ?? "");
  // Scoreboards need not be recently published news articles. Restrict by
  // source authority here, and verify event date/status from content later.
  if (isSportsResultQuery(text)) return { topic: "general", searchDepth: "advanced" };
  if (examTopic(text)) return { searchDepth: CURRENT_INFO.test(text) ? "advanced" : "basic" };
  const current = CURRENT_INFO.test(text);
  const news = /\b(?:news|headlines?|politics|elections?|current events?)\b/i.test(text);
  // Neither a year nor a historical event is a request for the last 24 hours.
  if (news && /\b(?:19\d{2}|20\d{2}|history|historical|archive|last year)\b/i.test(text)) return {searchDepth:"advanced"};
  const period = text.match(/\b(this|last|past)\s+(week|month|year)\b/i);
  if (news && period) {
    return {topic:"news", searchDepth:"advanced", ...(period[1].toLowerCase() === "last" ? {} : {timeRange:period[2].toLowerCase()})};
  }
  if (current && news && !/\b(?:yesterday|last night)\b/i.test(text)) return { topic: "news", timeRange: "day", searchDepth: "advanced" };
  if (current) return { searchDepth: "advanced" };
  // Sports result pages are often less text-dense than news stories. Shallow
  // retrieval finds previews and tournament chatter instead of the score.
  if (RESULT_INTENT.test(text) && NEWS_OR_SPORTS.test(text)) return { searchDepth: "advanced" };
  return { searchDepth: "basic" };
}

function requestedCompetition(query) {
  const text = String(query ?? "");
  if (/\bpremier\s+league\b|\bepl\b|\bthe\s+prem\b/i.test(text)) return "premier-league";
  return null;
}

function isWrongCompetition(result, competition) {
  if (competition !== "premier-league") return false;
  const title = result.title ?? "";
  // Keep general result pages (for example, a club's fixture/results page),
  // but remove a page whose *subject* is clearly a different competition.
  // Page snippets can mention many competitions, so using their whole text
  // here let Champions League prediction pages slip through.
  return /\b(?:champions\s+league|fa\s+cup|league\s+cup|carabao\s+cup|club\s+world\s+cup)\b/i.test(title)
    && !/\bpremier\s+league\b/i.test(title);
}

function trustedSportsDomains(query) {
  const text = eventSubject(query);
  if (/\b(?:brasileir[oa]|brasileir[aã]o|brazilian|campeonato brasileiro)\b/i.test(text)) {
    return ["ge.globo.com", "cbf.com.br", "espn.com.br", "espn.com", "reuters.com"];
  }
  if (/\bserie\s+a\b/i.test(text)) return ["legaseriea.it", "gazzetta.it", "espn.com", "apnews.com", "reuters.com"];
  if (/\b(?:champions league|real madrid.*inter|inter.*real madrid)\b/i.test(text)) {
    return ["uefa.com", "realmadrid.com", "inter.it", "espn.com", "bbc.com", "reuters.com"];
  }
  if (/\b(?:yankees|mlb|baseball)\b/i.test(text)) return ["mlb.com", "espn.com", "cbssports.com", "apnews.com", "reuters.com"];
  if (/\b(?:lakers|nba|basketball)\b/i.test(text)) return ["nba.com", "espn.com", "cbssports.com", "apnews.com", "reuters.com"];
  if (/\bcricket\b/i.test(text)) return ["espncricinfo.com", "cricbuzz.com", "cricket.com.au", "icc-cricket.com"];
  if (/\b(?:premier\s+league|epl)\b/i.test(text)) {
    return ["premierleague.com", "espn.com", "bbc.com", "liverpoolfc.com", "reuters.com", "apnews.com", "skysports.com"];
  }
  return SPORTS_DOMAINS;
}

export function isSportsResultQuery(query) {
  const text = String(query ?? "");
  return RESULT_INTENT.test(text) && sportsContext(text);
}

function eventSubject(query) {
  return String(query).split(/\.\s+(?=Official (?:league |result)|Requested team:|Exclude predictions|Opening fixtures)/i)[0].trim();
}

export function sportsRetrievalQuery(query, now = new Date()) {
  // Negative instructions containing "predictions/betting" were themselves
  // polluting semantic retrieval. Keep the event query; policy is enforced in
  // code and in the evidence gate, not sent as a list of unwanted search terms.
  const subject = eventSubject(query);
  return /\b20\d{2}\b/.test(subject) ? subject
    : `${subject} as of ${now.toISOString().slice(0, 10)}`;
}

function currentCategory(query) {
  if (examTopic(query)) return null;
  const text = String(query ?? "");
  if (/\b(?:news|headlines?|current\s+events?|election|politics?)\b/i.test(text)) return "news";
  if (/\b(?:weather|weather forecast|temperature|rain|snow|wind|humidity|weather conditions?)\b/i.test(text)) return "weather";
  if (/\b(?:stock(?!\s+(?:photos?|images?|footage|recipes?))|share\s+price|market (?:price|index|quote|data)|ticker|crypto|cryptocurrency|exchange\s+rate)\b/i.test(text)) return "market";
  if (/\b(?:schedule|flight|departure|arrival|timetable|opening\s+hours?)\b/i.test(text)) return "schedule";
  return null;
}

function trustedCurrentDomains(query) {
  switch (currentCategory(query)) {
    // Local and international reporting often isn't on the four wire sites.
    // Prefer established sources when ranking instead of excluding all others.
    case "news": return /\b(?:election|politics|voting)\b/i.test(query)
      ? ["reuters.com", "apnews.com", "bbc.com", "npr.org"] : null;
    case "weather": return ["weather.gov", "weather.com", "accuweather.com"];
    case "market": return ["nasdaq.com", "finance.yahoo.com", "marketwatch.com", "reuters.com"];
    default: return null;
  }
}

function requestedSportsTeam(query) {
  const match = String(query ?? "").match(/\brequested\s+team:\s*([^\.\n]+)\./i);
  return match?.[1]?.trim() ?? null;
}

function resultMentionsRequestedTeam(result, team) {
  if (!team) return true;
  const normalized = team.replace(/[^\p{L}\p{N} ]/gu, " ").trim();
  if (!normalized) return true;
  const words = normalized.split(/\s+/).filter((word) => word.length > 2);
  if (!words.length) return true;
  const text = `${result.title ?? ""}\n${result.content ?? ""}`;
  // Teams are often rendered with either their full name or their distinctive
  // final word (for example, "New York Yankees" / "Yankees"). Requiring the
  // distinctive name prevents a search for one club from returning a random
  // league scoreboard while keeping legitimate result pages.
  return words.some((word) => new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\\\]/g, "\\$&")}\\b`, "i").test(text));
}

function resultMatchesDomains(result, domains) {
  if (!domains?.length) return true;
  try {
    const host = new URL(result.url).hostname.toLowerCase();
    return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

function isLowQualityForCurrentCategory(result, category) {
  const title = result.title ?? "";
  if (category === "weather") return /\b(?:monthly|climate|historical|seasonal)\b/i.test(title);
  if (category === "market") {
    return /\b(?:valuation|financial\s+statistics|key\s+statistics|price\s+history)\b/i.test(title)
      || /\/(?:history|key-statistics)(?:[/?]|$)/i.test(result.url ?? "");
  }
  return LOW_QUALITY_CURRENT_PAGE.test(title);
}

function uniqueResults(results) {
  const seen = new Set();
  return results.filter((result) => {
    try {
      const url = new URL(result.url);
      const key = sourceKey(url);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    } catch {
      return false;
    }
  });
}

function legacyRequest(query, options, sports, full, includeDomains) {
  const endpoint = new URL(config.searchApiUrl);
  const tavily = endpoint.origin === "https://api.tavily.com";
  const request = {
    ...(tavily ? {include_published_date:true} : {api_key:config.searchApiKey}),
    query,
    max_results: sports ? 8 : MAX_RESULTS,
    include_answer: !sports && !full,
    search_depth: options.searchDepth,
  };
  if (options.topic) request.topic = options.topic;
  if (options.timeRange) request.time_range = options.timeRange;
  if (full) request.include_raw_content = "text";
  if (sports) {
    request.include_raw_content = "text";
    request.chunks_per_source = 3;
  }
  if (includeDomains) request.include_domains = includeDomains;
  const headers = tavily ? {Authorization:"Bearer " + config.searchApiKey} : {};
  return {url:config.searchApiUrl, headers, body:request};
}

export async function searchWeb(query, { fetchImpl = fetch, validateSports = validateSportsEvidence, signal, clock, requestId, userId, conversationId, searchDb, web=false, research = false, braveTransient = false, onSources = () => {}, window = null } = {}) {
  if (!query?.trim()) throw new Error("A search query is required.");
  const brave = config.searchProvider === "brave";
  if (brave && !config.braveSearchStorage && !braveTransient) {
    throw Object.assign(new Error("Temporary search is unavailable in this workflow."), {code:"unavailable"});
  }
  if (brave && !config.braveSearchEnabled) {
    throw Object.assign(new Error("Brave Search is disabled."), {code:"disabled"});
  }
  if (brave ? !config.braveSearchApiKey : config.searchProvider !== "legacy" || !config.searchApiKey || !config.searchApiUrl) {
    throw Object.assign(new Error("Web search is not configured."), {code:"unavailable"});
  }
  const now = clock ? new Date(clock.day+"T12:00:00Z") : new Date();
  // Chat adds ranking guidance. Keep it out of provider keywords, topic
  // classifiers and date restrictions, including when publicQuery truncates it.
  query = providerSubject(query);
  const full = consequential(query);
  const options = searchOptionsFor(query);
  const sports = isSportsResultQuery(query);
  const includeDomains = sports ? trustedSportsDomains(query) : trustedCurrentDomains(query);
  const subject = sports ? eventSubject(query) : query;
  const dated = /\b(?:yesterday|last night)\b/i.test(query) && !/\b20\d\d\b/.test(query)
    ? subject+" "+new Date(now.getTime()-86400000).toISOString().slice(0,10) : subject;
  // A named period (date-window.js) is applied as dates, never as words: its words would match recaps of other weeks.
  // Live quotes, forecasts and timetables are current without a dated article: they keep the live-information path.
  window = !sports && window?.from && window?.to && !["market", "weather", "schedule"].includes(currentCategory(query)) ? { from: window.from, to: window.to } : null;
  // A follow-up can quote "yesterday" from an older turn. Once the dates
  // are resolved, adding yesterday relative to now would contradict them.
  const terms = sports ? sportsRetrievalQuery(dated, now) : window ? (withoutPeriodWords(subject) || subject) : dated;
  web = brave && web && !sports && !full;
  const request = brave
    ? braveRequest(terms, {key:config.braveSearchApiKey, timeRange:options.timeRange, window, domains:includeDomains, research, web})
    : legacyRequest(terms, options, sports, full, includeDomains);
  const started = Date.now();
  signal?.throwIfAborted?.();
  const finish = brave ? await reserveSearch({userId,conversationId,endpoint:web?"web":"context"},searchDb) : null;
  let response;
  try {
    response = await fetchImpl(request.url, {
      method:"POST", redirect:"error",
      headers:{"Content-Type":"application/json", ...request.headers},
      body:JSON.stringify(request.body),
      signal:AbortSignal.any([AbortSignal.timeout(sports ? 20_000 : 10_000), ...(signal ? [signal] : [])]),
    });
  } finally {
    // A successful HTTP request is billable even if the body is unusable.
    // Leave the full reservation in place if settlement fails.
    if (finish) await finish(response?.status).catch(()=>console.error(JSON.stringify({event:"search_settlement_pending"})));
  }
  if (!response.ok) {
    const code = ({401:"auth",403:"auth",402:"quota",432:"quota",433:"quota",429:"limited"})[response.status] || "provider";
    throw Object.assign(new Error("Web search is temporarily unavailable."),{code});
  }
  const payloadData = await response.json();
  const data = brave ? braveResults(payloadData,web) : payloadData;
  if (data?.error) throw Object.assign(new Error("Search rejected"), {code:"provider"});
  if (!Array.isArray(data?.results)) throw Object.assign(new Error("Malformed search response"),{code:"provider"});
  const retrievedMs = Date.now() - started;
  const competition = sports ? requestedCompetition(query) : null;
  const category = sports ? null : currentCategory(query);
  const team = sports ? requestedSportsTeam(query) : null;
  const pageBodies = new Map();
  let results = uniqueResults((data.results ?? [])
    .filter(r => typeof r?.url === "string" && isWebUrl(r.url) && !new URL(r.url).username && !new URL(r.url).password)
    .map(r => ({
      title: typeof r.title === "string" ? r.title : "",
      url: r.url,
      content: typeof r.content === "string" ? r.content.trim() : "",
      raw_content: typeof r.raw_content === "string" ? r.raw_content.trim() : "",
      published_date: typeof r.published_date === "string" ? r.published_date : null,
    }))
    .filter(r => r.title.trim() || r.content || r.raw_content)
    .filter(r => {
      const body = typeof r.raw_content === "string" ? r.raw_content.slice(0,6500) : "";
      if (!pageBodies.has(r.url)) pageBodies.set(r.url,body);
      return !full || body.trim().length >= 200;
    })
    // For a named period only a page dated inside it is evidence, and a listing of many articles is evidence for none of them.
    .filter(r => !window || (datedWithin(r.published_date, window) && !isDirectoryPage(r)))
    .filter(r => {
      if (window || !options.timeRange || !r.published_date) return true;
      const published = Date.parse(r.published_date);
      if (!Number.isFinite(published)) return true;
      const days = (Date.parse(now.toISOString().slice(0,10)) - Math.floor(published/86400000)*86400000)/86400000;
      return days >= -1 && days <= ({day:1, week:7, month:31, year:366})[options.timeRange];
    })
    .map((r) => ({ title: r.title, url: r.url, content: sports
      ? `${(r.content ?? "").slice(0, 1500)}\n${(r.raw_content ?? "").slice(0, 6500)}`
      : full ? r.raw_content.slice(0, 4500) : (r.content || r.raw_content).slice(0, 1_500), publishedDate: r.published_date ?? null }))
    // Historical dates in an excerpt do not establish the age of the page.
    .filter((result) => !isWrongCompetition(result, competition))
    .filter((result) => !category || !isLowQualityForCurrentCategory(result, category))
    .filter((result) => resultMentionsRequestedTeam(result, team))
    .filter((result) => resultMatchesDomains(result, includeDomains))
  );
  if (window || category === "news" || sports || research || full || /documentation|official|release notes/i.test(query)) {
    const authority = r => {
      const host = new URL(r.url).hostname;
      return Number((category === "news" && /(^|\.)(?:reuters\.com|apnews\.com|bbc\.com|npr\.org)$/i.test(host)) || /(?:\.gov(?:\.[a-z]{2})?|\.edu|\.gov\.uk|\.int)$|^(?:docs|developer|developers|learn)\./i.test(host) ||
        /^(?:pubmed\.ncbi\.nlm\.nih\.gov|nature\.com|www\.science\.org)$/.test(host) ||
        (sports && host.split(".").slice(-2).join(".") === includeDomains?.[0]));
    };
    results.sort((a,b)=>authority(b)-authority(a));
  }
  results = results.slice(0, sports ? 8 : MAX_RESULTS);
  const hadPages = Boolean(data.results?.length);
  let issue;
  // Surface the actual sites while validation runs, without promoting their
  // unverified content into the answer's grounding context.
  const candidates = results.map(({ title, url }) => ({title, url}));
  onSources(candidates);
  // Do not pass legacy "Official results only" retrieval boilerplate to the
  // evidence model: it incorrectly disqualified ESPN/AP as non-league sites.
  let scheduledSources = [];
  if (sports) {
    const noMatches = emptySchedule(query, results.map(r=>({...r,content:pageBodies.get(r.url) || ""})), now.toISOString().slice(0,10));
    const validated = await validateSports(eventSubject(query), results, { now, signal, clock, requestId, onFailure:()=>{ issue="validation"; } });
    scheduledSources = Array.isArray(validated?.scheduledSources) ? validated.scheduledSources : [];
    results = [...(Array.isArray(validated) ? validated : []), ...noMatches];
  }
  results = results.slice(0, MAX_RESULTS);
  // A provider-generated summary can reference a page later removed by our
  // season/recency filtering. For current information, pass only the retained
  // source material to the model.
  const payload = { answer: window || options.timeRange || sports || category || !results.length || typeof data.answer !== "string" ? null : data.answer, results };
  if (window) payload.window = window;
  if (scheduledSources.length) payload.scheduledSources = scheduledSources;
  if (!results.length && !scheduledSources.length) payload.issue = issue || (hadPages ? "insufficient" : "empty");
  // When the verifier is unavailable, retain only links to allowlisted
  // sites for the UI. No unverified snippets, scores or titles enter chat.
  if (payload.issue === "validation") payload.unverifiedLinks = candidates.slice(0, MAX_RESULTS).map(({url}) => ({url}));
  if (requestId) console.info(JSON.stringify({event:"search_retrieval",requestId,provider:config.searchProvider,endpoint:brave ? web?"web":"context":"legacy",
    route:sports ? "sports" : category || "general", retrievedMs, totalMs:Date.now()-started,
    received:data.results.length, filtered:candidates.length, retained:results.length, outcome:payload.issue || "sources"}));
  return payload;
}
