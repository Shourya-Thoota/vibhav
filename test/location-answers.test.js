import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { verifyRoutesBeforeEachTest } from "./route-verification.js";

// Questions the saved location answers (src/location/local-answers.js): the weather and the local time "here". Vulcan conversations
// (protected) are answered on the server and the place never reaches a model, now or later through history; other conversations get
// the saved place filled in. A named place wins, an opt-out is respected, and each account only ever sees its own place.

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

const client = new PGlite();
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) {
  await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
}
const db = drizzle(client);

mock.module(new URL("../src/db/client.js", import.meta.url).href, {
  namedExports: { db, pool: { query: (sql, params) => client.query(sql, params) } },
});
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: {
    requireSession: (req, res, next) => (req.authSession ? next() : res.status(401).json({ error: "Sign in is required." })),
    loadOptionalSession: (_req, _res, next) => next(),
  },
});

const { config } = await import("../src/config.js");
config.moderationApiKey = "";
// The classifier falls back to the router key since moderation moved there (43fa86f); its approval is what keeps it off here.
config.moderationDataPolicyApproved = false;
config.providerKeys.primaryFree = "";
config.providerKeys.paid = "fixture-paid-key";
config.providerKeys.direct = "fixture-direct-key";
config.providerBaseUrls.paid = "https://openrouter.ai/api/v1";
config.providerBaseUrls.direct = "https://mock-direct.vibhavgpt.test/v1";
config.lumenChatRoute = "paid-zdr";
config.lumenPaidZdrProviders = ["fixture-host"];
config.chatModels.lumenFallback1 = "fixture-lumen";
config.chatModels.vesper = "fixture-vesper-router";
config.chatModels.vesperDirect = "gpt-6.1-terra";
config.vesperDataPolicyVerified = true;
config.vesperTransport = "router";
config.weatherApiKey = "fixture-weather-key";
config.weatherApiUrl = "https://weather.vibhavgpt.test/data";
// Third-party models on their real routes: GPT-6 on Study's direct connection (Responses API), Gemini 4 on its own (chat API).
config.providerKeys.study = "fixture-study-key";
config.providerBaseUrls.study = "https://mock-study.vibhavgpt.test/v1";
config.providerKeys.google = "fixture-google-key";
config.geminiDataPolicyVerified = true;

const { default: express } = await import("express");
const { chatRouter } = await import("../src/chat/router.js");
const local = await import("../src/location/local-answers.js");
const { weatherLocationFromText } = await import("../src/weather/service.js");
const { setMarketplaceReferenceForTests } = await import("../src/models/marketplace.js");
const { providerEndpointUrl, getModelConfig } = await import("../src/chat/providers.js");
const THIRD_PARTY = ["gpt-6-luna", "gemini-helium"];
const listThirdParty = () => {
  for (const [id, host] of [["gpt-6-luna", "OpenAI"], ["gemini-helium", "Google AI Studio"]]) {
    setMarketplaceReferenceForTests(id, { ok: true, reason: "read", checkedAt: Date.now(), evidence: { endpoint: { provider_name: host, pricing: { prompt: "0.000001", completion: "0.000005", input_cache_read: "0.0000001" }, context_length: 1_050_000, supported_parameters: ["tools"] }, inputModalities: ["image", "text"] } });
  }
};
listThirdParty();
const GOOGLE_BASE = providerEndpointUrl(getModelConfig("gemini-helium").chain[0]).replace(/\/chat\/completions$/, "");

const frame = (chunk) => `data: ${JSON.stringify(chunk)}\n\n`;
let modelRequests = [];
let weatherQueries = [];
let failModel = false;

const OBSERVATIONS = {
  "Montréal": { name: "Montréal", sys: { country: "CA" }, main: { temp: 4 }, weather: [{ description: "cloudy" }] },
  "Anchorage, US": { name: "Anchorage", sys: { country: "US" }, dt: 1_796_590_400, main: { temp: -2.4, feels_like: -6, humidity: 80 }, wind: { speed: 5 }, weather: [{ description: "light snow" }] },
  "Tokyo, JP": { name: "Tokyo", sys: { country: "JP" }, dt: 1_796_590_400, main: { temp: 9, feels_like: 7, humidity: 50 }, wind: { speed: 2 }, weather: [{ description: "clear sky" }] },
  Paris: { name: "Paris", sys: { country: "FR" }, dt: 1_796_590_400, main: { temp: 6, feels_like: 4, humidity: 70 }, wind: { speed: 3 }, weather: [{ description: "overcast clouds" }] },
};

async function serve(t, userId) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.startsWith(config.weatherApiUrl)) {
      const q = new URL(href).searchParams.get("q");
      weatherQueries.push(q);
      const found = OBSERVATIONS[q];
      return new Response(JSON.stringify(found ?? { message: "city not found" }), { status: found ? 200 : 404, headers: { "Content-Type": "application/json" } });
    }
    if (href.startsWith(config.providerBaseUrls.study)) {
      let body = {};
      try { body = JSON.parse(init.body); } catch {}
      modelRequests.push(body);
      if (failModel) return new Response(JSON.stringify({ error: { message: "upstream failed" } }), { status: 500, headers: { "Content-Type": "application/json" } });
      return new Response([
        { type: "response.output_text.delta", delta: `Model reply (${body.model}).` },
        { type: "response.completed", response: { status: "completed", usage: { input_tokens: 30, output_tokens: 10 } } },
      ].map(frame).join(""), { headers: { "Content-Type": "text/event-stream" } });
    }
    if (href.startsWith(config.providerBaseUrls.paid) || href.startsWith(config.providerBaseUrls.direct) || href.startsWith(GOOGLE_BASE)) {
      let body = {};
      try { body = JSON.parse(init.body); } catch {}
      modelRequests.push(body);
      if (failModel) return new Response(JSON.stringify({ error: { message: "upstream failed" } }), { status: 500, headers: { "Content-Type": "application/json" } });
      // A reply a verified source may replace (current facts) is asked for whole, not streamed.
      if (body.stream !== true) return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: `Model reply (${body.model}).` }, finish_reason: "stop" }], usage: { prompt_tokens: 30, completion_tokens: 10 } }), { headers: { "Content-Type": "application/json" } });
      return new Response([
        { choices: [{ delta: { content: `Model reply (${body.model}).` } }] },
        { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 30, completion_tokens: 10 } },
      ].map(frame).join(""), { headers: { "Content-Type": "text/event-stream" } });
    }
    if (href.startsWith("http://127.0.0.1")) return realFetch(url, init);
    throw new Error(`Unexpected outbound request in test: ${href}`);
  };
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled, memory_save_enabled) VALUES ($1, true, true) ON CONFLICT DO NOTHING", [userId]);
  await client.query("INSERT INTO subscriptions (user_id, tier, status) VALUES ($1, 'pro', 'active') ON CONFLICT DO NOTHING", [userId]);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.authSession = { user: { id: userId } }; next(); });
  app.use("/api/chat", chatRouter);
  app.use((err, _req, res, _next) => res.status(err.status ?? 500).json({ error: err.message, code: err.code }));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => { globalThis.fetch = realFetch; return new Promise((resolve) => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}`;
}

const parseEvents = (text) => text.split("\n\n").map((block) => ({
  event: block.match(/^event:\s*(.+)$/m)?.[1],
  data: block.match(/^data:\s*(.+)$/m)?.[1],
})).filter((item) => item.event && item.data).map((item) => ({ event: item.event, data: JSON.parse(item.data) }));

async function send(base, message, body = {}) {
  modelRequests = [];
  weatherQueries = [];
  const response = await fetch(`${base}/api/chat/stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "vesper", message, ...body }) });
  return parseEvents(await response.text());
}
async function ask(base, message, body = {}) {
  const events = await send(base, message, body);
  const complete = events.find((e) => e.event === "complete")?.data;
  assert.ok(complete, `the turn completed: ${JSON.stringify(events.find((e) => e.event === "error")?.data ?? events.at(-1))}`);
  return { id: complete.conversationId, reply: complete.reply ?? "", complete };
}

const BUFFALO = { city: "Buffalo", region: "New York", country: "United States", timezone: "America/New_York" };
const ANCHORAGE = { city: "Anchorage", region: "Alaska", country: "United States", timezone: "America/Anchorage" };
const TOKYO = { city: "Tokyo", region: "Tokyo", country: "Japan", timezone: "Asia/Tokyo" };
async function saveLocation(userId, place) {
  await client.query(
    `INSERT INTO account_preferences (user_id, location_mode, location_city, location_region, location_country, location_timezone) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id) DO UPDATE SET location_mode = $2, location_city = $3, location_region = $4, location_country = $5, location_timezone = $6`,
    [userId, place ? "city" : "off", place?.city ?? null, place?.region ?? null, place?.country ?? null, place?.timezone ?? null],
  );
}
const sent = () => JSON.stringify(modelRequests);
// Where a place word turns up, with the text around it, so a failure shows what leaked.
const leak = (text) => { const m = PLACE_WORDS.exec(text); return m ? text.slice(Math.max(0, m.index - 120), m.index + 60) : null; };
// The saved place in the route tests. (Not Buffalo, New York: product text the model is given names the State of New York.)
const PLACE_WORDS = /Anchorage|Alaska|America\/Anchorage|\bAK[SD]T\b/;
const storedReply = async (conversationId) => (await client.query("SELECT content, metadata FROM messages WHERE conversation_id = $1 AND role = 'assistant' ORDER BY created_at DESC LIMIT 1", [conversationId])).rows[0];
const factsOf = async (userId) => (await client.query("SELECT content FROM memory_facts WHERE user_id = $1", [userId])).rows.map((r) => r.content);

// Nothing about the place is written to the logs while these turns run.
function captureLogs(t) {
  const lines = [];
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    const original = console[level];
    console[level] = (...args) => { lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")); };
    t.after(() => { console[level] = original; });
  }
  return lines;
}

verifyRoutesBeforeEachTest();

test("tonight, asked once it is evening at the saved place, is about now; before then, or with something still to come, it is a forecast", async () => {
  // Anchorage is UTC-9 in December: 03:00Z is 6 p.m. there, 07:00Z is 10 p.m., 12:00Z is 3 a.m., 14:00Z is 5 a.m., 23:00Z is 2 p.m.
  const at = (iso) => new Date(iso);
  for (const [q, when] of [["What's the weather tonight?", "2026-12-20T07:00:00Z"], ["how's the weather this evening", "2026-12-20T03:00:00Z"], ["Is it raining tonight?", "2026-12-20T12:00:00Z"]]) {
    assert.equal(local.savedLocationQuestion(q, { location: ANCHORAGE, now: at(when) }), "evening", `${q} at ${when}`);
    assert.equal(local.isForecastQuestion(q, { location: ANCHORAGE, now: at(when) }), false, q);
  }
  // Before the evening there, tonight is still later.
  for (const when of ["2026-12-19T23:00:00Z", "2026-12-20T14:00:00Z"]) {
    assert.equal(local.savedLocationQuestion("What's the weather tonight?", { location: ANCHORAGE, now: at(when) }), "forecast", when);
  }
  // Something still to come keeps it a forecast, even in the evening.
  for (const q of ["Will it rain tonight?", "Is it gonna rain tonight?", "weather tonight and tomorrow", "what's the forecast for this evening?"]) {
    assert.equal(local.savedLocationQuestion(q, { location: ANCHORAGE, now: at("2026-12-20T07:00:00Z") }), "forecast", q);
  }
  const evening = { location: ANCHORAGE, now: at("2026-12-20T04:00:00Z") };
  for (const q of ["Weather at 9 pm tonight?", "Weather at 21:30?", "Weather by midnight?", "Rain in 30 minutes?", "Weather for noon?"]) {
    assert.equal(local.savedLocationQuestion(q, evening), "forecast", q);
    assert.equal(local.isForecastQuestion(q, evening), true, q);
  }
  assert.equal(local.savedLocationQuestion("Weather in Paris at 9 pm tonight?", evening), null);
  // Without a timezone, or without the saved place, nothing changes.
  assert.equal(local.savedLocationQuestion("What's the weather tonight?", { location: { city: "Anchorage" }, now: at("2026-12-20T07:00:00Z") }), "forecast");
  assert.equal(local.isForecastQuestion("What's the weather tonight?"), true);
  // The reply says why the current conditions answer it, and is not the no-forecast reply.
  const { reply } = await local.answerLocally("evening", ANCHORAGE, { getWeather: async () => ({ temperatureC: -4, conditions: "light snow" }) });
  assert.match(reply, /^It's already evening there, so here's the weather now\. Right now in Anchorage, Alaska, United States: -4°C/);
  assert.doesNotMatch(reply, /can't see a forecast/);
});

test("questions the saved place answers are told apart from those it must not answer", () => {
  for (const q of ["What's the weather?", "whats the weather like", "Is it raining?", "weather near me", "Do I need an umbrella today?", "what is the weather like at the moment", "Weather here?"]) {
    assert.equal(local.savedLocationQuestion(q), "weather", q);
  }
  // About later than now: current conditions cannot answer these.
  for (const q of ["Is it going to rain today?", "Will it snow tomorrow", "what's the forecast?", "weather this weekend", "will it be sunny on Saturday?", "Is it gonna rain tonight?", "weather forecast for the next 3 days", "will there be rain later"]) {
    assert.equal(local.savedLocationQuestion(q), "forecast", q);
    assert.equal(local.isForecastQuestion(q), true, q);
  }
  assert.equal(local.isForecastQuestion("weather in Paris tomorrow"), true, "a named place's forecast is still a forecast");
  assert.equal(local.isForecastQuestion("What's the weather in Paris?"), false);
  for (const q of ["What time is it?", "what's my local time", "What is today's date?", "what day is it", "what time is it here"]) {
    assert.equal(local.savedLocationQuestion(q), "time", q);
  }
  // A place named in the message wins; a request about weather as a subject, or anything else, is not a question about "here".
  for (const q of ["What's the weather in Paris?", "weather for Buffalo NY", "what time is it in Tokyo?", "write a poem about rain", "explain the terms and conditions", "how does weather forecasting work?", "What is the time complexity of quicksort?", "what is the date of the moon landing", "Tell me about climate change"]) {
    assert.equal(local.savedLocationQuestion(q), null, q);
  }
  // Saying not to use it turns it off for that message.
  assert.equal(local.savedLocationQuestion("What's the weather? Don't use my location."), null);
  assert.equal(local.locationOptOut("what time is it, without using my location"), true);
  // "near me", "here", "at the moment" name no place; "in Paris" does.
  assert.equal(weatherLocationFromText("weather near me"), "");
  assert.equal(weatherLocationFromText("is it raining in my area?"), "");
  assert.equal(weatherLocationFromText("rain in the afternoon?"), "");
  assert.equal(weatherLocationFromText("What's the weather in Buffalo right now?"), "Buffalo");
});

test("the local time is worked out on the server, with daylight saving, and the weather is looked up by city and country code", () => {
  const winter = local.localTimeReply(BUFFALO, new Date("2026-12-06T20:42:00Z"));
  assert.match(winter, /3:42 PM EST on Sunday, December 6, 2026 in Buffalo, New York, United States/);
  assert.match(local.localTimeReply(BUFFALO, new Date("2026-07-06T20:42:00Z")), /4:42 PM EDT/);
  assert.match(local.localTimeReply({ ...TOKYO }, new Date("2026-12-06T20:42:00Z")), /5:42 AM GMT\+9 on Monday, December 7, 2026 in Tokyo, Japan/);
  assert.match(local.localTimeReply({ ...BUFFALO, timezone: "Not/AZone" }), /couldn't work out the local time/);
  assert.equal(local.weatherQueryFor(BUFFALO), "Buffalo,US");
  assert.equal(local.weatherQueryFor({ city: "Nowhere-on-the-list", country: "Atlantis" }), "Nowhere-on-the-list");
  const weather = local.localWeatherReply(BUFFALO, { observedAt: "2026-12-06T20:13:20.000Z", temperatureC: -2.4, feelsLikeC: -6, humidity: 80, windMps: 5, conditions: "light snow" });
  assert.match(weather, /Right now in Buffalo, New York, United States: -2°C \(28°F\), light snow\. Feels like -6°C \(21°F\), humidity 80%, wind 18 km\/h\./);
  assert.match(weather, /Observed at 3:13 PM EST\. From the location saved in Settings\./);
});

test("Vulcan: the weather and the local time are answered on the server from the saved place, and no model is called", async (t) => {
  const userId = "loc-vulcan"; await saveLocation(userId, ANCHORAGE);
  const logs = captureLogs(t);
  const base = await serve(t, userId);

  const weather = await ask(base, "What's the weather like?");
  assert.equal(modelRequests.length, 0, "no model was called");
  assert.deepEqual(weatherQueries, ["Anchorage, US"], "the weather service was asked for the city and country code only");
  assert.match(weather.reply, /Right now in Anchorage, Alaska, United States: -2°C \(28°F\), light snow/);
  assert.match(weather.reply, /From the location saved in Settings/);
  assert.ok(weather.complete.activitySummary.includes("Used your saved location"));
  assert.equal((await storedReply(weather.id)).metadata.localAnswer, true, "the stored reply is marked as answered locally");

  const time = await ask(base, "What time is it?", { conversationId: weather.id });
  assert.equal(modelRequests.length, 0, "no model was called");
  assert.match(time.reply, /^It's \d{1,2}:\d{2} [AP]M AK[SD]T on \w+day, \w+ \d{1,2}, \d{4} in Anchorage, Alaska, United States\./);

  // The next question goes to Vulcan with the conversation, which no longer names the place.
  await ask(base, "Thanks! Now explain photosynthesis briefly.", { conversationId: weather.id });
  assert.equal(modelRequests.length, 1, "Vulcan answered the follow-up");
  assert.equal(leak(sent()), null, "the place reached Vulcan neither as context nor through history");
  assert.match(sent(), /answered privately on VibhavOS's servers from the user's saved location/, "a fixed line stands in for each local reply");
  // The person still sees their replies.
  const page = await (await fetch(`${base}/api/chat/conversations/${weather.id}`)).json();
  assert.match(JSON.stringify(page), /Right now in Anchorage/);
  assert.doesNotMatch(logs.join("\n"), PLACE_WORDS, "nothing about the place was logged");
});

test("Vulcan: a named place, an opt-out or Location turned off never uses the saved place", async (t) => {
  const userId = "loc-vulcan-override"; await saveLocation(userId, ANCHORAGE);
  const base = await serve(t, userId);

  await ask(base, "What's the weather in Paris?");
  assert.deepEqual(weatherQueries, ["Paris"], "the named place was looked up");
  assert.equal(modelRequests.length, 1, "and Vulcan answered from that observation");
  assert.equal(leak(sent()), null);

  await ask(base, "What's the weather in Montréal tonight?");
  assert.deepEqual(weatherQueries, ["Montréal"], "the explicit city overrides the saved place even at night");
  assert.equal(leak(sent()), null);
  assert.match(sent(), /no forecast is available/i);

  const optOut = await ask(base, "What's the weather? Don't use my location.");
  assert.deepEqual(weatherQueries, [], "nothing was looked up");
  assert.equal(optOut.reply, "Tell me which city or location you want the weather for.");

  const time = await ask(base, "What time is it in Tokyo?");
  assert.equal(modelRequests.length, 1, "a time somewhere else is Vulcan's to answer, from the server's UTC time");
  assert.match(sent(), /CurrentUtcTime/);
  assert.equal(leak(sent()), null);
  assert.doesNotMatch(time.reply, /Anchorage/);

  await saveLocation(userId, null);
  const off = await ask(base, "What's the weather?");
  assert.deepEqual(weatherQueries, []);
  assert.equal(off.reply, "Tell me which city or location you want the weather for, or turn on Location in Settings.");
  const offTime = await ask(base, "What time is it?");
  assert.equal(modelRequests.length, 1, "with Location off, Vulcan answers as before");
  assert.equal(leak(sent() + offTime.reply), null);
});

test("Lumen: the saved place fills in the weather lookup and the local time, and a named place still wins", async (t) => {
  const userId = "loc-lumen"; await saveLocation(userId, ANCHORAGE);
  const base = await serve(t, userId);

  const weather = await ask(base, "Is it going to snow today?", { model: "lumen" });
  assert.deepEqual(weatherQueries, ["Anchorage, US"]);
  assert.equal(modelRequests.length, 1);
  assert.match(sent(), /TrustedWeatherObservation/);
  assert.match(sent(), /Anchorage, Alaska, United States \(timezone America\/Anchorage\)/, "the model has the location line");
  assert.ok(weather.complete.activitySummary.includes("Used your saved location"));
  assert.equal((await storedReply(weather.id)).metadata.localAnswer, undefined, "the model's reply is not a local answer");

  await ask(base, "What time is it?", { model: "lumen" });
  assert.match(sent(), /CurrentLocalTime/);
  assert.match(sent(), /\\"timezone\\":\\"America\/Anchorage\\"/);
  assert.match(sent(), /\\"time\\":\\"\d{1,2}:\d{2} [AP]M AK[SD]T\\"/, "the local time was computed on the server");

  await ask(base, "weather in Paris", { model: "lumen" });
  assert.deepEqual(weatherQueries, ["Paris"], "a named place wins");

  await ask(base, "what time is it right now, without using my location", { model: "lumen" });
  assert.equal(leak(sent()), null, "an opt-out in the message leaves the place out entirely");

  // Questions that only mention weather go to the model as ordinary questions.
  await ask(base, "write a short poem about rain", { model: "lumen" });
  assert.deepEqual(weatherQueries, []);
  assert.equal(modelRequests.length, 1);
});

test("each account only ever gets its own saved place", async (t) => {
  await saveLocation("loc-alice", ANCHORAGE);
  await saveLocation("loc-bob", TOKYO);
  await saveLocation("loc-carol", null);

  const alice = await serve(t, "loc-alice");
  assert.match((await ask(alice, "What's the weather?")).reply, /Anchorage/);

  const bob = await serve(t, "loc-bob");
  const bobWeather = await ask(bob, "What's the weather?");
  assert.deepEqual(weatherQueries, ["Tokyo, JP"]);
  assert.match(bobWeather.reply, /Tokyo, Japan: 9°C/);
  const bobTime = await ask(bob, "What time is it?");
  assert.match(bobTime.reply, /GMT\+9 .* in Tokyo, Japan/);
  assert.doesNotMatch(bobWeather.reply + bobTime.reply, /Anchorage/);
  await ask(bob, "What time is it?", { model: "lumen" });
  assert.match(sent(), /Asia\/Tokyo/);
  assert.equal(leak(sent()), null);

  const carol = await serve(t, "loc-carol");
  assert.equal((await ask(carol, "What's the weather?")).reply, "Tell me which city or location you want the weather for, or turn on Location in Settings.");
  await ask(carol, "What time is it?", { model: "lumen" });
  assert.doesNotMatch(sent(), /Anchorage|Tokyo|CurrentLocalTime/);

  // Another account's conversation cannot be continued to reach its local answers.
  const aliceChat = await ask(alice, "What time is it?");
  const response = await fetch(`${bob}/api/chat/stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "vesper", message: "What did you just say?", conversationId: aliceChat.id }) });
  assert.doesNotMatch(await response.text(), /Anchorage/);
});

test("temporary chats: answered the same way, never listed, and nothing is saved to memory", async (t) => {
  const userId = "loc-temporary"; await saveLocation(userId, ANCHORAGE);
  const base = await serve(t, userId);
  const before = await factsOf(userId);

  const vulcan = await ask(base, "What's the weather?", { temporary: true });
  assert.equal(modelRequests.length, 0);
  assert.match(vulcan.reply, /Right now in Anchorage/);
  const row = (await client.query("SELECT temporary FROM conversations WHERE id = $1", [vulcan.id])).rows[0];
  assert.equal(row.temporary, true, "the conversation stays temporary");
  assert.equal((await storedReply(vulcan.id)).metadata.localAnswer, true);

  await ask(base, "What time is it?", { model: "lumen", temporary: true });
  assert.match(sent(), /CurrentLocalTime/);
  assert.ok(!modelRequests.some((r) => (r.tools ?? []).some((tool) => tool.function?.name === "save_memory")), "no memory tool is offered");

  const list = await (await fetch(`${base}/api/chat/conversations`)).json();
  assert.ok(!JSON.stringify(list).includes(vulcan.id), "a temporary chat is not listed");
  assert.deepEqual(await factsOf(userId), before, "nothing was saved to memory");
});

test("forecast questions are never answered with current conditions as if they were the forecast", async (t) => {
  const userId = "loc-forecast"; await saveLocation(userId, ANCHORAGE);
  const base = await serve(t, userId);

  // Protected (Vulcan): answered here. It says there is no forecast, then gives the current conditions, labelled as now.
  const vulcan = await ask(base, "Will it snow tomorrow?");
  assert.equal(modelRequests.length, 0);
  assert.match(vulcan.reply, /^I can't see a forecast for your saved location, only the current conditions, so I can't say what it will be like later\. Right now in Anchorage/);

  // A forecast with the weather service down still says so, and claims nothing.
  const savedKey = config.weatherApiKey; config.weatherApiKey = "";
  t.after(() => { config.weatherApiKey = savedKey; });
  const down = await ask(base, "what's the forecast?", { conversationId: vulcan.id });
  assert.match(down.reply, /^I can't see a forecast for your saved location/);
  assert.doesNotMatch(down.reply, /Right now/);
  config.weatherApiKey = savedKey;

  // Other models are given the current observation marked as not a forecast, and told not to predict.
  await ask(base, "Is it going to rain this weekend?", { model: "lumen" });
  assert.deepEqual(weatherQueries, ["Anchorage, US"]);
  assert.match(sent(), /This is a current observation, not a forecast, and no forecast is available/);
  assert.match(sent(), /Do not predict/);
  await ask(base, "weather in Paris tomorrow", { model: "lumen" });
  assert.deepEqual(weatherQueries, ["Paris"]);
  assert.match(sent(), /not a forecast/, "a named place's forecast is marked the same way");
  await ask(base, "Weather in Paris at 9 pm tonight?", { model: "lumen" });
  assert.deepEqual(weatherQueries, ["Paris"]);
  assert.match(sent(), /not a forecast/);
  // A question about now is not marked.
  await ask(base, "What's the weather like?", { model: "lumen" });
  assert.match(sent(), /Use this observation for the answer/);
  assert.doesNotMatch(sent(), /not a forecast/);
});

for (const model of THIRD_PARTY) {
  test(`${model} (third-party, its real route): saved-place questions are answered here, and the place never reaches the model, now or through history`, async (t) => {
    listThirdParty();
    const userId = `loc-${model}`; await saveLocation(userId, ANCHORAGE);
    const logs = captureLogs(t);
    const base = await serve(t, userId);

    // A first message in a new third-party conversation is protected from its very first turn.
    const weather = await ask(base, "What's the weather?", { model });
    assert.equal(modelRequests.length, 0, "no model was called");
    assert.deepEqual(weatherQueries, ["Anchorage, US"]);
    assert.match(weather.reply, /Right now in Anchorage/);
    assert.equal((await storedReply(weather.id)).metadata.localAnswer, true);

    const time = await ask(base, "what's my local time", { model, conversationId: weather.id });
    assert.equal(modelRequests.length, 0);
    assert.match(time.reply, /in Anchorage, Alaska, United States/);

    // The model answers the next question, through its own route, given the conversation without the place.
    await ask(base, "Thanks. Now summarise what a haiku is.", { model, conversationId: weather.id });
    assert.equal(modelRequests.length, 1, "the third-party model answered the follow-up");
    assert.equal(modelRequests[0].model, model, "on its own route");
    assert.equal(leak(sent()), null, "the place reached the model neither as context nor through history");
    assert.equal((sent().match(/answered privately on VibhavOS's servers/g) ?? []).length, 2, "each local reply stands in as the fixed line");
    assert.match(sent(), /What's the weather\?/, "the person's own questions stay in the history");

    // A weather question for a named place goes to the model with that place only.
    await ask(base, "What's the weather in Paris?", { model, conversationId: weather.id });
    assert.deepEqual(weatherQueries, ["Paris"]);
    assert.equal(leak(sent()), null);

    // Switching the same conversation to a house model keeps the history redacted.
    await ask(base, "And one more thing: what is a sonnet?", { model: "lumen", conversationId: weather.id });
    assert.equal(leak(JSON.stringify(modelRequests.map((r) => r.messages ?? r.input).filter(Boolean).flat().filter((m) => m.role === "assistant"))), null, "no earlier reply in the history names the place");

    assert.doesNotMatch(logs.join("\n"), PLACE_WORDS, "nothing about the place was logged");
  });
}

test("a retry of a turn that failed is answered in place from the saved location: one question, one reply", async (t) => {
  listThirdParty();
  const userId = "loc-retry"; await saveLocation(userId, null);
  const base = await serve(t, userId);

  // With Location off, the time question goes to the model, which fails: the question is kept, marked unanswered.
  failModel = true;
  t.after(() => { failModel = false; });
  const failed = await send(base, "What time is it?", { model: "gpt-6-luna" });
  const error = failed.find((e) => e.event === "error")?.data;
  assert.ok(error, "the turn failed");
  const conversationId = error.conversationId;
  assert.ok(conversationId);
  failModel = false;

  // Location turned on, the same question sent again (the retry): answered here, attached to the question already there.
  await saveLocation(userId, ANCHORAGE);
  const retried = await ask(base, "What time is it?", { model: "gpt-6-luna", conversationId });
  assert.equal(modelRequests.length, 0);
  assert.match(retried.reply, /in Anchorage/);
  const rows = (await client.query("SELECT role, content, metadata FROM messages WHERE conversation_id = $1 ORDER BY created_at", [conversationId])).rows;
  assert.deepEqual(rows.map((r) => r.role), ["user", "assistant"], "the question is not asked twice");
  assert.equal(rows[0].metadata?.replyStatus, undefined, "the unanswered mark is cleared");
  assert.equal(rows[1].metadata.localAnswer, true);

  // Retrying a question that was answered locally asks it again as a new turn, still answered here.
  const again = await ask(base, "What time is it?", { model: "gpt-6-luna", conversationId });
  assert.equal(modelRequests.length, 0);
  assert.match(again.reply, /in Anchorage/);
  assert.equal((await client.query("SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1", [conversationId])).rows[0].n, 4);

  // The model's next turn sees neither reply's details.
  await ask(base, "ok thanks, what's 2+2?", { model: "gpt-6-luna", conversationId });
  assert.equal(modelRequests.length, 1);
  assert.equal(leak(sent()), null);
});

test("weather uses the saved timezone across daylight saving changes and never falls back to server time", () => {
  const report = { temperatureC: 0, observedAt: "2026-07-06T20:13:20Z" };
  assert.match(local.localWeatherReply(BUFFALO, report), /Observed at 4:13 PM EDT/);
  for (const timezone of [undefined, null, "Invalid/Zone"]) {
    assert.doesNotMatch(local.localWeatherReply({ ...BUFFALO, timezone }, report), /Observed at/);
  }
});
