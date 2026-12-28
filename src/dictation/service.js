// Cloud dictation (Batch 3B #30). Off unless the owner turns it on.
//
// The composer's dictation uses the browser's or phone's own recognizer by default (frontend/src/dictation.js). That recognizer belongs
// to the browser or phone maker and is not guaranteed to run locally (some send audio to the maker's own speech service), but VibhavGPT
// never receives audio on that path. This module is the optional cloud path for better accuracy on accents, Telugu and mixed speech:
// a short clip is sent here, measured, forwarded once to the transcription provider, and the text comes back. It is dormant until BOTH
// DICTATION_CLOUD=groq and GROQ_API_KEY are set on the server, so merging this changes nothing and costs nothing.
//
// Safeguards, all enforced here as well as in the client:
//   - consent: every request must carry x-dictation-consent: granted, which the client sends only after the person agreed;
//   - length: the clip's real length is read from the audio container (duration.js) and must be at most MAX_CLIP_SECONDS; a clip
//     whose length cannot be read, or whose size is implausible for its length, is refused before anything is sent;
//   - size: at most MAX_CLIP_BYTES;
//   - cost: per person per day at most DAILY_CLIP_LIMIT clips and DAILY_SECONDS_LIMIT seconds (each clip counted as at least the
//     provider's 10 s minimum), kept in the database (dictation_usage, migration 0060) so a restart or a second server cannot reset
//     it; and at most RATE_PER_MINUTE clips a minute. Worst case 30 minutes a day: at $0.04 per audio hour, 2 cents per person per day;
//   - privacy: audio is held in memory for the one request and never written, logged or stored. Only counts are stored.

import { DICTATION_LANGUAGES } from "../../frontend/src/dictation-languages.js";
import { sql } from "drizzle-orm";
import { audioDurationSeconds } from "./duration.js";

export const DICTATION_MODEL = "whisper-large-v3-turbo";
export const DICTATION_ENDPOINT = "https://api.groq.com/openai/v1/audio/transcriptions";
export const MAX_CLIP_SECONDS = 60;
export const MAX_CLIP_BYTES = 2 * 1024 * 1024;
export const DAILY_CLIP_LIMIT = 30;
export const DAILY_SECONDS_LIMIT = 30 * 60;
// The provider bills each request as at least 10 seconds, so a clip is counted as at least that against the daily seconds.
export const MIN_BILLED_SECONDS = 10;
export const RATE_PER_MINUTE = 6;
// Above this, the bytes cannot be the stated length of speech (Opus tops out at 510 kbps; MediaRecorder here records at 32 kbps), so the
// stated length is not believed. WAV is exempt: its length comes from its size.
export const MAX_COMPRESSED_BITS_PER_SECOND = 512_000;
// Only containers whose real length duration.js can read. MediaRecorder produces WebM, Ogg or MP4.
export const AUDIO_TYPES = Object.freeze(["audio/webm", "audio/ogg", "audio/mp4", "audio/wav", "audio/x-wav"]);

// Product names and terms a general model mishears, given to the provider as spelling context (not as words to insert).
export const DICTATION_VOCABULARY = "VibhavOS, VibhavGPT, Lumen, Nova, Nebula, Vulcan, Zenith, Tecton, Study, Telugu, JavaScript, TypeScript, React, Python, API, JSON, GitHub.";

// The languages offered. "auto" lets the model detect the language, which suits speech that mixes Telugu and English.
const LANGUAGE_CODES = new Map(DICTATION_LANGUAGES.map(({ id }) => {
  if (id === "auto") return [id, null];
  // The device locale uses Filipino. Whisper labels this language Tagalog.
  return [id, id === "fil-PH" ? "tl" : id.split("-")[0]];
}));

export function dictationCloudEnabled(env = process.env) {
  return env.DICTATION_CLOUD === "groq" && Boolean(env.GROQ_API_KEY);
}

export function providerLanguage(language) {
  return LANGUAGE_CODES.get(language) ?? null;
}

export function baseAudioType(mime = "") {
  return String(mime).split(";")[0].trim().toLowerCase();
}

/** The clip's real length in seconds, read from the audio itself. Throws a DictationError for a clip that must not be sent. */
export function measureClip(audio, mime) {
  const type = baseAudioType(mime);
  if (!AUDIO_TYPES.includes(type)) throw new DictationError(415, "That recording format isn't supported.");
  if (!audio?.length) throw new DictationError(400, "The recording was empty.");
  if (audio.length > MAX_CLIP_BYTES) throw new DictationError(413, `A dictation can be up to ${MAX_CLIP_SECONDS} seconds.`);
  const seconds = audioDurationSeconds(audio, type);
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) throw new DictationError(422, "The recording's length couldn't be read. Record it again.");
  if (seconds > MAX_CLIP_SECONDS + 0.5) throw new DictationError(413, `A dictation can be up to ${MAX_CLIP_SECONDS} seconds.`);
  const compressed = type !== "audio/wav" && type !== "audio/x-wav";
  if (compressed && (audio.length * 8) / Math.max(seconds, 0.25) > MAX_COMPRESSED_BITS_PER_SECOND) {
    throw new DictationError(422, "The recording's length couldn't be read. Record it again.");
  }
  return seconds;
}

/** Seconds counted against the daily allowance for a clip: its length rounded up, and at least the provider's minimum. */
export function billedSeconds(seconds) {
  return Math.max(MIN_BILLED_SECONDS, Math.ceil(seconds));
}

function dayOf(time) {
  return new Date(time).toISOString().slice(0, 10);
}

// Clips in the last minute, per person, in memory: a burst guard only. The daily allowance is the persistent one.
function createMinuteWindow(perMinute, now) {
  const recent = new Map();
  return {
    allow(userId) {
      const time = now();
      const kept = (recent.get(userId) ?? []).filter((at) => time - at < 60_000);
      if (kept.length >= perMinute) { recent.set(userId, kept); return false; }
      kept.push(time);
      recent.set(userId, kept);
      return true;
    },
  };
}

/**
 * Per-person counters for the day and the minute, in memory. For tests and local runs only: a restart resets the day, so the server
 * uses createPersistentDictationBudget.
 */
export function createDictationBudget({ daily = DAILY_CLIP_LIMIT, dailySeconds = DAILY_SECONDS_LIMIT, perMinute = RATE_PER_MINUTE, now = () => Date.now() } = {}) {
  const people = new Map();
  const minute = createMinuteWindow(perMinute, now);
  return {
    async take(userId, seconds = 0) {
      const day = dayOf(now());
      const billed = billedSeconds(seconds);
      let entry = people.get(userId);
      if (!entry || entry.day !== day) entry = { day, count: 0, seconds: 0 };
      if (entry.count >= daily || entry.seconds + billed > dailySeconds) return { ok: false, reason: "daily" };
      if (!minute.allow(userId)) return { ok: false, reason: "minute" };
      entry.count += 1;
      entry.seconds += billed;
      people.set(userId, entry);
      return { ok: true, remaining: daily - entry.count, remainingSeconds: dailySeconds - entry.seconds };
    },
  };
}

/**
 * The daily allowance in the database (dictation_usage: one row per person per UTC day). Claimed in one statement: the row is created
 * or incremented only if the clip still fits, so concurrent requests from one person, on one server or several, can never pass the limit
 * together. The per-minute burst guard stays in memory.
 */
export function createPersistentDictationBudget({ database, daily = DAILY_CLIP_LIMIT, dailySeconds = DAILY_SECONDS_LIMIT, perMinute = RATE_PER_MINUTE, now = () => Date.now() } = {}) {
  const minute = createMinuteWindow(perMinute, now);
  return {
    async take(userId, seconds = 0) {
      const billed = billedSeconds(seconds);
      if (billed > dailySeconds) return { ok: false, reason: "daily" };
      if (!minute.allow(userId)) return { ok: false, reason: "minute" };
      const result = await database.execute(sql`
        INSERT INTO "dictation_usage" ("user_id", "day", "clips", "seconds")
        VALUES (${userId}, ${dayOf(now())}::date, 1, ${billed})
        ON CONFLICT ("user_id", "day") DO UPDATE
          SET "clips" = "dictation_usage"."clips" + 1, "seconds" = "dictation_usage"."seconds" + EXCLUDED."seconds", "updated_at" = now()
          WHERE "dictation_usage"."clips" < ${daily} AND "dictation_usage"."seconds" + EXCLUDED."seconds" <= ${dailySeconds}
        RETURNING "clips", "seconds"`);
      const row = (result.rows ?? result)[0];
      if (!row) return { ok: false, reason: "daily" };
      return { ok: true, remaining: daily - Number(row.clips), remainingSeconds: dailySeconds - Number(row.seconds) };
    },
  };
}

export class DictationError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Sends one clip to the provider and returns its text. Vendor names never reach the person: errors are rewritten. */
export async function transcribeClip({ audio, mime, language, env = process.env, fetchImpl = fetch, signal }) {
  if (!dictationCloudEnabled(env)) throw new DictationError(404, "Cloud dictation isn't available.");
  measureClip(audio, mime); // never sends a clip that has not been measured, whoever calls this
  const type = baseAudioType(mime);
  const form = new FormData();
  const extension = type.split("/")[1].replace("x-", "").replace("mpeg", "mp3");
  form.append("file", new Blob([audio], { type }), `dictation.${extension}`);
  form.append("model", DICTATION_MODEL);
  form.append("response_format", "json");
  form.append("temperature", "0");
  form.append("prompt", DICTATION_VOCABULARY);
  const code = providerLanguage(language);
  if (code) form.append("language", code);
  let response;
  try {
    response = await fetchImpl(DICTATION_ENDPOINT, { method: "POST", headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` }, body: form, signal });
  } catch (error) {
    if (error?.name === "AbortError") throw new DictationError(499, "The dictation was cancelled.");
    throw new DictationError(502, "The speech service couldn't be reached. Try again.");
  }
  if (response.status === 429) throw new DictationError(503, "The speech service is busy. Try again in a moment.");
  if (!response.ok) throw new DictationError(502, "The speech service couldn't transcribe that. Try again.");
  const body = await response.json().catch(() => ({}));
  return String(body.text ?? "").trim();
}
