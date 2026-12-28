import assert from "node:assert/strict";
import test from "node:test";
import { config } from "../src/config.js";
import { getWeather, isWeatherRequest, weatherContext, weatherLocationFromText } from "../src/weather/service.js";

test("weather requests resolve a location without generic web search", () => {
  assert.equal(isWeatherRequest("What's the weather in Buffalo right now?"), true);
  assert.equal(weatherLocationFromText("What's the weather in Buffalo right now?"), "Buffalo");
});

test("weather queries keep international place names and exclude time and trailing sentences", () => {
  for (const [question, city] of [
    ["What's the weather in Montre\u0301al tonight?", "Montréal"],
    ["Weather near 東京？", "東京"],
    ["Weather in São Paulo this evening", "São Paulo"],
    ["Weather in St. Louis right now?", "St. Louis"],
    ["Forecast for Paris tonight. My address is private.", "Paris"],
    ["Weather in Paris at 9 p.m. tonight?", "Paris"],
    ["Weather at 21:30 in São Paulo?", "São Paulo"],
    ["Weather in Tokyo in 30 minutes?", "Tokyo"],
    ["Weather for St. Louis by midnight?", "St. Louis"],
    ["Weather at noon in Montréal?", "Montréal"],
    ["Weather in an hour in Paris?", "Paris"],
    ["Rain in an hour?", ""],
    ["Rain in the afternoon?", ""],
  ]) assert.equal(weatherLocationFromText(question), city, question);
});

test("weather tool normalizes the trusted provider response", async () => {
  const result = await getWeather("Buffalo", {
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ name: "Buffalo", sys: { country: "US" }, dt: 1_700_000_000, main: { temp: 12, feels_like: 10, humidity: 60 }, wind: { speed: 3 }, weather: [{ description: "clear sky" }] }),
    }),
    apiKey: "test-key",
  });
  assert.deepEqual(result, { location: "Buffalo, US", observedAt: "2023-11-14T22:13:20.000Z", temperatureC: 12, feelsLikeC: 10, humidity: 60, windMps: 3, conditions: "clear sky", source: config.weatherSourceName });
  assert.match(weatherContext(result), /TrustedWeatherObservation/);
});

test("weather retries a U.S. state suffix when the provider rejects the raw city string", async () => {
  const queries = [];
  const result = await getWeather("Buffalo NY", {
    fetchImpl: async (url) => {
      queries.push(new URL(url).searchParams.get("q"));
      if (queries.length === 1) return { ok: false, status: 404, json: async () => ({ message: "city not found" }) };
      return { ok: true, json: async () => ({ name: "Buffalo", sys: { country: "US" }, main: { temp: 20 }, weather: [{ description: "clear sky" }] }) };
    },
    apiKey: "test-key",
  });
  assert.deepEqual(queries, ["Buffalo NY", "Buffalo,US"]);
  assert.equal(result.location, "Buffalo, US");
});

test("unusable provider responses never become trusted weather observations", async () => {
  for (const data of [null, {}, { name: "Buffalo", main: { temp: "" } }, { main: { temp: 2 } },
    { name: "Buffalo", weather: [{ description: "  " }] }]) {
    await assert.rejects(getWeather("Buffalo", {
      apiKey: "fixture", fetchImpl: async () => ({ ok: true, json: async () => data }),
    }), { code: "weather-unavailable", status: 502 });
  }
});

test("weather omits invalid measurements and preserves real zeros across successive lookups", async () => {
  const reports = [
    { dt: 1e30, main: { temp: "", feels_like: false, humidity: 125 }, wind: { speed: -2 }, weather: [{ description: "cloudy" }] },
    { main: { temp: 0, feels_like: 0, humidity: 0 }, wind: { speed: 0 } },
  ];
  const options = { apiKey: "fixture", fetchImpl: async () => ({ ok: true, json: async () => ({ name: "Buffalo", ...reports.shift() }) }) };
  const first = await getWeather("Buffalo", options);
  assert.equal(first.observedAt, null);
  assert.equal(first.conditions, "cloudy");
  const keys = ["temperatureC", "feelsLikeC", "humidity", "windMps"];
  for (const key of keys) assert.equal(first[key], undefined);
  assert.doesNotMatch(weatherContext(first), /temperatureC|feelsLikeC|humidity|windMps/);
  const second = await getWeather("Buffalo", options);
  for (const key of keys) assert.equal(second[key], 0);
  assert.equal(second.conditions, null);
});
