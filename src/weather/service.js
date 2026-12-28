import { config } from "../config.js";

const WEATHER_WORDS = /\b(?:weather|forecast|temperature|rain|snow|wind|humidity|conditions?)\b/i;
const US_STATE_CODES = new Set([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY", "DC",
]);

export function isWeatherRequest(text) {
  return WEATHER_WORDS.test(String(text ?? ""));
}

// Words after "in", "at", "for" or "near" that name no place: where the person is, or a time ("weather near me", "rain in the afternoon").
const NOT_A_PLACE = /^(?:(?:the|my|our|this|next|that)\s+)*(?:here|there|me|us|home|outside|out|current\s+location|location|area|city|town|village|neighbou?rhood|place|region|moment|minute|second|hour|noon|midnight|tonight|today|tomorrow|morning|afternoon|evening|night|weekend|week|day|days|month|year|now|celsius|fahrenheit|general|where\s+i\s+(?:am|live))$/i;

// A clock time can follow a city or precede it. Use the same boundaries for
// place extraction and forecast detection so the saved city never wins by mistake.
const WEATHER_TIME = /\b(?:(?:at|by|after|before|around|for)\s+(?:noon|midnight|(?:[01]?\d|2[0-3])(?::[0-5]\d)?(?:\s*[ap]\.?m\.?)?)|in\s+(?:an?|\d+|a\s+few)\s+(?:minutes?|hours?|days?))\b/i;
export const hasWeatherTime = (text) => WEATHER_TIME.test(text);

export function weatherLocationFromText(text) {
  const value = String(text ?? "").trim().normalize("NFC").replace(WEATHER_TIME, ",");
  // A period can be part of St. Louis, but a sentence boundary ends the query.
  const match = value.match(/\b(?:in|for|at|near)\s+((?:(?:st|ste|mt|ft)\.\s+)?\p{L}[\p{L}\p{M} '’-]{0,80}?)(?=\s+(?:today|tomorrow|tonight|later|overnight|right now|now|this (?:morning|afternoon|evening|weekend|week))\b|[?.!,。？！،，]|$)/iu);
  const place = (match?.[1] ?? "").replace(/\s+/g, " ").trim();
  return NOT_A_PLACE.test(place) ? "" : place;
}

function weatherQueryVariants(place) {
  const normalized = place.replace(/\s+/g, " ").replace(/\s*,\s*/g, ", ").trim();
  const variants = [normalized];
  const stateMatch = normalized.match(/^(.+?)(?:,?\s+)([A-Za-z]{2})$/);
  if (stateMatch && US_STATE_CODES.has(stateMatch[2].toUpperCase())) {
    variants.push(`${stateMatch[1].trim()},US`);
  }
  return [...new Set(variants.filter(Boolean))];
}

export async function getWeather(location, { fetchImpl = fetch, apiKey = config.weatherApiKey } = {}) {
  if (!apiKey || !config.weatherApiUrl) throw Object.assign(new Error("Weather is not configured yet."), { code: "weather-not-configured", status: 503 });
  const place = String(location ?? "").trim();
  if (!place) throw Object.assign(new Error("Tell me which city or location to check."), { code: "weather-location-required", status: 400 });
  let response;
  let data;
  for (const query of weatherQueryVariants(place)) {
    const params = new URLSearchParams({ q: query, appid: apiKey, units: "metric" });
    response = await fetchImpl(`${config.weatherApiUrl}?${params}`, { signal: AbortSignal.timeout(10_000) });
    data = await response.json().catch(() => ({}));
    if (response.ok || response.status !== 404) break;
  }
  if (!response?.ok) throw Object.assign(new Error(data?.message || "Weather is temporarily unavailable."), { code: "weather-unavailable", status: response?.status === 404 ? 404 : 502 });
  // Only validated observations should reach either local replies or model context.
  const city = typeof data?.name === "string" ? data.name.trim() : "";
  const country = typeof data?.sys?.country === "string" ? data.sys.country.trim() : "";
  const description = data?.weather?.[0]?.description;
  const conditions = typeof description === "string" ? description.trim() || null : null;
  const temperatureC = Number.isFinite(data?.main?.temp) ? data.main.temp : undefined;
  if (!city || (temperatureC === undefined && !conditions)) {
    throw Object.assign(new Error("Weather is temporarily unavailable."), { code: "weather-unavailable", status: 502 });
  }
  const humidity = data.main?.humidity;
  const wind = data.wind?.speed;
  const observed = Number.isFinite(data.dt) && data.dt > 0 ? new Date(data.dt * 1000) : null;
  return {
    location: country ? `${city}, ${country}` : city,
    observedAt: Number.isFinite(observed?.getTime()) ? observed.toISOString() : null,
    temperatureC,
    feelsLikeC: Number.isFinite(data.main?.feels_like) ? data.main.feels_like : undefined,
    humidity: Number.isFinite(humidity) && humidity >= 0 && humidity <= 100 ? humidity : undefined,
    windMps: Number.isFinite(wind) && wind >= 0 ? wind : undefined,
    conditions,
    source: config.weatherSourceName,
  };
}

// forecast: the question is about later than now (src/location/local-answers.js isForecastQuestion). The observation is current
// conditions only, so the model is told not to present it as a forecast.
export function weatherContext(weather, { forecast = false } = {}) {
  const use = forecast
    ? "This is a current observation, not a forecast, and no forecast is available. The user asked about later: say plainly that you only have the current conditions and cannot say what the weather will be later, then give the current conditions as current. Do not predict."
    : "Use this observation for the answer.";
  return `\n\n<TrustedWeatherObservation>\n${JSON.stringify(weather)}\n</TrustedWeatherObservation>\n${use} State the location and observation time; do not invent missing weather details.`;
}
