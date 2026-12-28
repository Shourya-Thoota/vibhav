// Offline evaluation only. Never print a sample or a parser error containing input.
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

import { DICTATION_LANGUAGES } from "../frontend/src/dictation-languages.js";

const accents = new Set(DICTATION_LANGUAGES.map(({ id }) => id).filter(id => id !== "auto"));
const languages = new Set([...accents].map(id => id.split("-")[0]));
const wordBreaks = new Map(["zh", "ja", "th"].map(code => [code, new Intl.Segmenter(code, { granularity: "word" })]));
const graphemes = new Intl.Segmenter("und", { granularity: "grapheme" });
function tokenize(text, language) {
  const segmenter = wordBreaks.get(language);
  const runs = [];
  const words = [];
  const punctuation = [];
  for (const token of text.normalize("NFC").toLocaleLowerCase(language === "mixed" ? "und" : language).replaceAll("’", "'")
    .match(/[\p{L}\p{M}\p{N}]+(?:'[\p{L}\p{M}\p{N}]+)*|\p{P}/gu) ?? []) {
    if (/^\p{P}$/u.test(token)) punctuation.push([words.length, token]);
    else {
      runs.push(token);
      if (!segmenter) words.push(token);
      else for (const part of segmenter.segment(token)) {
        if (part.isWordLike) words.push(part.segment);
      }
    }
  }
  return { words, punctuation, chars: Array.from(graphemes.segment(runs.join(" ")), item => item.segment) };
}

// Levenshtein distance with one row of working memory.
function edits(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + Number(a[i - 1] !== b[j - 1]));
      diagonal = above;
    }
  }
  return row[b.length];
}

function summarize(group, stats) {
  const { count, failures, wordErrors, words, charErrors, chars, punctuationMatches, marks, times, costs, costMicros } = stats;
  times.sort((a, b) => a - b);
  const percentile = p => times[Math.ceil(times.length * p) - 1] ?? null;
  return {
    group, count, failures,
    wordErrorRate: wordErrors / words,
    graphemeErrorRate: charErrors / chars,
    punctuationF1: marks ? 2 * punctuationMatches / marks : null,
    latencySamples: times.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95),
    costSamples: costs, totalCostUsdMicros: costs === count ? costMicros : null,
  };
}

export async function scoreDictation(lines) {
  const groups = new Map();
  let line = 0;
  for await (const raw of lines) {
    line++;
    if (!raw.trim()) continue;
    const invalid = () => { throw new Error("Invalid dictation sample on line " + line); };
    let sample;
    try { sample = JSON.parse(raw); } catch { invalid(); }
    const { engine, language, accent, environment, reference, transcript, latencyMs, costUsdMicros } = sample ?? {};
    if (!["device", "cloud"].includes(engine) || !(languages.has(language) || language === "mixed")
      || !(accents.has(accent) || accent === "other")
      || !["quiet", "noisy"].includes(environment)
      || ![reference, transcript].every(s => typeof s === "string" && s.length <= 2048)
      || ![latencyMs, costUsdMicros].every(n => n == null || (Number.isSafeInteger(n) && n >= 0))) invalid();
    const expected = tokenize(reference, language);
    const actual = tokenize(transcript, language);
    if (!expected.words.length) invalid();
    const group = [engine, language, accent, environment].join("/");
    if (!groups.has(group)) groups.set(group, {
      count: 0, failures: 0, wordErrors: 0, words: 0, charErrors: 0, chars: 0,
      punctuationMatches: 0, marks: 0, times: [], costs: 0, costMicros: 0,
    });
    const stats = groups.get(group);
    stats.count++;
    if (!actual.words.length) stats.failures++;
    stats.words += expected.words.length;
    stats.wordErrors += edits(expected.words, actual.words);
    stats.chars += expected.chars.length;
    stats.charErrors += edits(expected.chars, actual.chars);
    stats.marks += expected.punctuation.length + actual.punctuation.length;
    const remaining = new Map();
    for (const [position, mark] of expected.punctuation) {
      const key = position + mark;
      remaining.set(key, (remaining.get(key) ?? 0) + 1);
    }
    for (const [position, mark] of actual.punctuation) {
      const key = position + mark;
      if (remaining.get(key)) {
        stats.punctuationMatches++;
        remaining.set(key, remaining.get(key) - 1);
      }
    }
    if (latencyMs != null) stats.times.push(latencyMs);
    if (costUsdMicros != null) {
      stats.costs++;
      stats.costMicros += costUsdMicros;
      if (!Number.isSafeInteger(stats.costMicros)) invalid();
    }
  }
  if (!groups.size) throw new Error("No dictation samples supplied");
  return Array.from(groups, ([group, stats]) => summarize(group, stats));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const results = await scoreDictation(createInterface({ input: process.stdin, crlfDelay: Infinity }));
    console.log(JSON.stringify(results, null, 2));
  } catch (error) {
    console.error(/^(Invalid dictation sample on line \d+|No dictation samples supplied)$/.test(error.message)
      ? error.message : "Could not score dictation samples");
    process.exitCode = 1;
  }
}
