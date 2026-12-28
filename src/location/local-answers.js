import { hasWeatherTime, weatherLocationFromText } from "../weather/service.js";
import { placeForStored } from "./lookup.js";

// Questions the saved location (Settings > Location) answers: the weather and the local time "here", with no other place named.
//
// - A protected conversation (Vulcan, or a third-party model) never receives the location. There such a question is answered on
//   VibhavGPT's servers by answerLocally, and no model is called. The stored reply is marked (localAnswer) and is replaced by
//   LOCAL_ANSWER_HISTORY whenever the conversation is given to a model later, so the place never reaches one through history.
// - In any other conversation the model already has the location line (./context.js). There the saved place only fills in what the
//   question leaves out: the city for the weather lookup, and the local time computed here rather than by the model.
// - A place named in the message always wins ("weather in Paris"). "Don't use my location" in a message turns it off for that message,
//   and the Settings switch turns it off everywhere.
// - Nothing here logs. The weather service is sent the city and country code, never a position.

const LEAD = String.raw`^(?:(?:hey|hi|hello|ok(?:ay)?|so|and|also|please|quick question|sorry)[,!:.\s]+)*(?:(?:can|could|would)\s+you\s+(?:tell|give)\s+me\s+|do\s+you\s+know\s+|tell\s+me\s+)?`;
const TIME_CORE = String.raw`(?:what(?:'s|s|\s+is)?\s+(?:the\s+)?(?:current\s+|local\s+|exact\s+)?time(?:\s+is\s+it)?|what\s+time\s+is\s+it|what(?:'s|s|\s+is)\s+my\s+(?:current\s+)?(?:local\s+)?time|(?:my\s+|the\s+)?(?:current\s+)?local\s+time|current\s+time|what(?:'s|s|\s+is)\s+(?:the\s+|today'?s\s+)?(?:current\s+)?date(?:\s+today)?|what\s+day\s+is\s+(?:it|today))`;
const TIME_TAIL = String.raw`(?:\s+(?:is\s+it|now|right\s+now|today|here|please|for\s+me|where\s+i\s+am|where\s+i\s+live|(?:in|at|for|near)\s+[\p{L} .,'-]{1,60}))*\s*[?.!]*$`;
const LOCAL_TIME_QUESTION = new RegExp(LEAD + TIME_CORE + TIME_TAIL, "iu");

const WEATHER_TERMS = /\b(?:weather|forecast|temperature|rain(?:ing|y)?|snow(?:ing|y)?|windy?|humid(?:ity)?|sunny|cloudy|umbrella)\b/i;
const WEATHER_NOUNS = /\b(?:weather|forecast|temperature)\b/i;
const ASKING = /^(?:(?:hey|hi|hello|ok(?:ay)?|so|and|also|please|quick question)[,!:.\s]+)*(?:what|what's|whats|how|how's|hows|is|will|does|do|should|are|any|tell|give|check|show|get|current|today|today's|local|weather|forecast|temperature)\b/i;
// Asking about weather as a subject, or for writing about it, is not asking for today's conditions.
const NOT_CONDITIONS = /\b(?:poem|story|song|essay|haiku|lyrics|code|function|explain|define|definition|meaning|translate|write|summari[sz]e|forecasting|climate|history)\b|\b(?:how|why)\s+(?:does|do|is|are)\b.*\b(?:work|works|form|forms|happen|caused?)\b/i;

// The weather service reports current conditions only. A question about later ("will it rain tomorrow?", "the forecast for the weekend",
// "is it going to snow tonight?") cannot be answered from them, so it is told apart and answered as such, never as if now were later.
const FORECAST = /\b(?:forecast|tomorrow|tonight|later|overnight|weekend|next\s+(?:week|few\s+(?:hours|days)|\d+\s+(?:hours|days))|this\s+(?:afternoon|evening|week|weekend)|on\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:will|going\s+to|gonna)\s+(?:it\s+|there\s+)?(?:be\s+)?(?:rain|snow|storm|hail|sunny|cloudy|windy|hot|cold|warm|freez|nice|clear|wet|dry))/i;

const asksForForecast = (text) => FORECAST.test(text) || hasWeatherTime(text);

const OPT_OUT = /\b(?:don'?t|do\s+not|without|never|stop)\s+(?:use|using|share|sharing|look(?:ing)?\s+at|check(?:ing)?)\s+my\s+(?:saved\s+|current\s+)?location\b/i;

/** "What time is it?", "what's my local time", "what's today's date": a question about the current time or date and nothing else. */
export function isLocalTimeQuestion(text) {
  const value = String(text ?? "").trim();
  return value.length > 0 && value.length <= 120 && LOCAL_TIME_QUESTION.test(value);
}

/** A question about the current weather ("is it going to rain?", "weather in Paris"), not a request to write or explain something about weather. */
export function isWeatherQuestion(text) {
  const value = String(text ?? "").trim();
  if (!value || value.length > 160 || !WEATHER_TERMS.test(value) || NOT_CONDITIONS.test(value)) return false;
  return ASKING.test(value) || (/^(?:rain|snow|wind)\b/i.test(value) && hasWeatherTime(value)) || (WEATHER_NOUNS.test(value) && value.split(/\s+/).length <= 8);
}

// "Tonight" and "this evening" are later only until the evening starts. Asked once it is evening at the saved place (from 6 p.m. until
// 4 a.m. there), they mean now, and the current conditions answer them. A question that also asks about something still to come
// ("will it rain tonight?", "tonight and tomorrow") stays a forecast.
const EVENING = /\b(?:tonight|this\s+evening)\b/i;
const EVENING_ALL = /\b(?:tonight|this\s+evening)\b/gi;
const EVENING_STARTS = 18;
const NIGHT_ENDS = 4;

function localHour(location, now) {
  if (!location?.timezone) return null;
  const hour = zoned(location.timezone, now, { hour: "numeric", hourCycle: "h23" });
  return hour === null ? null : Number(hour);
}

/** A weather question about this evening or tonight, asked when it is already evening at the saved place. */
export function isEveningNowQuestion(text, location, now = new Date()) {
  const value = String(text ?? "");
  if (!isWeatherQuestion(value) || !EVENING.test(value) || asksForForecast(value.replace(EVENING_ALL, " "))) return false;
  const hour = localHour(location, now);
  return hour !== null && (hour >= EVENING_STARTS || hour < NIGHT_ENDS);
}

/** A weather question about later than now, which current conditions cannot answer. With the saved place, "tonight" asked in the
 *  evening there is about now (isEveningNowQuestion). */
export function isForecastQuestion(text, { location = null, now = new Date() } = {}) {
  return isWeatherQuestion(text) && asksForForecast(String(text ?? "")) && !(location && isEveningNowQuestion(text, location, now));
}

/** The message asks that the saved location not be used for it. */
export const locationOptOut = (text) => OPT_OUT.test(String(text ?? ""));

/** "weather", "evening", "forecast" or "time" when the saved place, and only it, can answer the message; otherwise null. "evening" is
 *  a question about tonight asked when it is already evening there. */
export function savedLocationQuestion(text, { location = null, now = new Date() } = {}) {
  if (locationOptOut(text) || weatherLocationFromText(text)) return null;
  if (isWeatherQuestion(text)) {
    if (location && isEveningNowQuestion(text, location, now)) return "evening";
    return isForecastQuestion(text) ? "forecast" : "weather";
  }
  if (isLocalTimeQuestion(text)) return "time";
  return null;
}

/** A stored location (mode, city, region, country, timezone) that is on, or null. */
export const activeLocation = (location) => (location && location.mode !== "off" && location.city ? location : null);

/** What the weather service is asked for: the listed place's city and country code, or the city alone if it is no longer listed. */
export function weatherQueryFor(location) {
  const place = placeForStored(location ?? {});
  return place?.countryCode ? `${place.name},${place.countryCode}` : String(location?.city ?? "");
}

const placeLabel = (location) => [...new Set([location.city, location.region, location.country].filter(Boolean))].join(", ");

function zoned(timezone, date, options) {
  try { return new Intl.DateTimeFormat("en-US", { timeZone: timezone, ...options }).format(date); } catch { return null; }
}

/** The time at the saved place, worked out here (with daylight saving) rather than left to a model. Null without a usable timezone. */
export function localTimeAt(location, now = new Date()) {
  if (!location?.timezone) return null;
  const time = zoned(location.timezone, now, { hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  const date = zoned(location.timezone, now, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  return time && date ? { timezone: location.timezone, time, date } : null;
}

/** Trusted context for a model that already has the location line: the current local time there. */
export function localTimeContext(location, now = new Date()) {
  const local = localTimeAt(location, now);
  return local
    ? `\n\n<CurrentLocalTime>${JSON.stringify(local)}</CurrentLocalTime>\nThis is the current time at the user's saved location, computed by the server. Use it for questions about their local time or date.`
    : "";
}

const NOTE = "From the location saved in Settings.";
const round = (value) => Math.round(Number(value));
const fahrenheit = (celsius) => round((Number(celsius) * 9) / 5 + 32);
const known = Number.isFinite;

export function localTimeReply(location, now = new Date()) {
  const local = localTimeAt(location, now);
  if (!local) return `I couldn't work out the local time for your saved location. ${NOTE}`;
  return `It's ${local.time} on ${local.date} in ${placeLabel(location)}.\n\n${NOTE}`;
}

export function localWeatherReply(location, weather) {
  const where = placeLabel(location);
  const parts = [];
  if (known(weather?.temperatureC)) parts.push(`${round(weather.temperatureC)}°C (${fahrenheit(weather.temperatureC)}°F)`);
  if (weather?.conditions) parts.push(String(weather.conditions));
  const details = [];
  if (known(weather?.feelsLikeC)) details.push(`feels like ${round(weather.feelsLikeC)}°C (${fahrenheit(weather.feelsLikeC)}°F)`);
  if (known(weather?.humidity)) details.push(`humidity ${round(weather.humidity)}%`);
  if (known(weather?.windMps)) details.push(`wind ${round(weather.windMps * 3.6)} km/h`);
  const observed = location.timezone && weather?.observedAt ? zoned(location.timezone, new Date(weather.observedAt), { hour: "numeric", minute: "2-digit", timeZoneName: "short" }) : null;
  const lines = [`Right now in ${where}: ${parts.length ? parts.join(", ") : "no current conditions were reported"}.`];
  if (details.length) lines.push(`${details[0][0].toUpperCase()}${details.join(", ").slice(1)}.`);
  return `${lines.join(" ")}\n\n${observed ? `Observed at ${observed}. ` : ""}${NOTE}`;
}

// A forecast question: said plainly that there is no forecast here, then the current conditions, labelled as now.
export const NO_FORECAST = "I can't see a forecast for your saved location, only the current conditions, so I can't say what it will be like later.";
// A question about tonight, asked in the evening there: the current conditions are the answer, and the reply says why.
export const EVENING_NOW = "It's already evening there, so here's the weather now.";
export const LOCAL_WEATHER_UNAVAILABLE = `I couldn't get the weather for your saved location right now. Please try again in a moment. ${NOTE}`;

/** What a model is shown in place of a locally answered reply, whenever the conversation is sent to one later. */
export const LOCAL_ANSWER_HISTORY = "[This reply was answered privately on VibhavOS's servers from the user's saved location. Its details are not shared here.]";

/** The reply to a saved-location question, made without any model. The weather lookup is passed in so tests and the route share it. */
export async function answerLocally(kind, location, { getWeather, now = new Date() } = {}) {
  if (kind === "time") return { reply: localTimeReply(location, now), weather: false };
  const lead = kind === "forecast" ? `${NO_FORECAST} ` : kind === "evening" ? `${EVENING_NOW} ` : "";
  try {
    return { reply: `${lead}${localWeatherReply(location, await getWeather(weatherQueryFor(location)))}`, weather: true };
  } catch {
    return { reply: kind === "forecast" ? `${NO_FORECAST}\n\n${NOTE}` : LOCAL_WEATHER_UNAVAILABLE, weather: false };
  }
}
