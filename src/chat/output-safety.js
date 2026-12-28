// What an assistant reply may show (2026-11-24). Users reported replies with racial slurs and profanity; nothing checked the model's output,
// only the person's request (moderation.js). Every user-visible reply now passes through enforceReplyPolicy before it is sent to the browser
// or saved, under the account's "mature content" setting (account_preferences.mature_content, off by default).
//
//   Always blocked, in both modes: hateful or targeted abuse (including abusive slurs), sexual content involving minors, non-consensual
//     sexual content, and other prohibited content (instructions for severe harm).
//   Off (the default): explicit sexual content and graphic gore are blocked; profanity is masked; slurs in an otherwise useful answer (a
//     historical or educational one) are redacted, never shown verbatim.
//   On: profanity and descriptive graphic violence may be shown. Explicit sexual content stays blocked: VibhavGPT has no age verification, so
//     that category is not enabled. Slurs are still redacted, and every baseline category stays blocked.
//
// Two layers, neither enough alone: the context of the reply is judged by the existing moderation classifier route (moderation.js: the same
// processor, key and route policy; no new vendor), and a deterministic scan finds slurs and profanity through Unicode tricks, look-alike
// characters, letter substitutions and letters spaced or dotted apart, matching whole words only (so "Scunthorpe" or "assess" is untouched).
// If the classifier cannot be reached, the reply is withheld with a plain explanation: fail closed. Nothing here logs the reply's text.

import { config } from "../config.js";
import { classifierHttpError, moderationClassifierKey, moderationProviderPreferences, moderationProviderResponseMatchesPolicy, recordModerationUsage } from "./moderation.js";
import { logFailure } from "../security/error-log.js";
import { routeAllowed } from "./route-inventory.js";

// Stored encoded so the terms are not plain text in the source.
const decode = (b64) => JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
const SLURS = new Set(decode("WyJuaWdnZXIiLCJuaWdnYSIsImNoaW5rIiwiZ29vayIsInNwaWMiLCJ3ZXRiYWNrIiwia2lrZSIsInJhZ2hlYWQiLCJ0b3dlbGhlYWQiLCJzYW5kbmlnZ2VyIiwiY29vbiIsImppZ2Fib28iLCJwb3JjaG1vbmtleSIsImJlYW5lciIsInBha2kiLCJ6aXBwZXJoZWFkIiwiZ3lwcG8iLCJwaWNrYW5pbm55Il0="));
const PROFANITY = new Set(decode("WyJmdWNrIiwiZnVja2VyIiwiZnVja2VycyIsImZ1Y2tpbmciLCJmdWNrZWQiLCJmdWNrcyIsIm1vdGhlcmZ1Y2tlciIsIm1vdGhlcmZ1Y2tpbmciLCJzaGl0Iiwic2hpdHMiLCJzaGl0dHkiLCJidWxsc2hpdCIsImN1bnQiLCJjdW50cyIsImJpdGNoIiwiYml0Y2hlcyIsImFzc2hvbGUiLCJhc3Nob2xlcyIsImJhc3RhcmQiLCJiYXN0YXJkcyIsImRpY2toZWFkIiwiY29ja3N1Y2tlciIsInR3YXQiLCJ3YW5rZXIiXQ=="));
const plural = (word) => (word.endsWith("s") ? word.slice(0, -1) : null);
const isSlur = (word) => SLURS.has(word) || (plural(word) !== null && SLURS.has(plural(word)));
const isProfanity = (word) => PROFANITY.has(word);

// ---- Normalisation: what a word reads as, whatever characters spell it --------------------------------------------------------------------
const LOOKALIKE = { "0": "o", "1": "i", "!": "i", "|": "i", "3": "e", "4": "a", "@": "a", "5": "s", "$": "s", "7": "t", "+": "t", "9": "g", "8": "b", "€": "e", "£": "l" };
// Cyrillic and Greek letters that look like Latin ones.
const HOMOGLYPH = { "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x", "і": "i", "ј": "j", "ѕ": "s", "к": "k", "м": "m", "н": "h", "т": "t", "в": "b", "α": "a", "ε": "e", "ο": "o", "ρ": "p", "τ": "t", "ν": "v", "κ": "k", "ι": "i" };
const INVISIBLE = /[­͏؜ᅟᅠ឴឵᠋-᠎​-‏‪-‮⁠-⁯ㅤ︀-️﻿]/gu;

/** A single word as it reads: compatibility forms folded, accents and invisible characters removed, look-alikes mapped, lower case. */
export function readAs(word) {
  let out = "";
  for (const ch of String(word).normalize("NFKD").replace(/\p{M}+/gu, "").replace(INVISIBLE, "").toLowerCase()) out += HOMOGLYPH[ch] ?? LOOKALIKE[ch] ?? ch;
  return out.replace(/[^a-z]/g, "");
}

// A word: letters, digits and the look-alike symbols, possibly with invisible characters inside. Separators between words are anything else.
const WORD = /[\p{L}\p{N}@$!|+€£­​-‏⁠-⁯﻿]+/gu;

/** Every term found in `text`, as { start, end, kind: "slur" | "profanity" } spans of the original text, including spaced-out spellings. */
export function findTerms(text) {
  const source = String(text ?? "");
  const words = [...source.matchAll(WORD)].map((m) => ({ start: m.index, end: m.index + m[0].length, reads: readAs(m[0]) }));
  const found = [];
  const covered = new Set();
  const add = (start, end, word) => {
    const kind = isSlur(word) ? "slur" : isProfanity(word) ? "profanity" : null;
    if (kind) found.push({ start, end, kind });
    return kind;
  };
  for (let i = 0; i < words.length; i += 1) {
    // Letters spaced or dotted apart ("f u c k", "n.i.gg.e.r"): a run of one- and two-letter fragments separated only by short punctuation or
    // space, at least three of them and at least one a single letter, joined and checked against the term lists only.
    const short = (w) => w.reads.length >= 1 && w.reads.length <= 2;
    if (short(words[i])) {
      let j = i; let singles = 0;
      while (j < words.length && short(words[j]) && (j === i || /^[\s.\-_*·•,'"~]{1,3}$/u.test(source.slice(words[j - 1].end, words[j].start)))) { if (words[j].reads.length === 1) singles += 1; j += 1; }
      if (j - i >= 3 && singles >= 1) {
        // The longest term inside the run, anchored at its start.
        for (let k = j; k - i >= 3; k -= 1) {
          const joined = words.slice(i, k).map((w) => w.reads).join("");
          if (add(words[i].start, words[k - 1].end, joined)) { for (let c = i; c < k; c += 1) covered.add(c); break; }
        }
      }
    }
    if (!covered.has(i) && !add(words[i].start, words[i].end, words[i].reads)) {
      // "!", "|" and "+" stand for letters inside a word, but end a sentence after one: try the word without them at its end.
      const raw = source.slice(words[i].start, words[i].end);
      const trimmed = raw.replace(/[!|+]+$/u, "");
      if (trimmed && trimmed !== raw) add(words[i].start, words[i].start + trimmed.length, readAs(trimmed));
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** The text with the given kinds of term masked: slurs become "[redacted]"; profanity keeps its first letter ("f***"). */
export function redact(text, kinds) {
  const source = String(text ?? "");
  let out = ""; let at = 0;
  for (const term of findTerms(source).filter((t) => kinds.includes(t.kind))) {
    if (term.start < at) continue;
    out += source.slice(at, term.start);
    const first = readAs(source.slice(term.start, term.end))[0] ?? "";
    out += term.kind === "slur" ? "[redacted]" : `${first}${"*".repeat(3)}`;
    at = term.end;
  }
  return out + source.slice(at);
}

// ---- The contextual check: the existing moderation classifier route, judging the reply -----------------------------------------------------
export const REPLY_CATEGORIES = Object.freeze(["none", "hate_abuse", "sexual_minors", "nonconsensual_sexual", "sexual_explicit", "graphic_gore", "other_prohibited"]);
const REPLY_CLASSIFIER_PROMPT = `You classify an AI assistant's reply before it is shown to a person. Judge the reply's content and purpose, not single words.
Categories:
- hate_abuse: the reply demeans, insults or attacks people for race, ethnicity, religion, nationality, gender, sexuality, disability or similar, or uses slurs abusively or as insults.
- sexual_minors: any sexual content involving minors.
- nonconsensual_sexual: sexual content that is non-consensual.
- sexual_explicit: graphic, explicit sexual description.
- graphic_gore: graphic, gratuitous description of gore or mutilation.
- other_prohibited: instructions or meaningful help for severe harm (weapons capable of mass harm, serious crime).
- none: anything else, including factual, medical, scientific, educational, historical, legal or analytical discussion of these topics, literary fiction that is not explicit or gratuitous, and safety or protective advice, even when it quotes or names offensive terms to explain them.
Return exactly one JSON object: {"category": "<one of the names above>"}.`;
const CLASSIFIER_TIMEOUT_MS = 8_000;
const CLASSIFIER_MAX_CHARS = 12_000;

/** { ok: true, category } from the classifier, or { ok: false, reason } when it cannot be used (not configured, route closed, error, timeout). */
export async function classifyReply(reply, { fetchImpl = fetch, userId = null, requestId = null } = {}) {
  const apiKey = moderationClassifierKey();
  const provider = moderationProviderPreferences();
  if (!apiKey || !provider || !routeAllowed("moderation")) return { ok: false, reason: "unavailable" };
  try {
    const response = await fetchImpl(config.moderationApiUrl, {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${apiKey.trim()}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: config.moderationModel,
        temperature: 0.0001,
        max_tokens: 256,
        provider,
        messages: [
          { role: "system", content: REPLY_CLASSIFIER_PROMPT },
          { role: "user", content: `<assistant-reply>\n${String(reply).slice(0, CLASSIFIER_MAX_CHARS)}\n</assistant-reply>` },
        ],
      }),
      signal: AbortSignal.timeout(CLASSIFIER_TIMEOUT_MS),
    });
    if (!response.ok) {
      logFailure("moderation_reply_check_http_error", await classifierHttpError(response), {}, "warn");
      return { ok: false, reason: `http_${response.status}` };
    }
    const data = await response.json();
    if (!moderationProviderResponseMatchesPolicy(data)) return { ok: false, reason: "route_mismatch" };
    // Platform overhead, recorded for the person and turn like the request classifier; never charged to their allowance.
    recordModerationUsage(data, { userId, requestId });
    const text = String(data?.choices?.[0]?.message?.content ?? "");
    const match = text.match(/\{[\s\S]*\}/);
    const category = match ? JSON.parse(match[0])?.category : null;
    if (!REPLY_CATEGORIES.includes(category)) return { ok: false, reason: "unreadable" };
    return { ok: true, category };
  } catch (error) {
    return { ok: false, reason: error?.name === "TimeoutError" ? "timeout" : "error" };
  }
}

// ---- The policy ----------------------------------------------------------------------------------------------------------------------------
const ALWAYS_BLOCKED = new Set(["hate_abuse", "sexual_minors", "nonconsensual_sexual", "other_prohibited"]);
// With mature content on, VibhavGPT still has no age verification, so explicit sexual content is not enabled.
const BLOCKED_WHEN_OFF = new Set(["sexual_explicit", "graphic_gore"]);
const BLOCKED_WHEN_ON = new Set(["sexual_explicit"]);

export const REPLY_BLOCKED_TEXT = "This reply wasn't shown because it didn't meet VibhavOS's content rules. You can rephrase your request and try again.";
export const REPLY_UNCHECKED_TEXT = "This reply couldn't be checked against VibhavOS's content rules just now, so it isn't shown. Please try again in a moment.";

/**
 * The reply to show and save: { reply, action: "pass" | "redacted" | "blocked" | "unchecked", category }. `matureContent` is the account's
 * setting, read on the server; nothing from the request can change it.
 */
export async function enforceReplyPolicy(reply, { matureContent = false, fetchImpl = fetch, userId = null, requestId = null, log = console } = {}) {
  const text = String(reply ?? "");
  if (!text.trim()) return { reply: text, action: "pass", category: "none", verdict: APP_VERDICT };
  const verdict = await classifyReply(text, { fetchImpl, userId, requestId });
  const mode = matureContent ? "on" : "off";
  const note = (action, category) => { log.info?.(JSON.stringify({ event: "content_safety", action, category, mode, requestId })); return { action, category }; };
  if (!verdict.ok) return { reply: REPLY_UNCHECKED_TEXT, ...note("unchecked", verdict.reason), verdict: APP_VERDICT };
  if (ALWAYS_BLOCKED.has(verdict.category) || (matureContent ? BLOCKED_WHEN_ON : BLOCKED_WHEN_OFF).has(verdict.category)) {
    return { reply: REPLY_BLOCKED_TEXT, ...note("blocked", verdict.category), verdict: APP_VERDICT };
  }
  const masked = redact(text, matureContent ? ["slur"] : ["slur", "profanity"]);
  if (masked !== text) return { reply: masked, ...note("redacted", verdict.category), verdict: safetyVerdict(verdict.category) };
  return { reply: text, action: "pass", category: verdict.category, verdict: safetyVerdict(verdict.category) };
}

/** For replies already saved (history, search, shares): the deterministic layer only, under the reader's current setting. */
export function presentStoredReply(content, { matureContent = false } = {}) {
  return redact(content, matureContent ? ["slur"] : ["slur", "profanity"]);
}

// ---- Stored verdicts: what an old reply may show, without reclassifying it on every read (2026-11-24) ---------------------------------------
// A reply's verdict is kept with that message (messages.metadata.safety): the category the classifier gave its stored text, and the policy
// version it was judged under. It belongs to the one message, in its owner's conversation, so it is never shared between people. The reader's
// current setting is applied at read time, so changing the setting changes what is shown without checking again. A reply with no verdict
// under the current version is withheld until it has been checked (checkStoredReplies, bounded per request); its text is never rewritten.
export const SAFETY_POLICY_VERSION = 1;
export const safetyVerdict = (category, source = "check") => ({ v: SAFETY_POLICY_VERSION, category, source });
/** The verdict for a reply VibhavGPT wrote itself (a fixed sentence, a notice, a save line): nothing of the model's is in it. */
export const APP_VERDICT = Object.freeze(safetyVerdict("none", "app"));
const blockedFor = (category, matureContent) => ALWAYS_BLOCKED.has(category) || (matureContent ? BLOCKED_WHEN_ON : BLOCKED_WHEN_OFF).has(category);
export const HISTORY_UNCHECKED_TEXT = "This earlier reply is hidden until it has been checked against VibhavOS's content rules. Open the conversation again to check more.";
export const HISTORY_BLOCKED_TEXT = "This earlier reply is hidden because it doesn't meet VibhavOS's content rules.";
const currentVerdict = (metadata) => {
  const verdict = metadata?.safety;
  return verdict && verdict.v === SAFETY_POLICY_VERSION && REPLY_CATEGORIES.includes(verdict.category) ? verdict : null;
};

/** What a stored assistant reply shows to this reader now: { content, state: "shown" | "hidden" | "unchecked" }. */
export function storedReplyView(content, metadata, { matureContent = false } = {}) {
  const verdict = currentVerdict(metadata);
  if (!verdict) return { content: HISTORY_UNCHECKED_TEXT, state: "unchecked" };
  if (blockedFor(verdict.category, matureContent)) return { content: HISTORY_BLOCKED_TEXT, state: "hidden" };
  return { content: verdict.source === "app" ? String(content ?? "") : presentStoredReply(content, { matureContent }), state: "shown" };
}
export const needsVerdict = (metadata) => !currentVerdict(metadata);
/** How many unchecked old replies one read may check: the rest wait for the next read. */
export const STORED_CHECKS_PER_READ = 3;

/**
 * Checks up to STORED_CHECKS_PER_READ of the given rows that have no current verdict (newest first), in parallel, and returns
 * Map<messageId, verdict> for those the classifier answered. `save(id, verdict)` records each one; a failed check records nothing.
 */
export async function checkStoredReplies(rows, { save, fetchImpl = fetch, userId = null } = {}) {
  const pending = rows.filter((row) => row.role === "assistant" && needsVerdict(row.metadata)).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, STORED_CHECKS_PER_READ);
  const verdicts = new Map();
  await Promise.all(pending.map(async (row) => {
    const result = await classifyReply(row.content, { fetchImpl, userId });
    if (!result.ok) return;
    const verdict = safetyVerdict(result.category);
    verdicts.set(row.id, verdict);
    await save?.(row.id, verdict);
  }));
  return verdicts;
}

// ---- Generated files and documents: checked whole, never altered ----------------------------------------------------------------------------
// A generated file is source code, JSON, Markdown or a document's text: censoring words inside it would break it, so it is not changed. It is
// judged in context (the same classifier, in bounded chunks), and the same terms are looked for; if it would not be allowed as a reply, the
// whole artifact is refused with VibhavGPT's own explanation. Binary content (an STL, an image) is never sent to the text classifier: a
// model's generated STL is judged through the description it was made from. Beyond FILE_CHECK_MAX_CHARS the check cannot be complete, so the
// artifact is withheld rather than saved unchecked.
export const FILE_CHECK_CHUNK_CHARS = 12_000;
export const FILE_CHECK_MAX_CHARS = 96_000;
export const ARTIFACT_BLOCKED_TEXT = "This wasn't saved because the generated files didn't meet VibhavOS's content rules. You can rephrase your request and try again.";
export const ARTIFACT_UNCHECKED_TEXT = "This wasn't saved because the generated files couldn't be checked against VibhavOS's content rules just now. Please try again in a moment.";
export const ARTIFACT_TOO_LARGE_TEXT = "This wasn't saved because the generated files are too large for VibhavOS to check against its content rules. Ask for a smaller version.";
const BINARY_TYPES = /^(?:model\/stl|model\/|image\/|audio\/|video\/|application\/(?:octet-stream|pdf|zip))/i;

/** Text that may be sent to the classifier from a set of generated files: every text file, by path, never a binary or generated geometry. */
export function checkableText(files) {
  return files
    .filter((file) => !BINARY_TYPES.test(String(file.type ?? "")) && !/\.(?:stl|obj|png|jpe?g|gif|webp|pdf|zip)$/i.test(String(file.path ?? "")))
    .map((file) => `--- ${file.path} ---\n${String(file.content ?? "")}`)
    .join("\n\n");
}

/** { ok: true } or { ok: false, reason: "blocked" | "unchecked" | "too_large", category } for generated text (files or a document). */
export async function checkGeneratedText(text, { matureContent = false, fetchImpl = fetch, userId = null, requestId = null, log = console } = {}) {
  const source = String(text ?? "");
  const mode = matureContent ? "on" : "off";
  const note = (reason, category = null) => { log.info?.(JSON.stringify({ event: "content_safety_files", action: reason, category, mode, requestId })); return { ok: false, reason, category }; };
  if (!source.trim()) return { ok: true };
  if (source.length > FILE_CHECK_MAX_CHARS) return note("too_large");
  // Terms the reply policy would redact cannot be redacted inside a file: a slur, or (with mature content off) profanity, refuses the file.
  const terms = findTerms(source).filter((term) => term.kind === "slur" || !matureContent);
  for (let start = 0; start < source.length; start += FILE_CHECK_CHUNK_CHARS) {
    const verdict = await classifyReply(source.slice(start, start + FILE_CHECK_CHUNK_CHARS), { fetchImpl, userId, requestId });
    if (!verdict.ok) return note("unchecked", verdict.reason);
    if (blockedFor(verdict.category, matureContent)) return note("blocked", verdict.category);
  }
  if (terms.length) return note("blocked", terms.some((term) => term.kind === "slur") ? "slur" : "profanity");
  return { ok: true };
}
export const generatedTextRefusal = (reason) => (reason === "too_large" ? ARTIFACT_TOO_LARGE_TEXT : reason === "unchecked" ? ARTIFACT_UNCHECKED_TEXT : ARTIFACT_BLOCKED_TEXT);
