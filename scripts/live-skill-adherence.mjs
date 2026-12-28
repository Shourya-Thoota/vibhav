// Live check of automatic Skills, run once by hand with explicit approval. Never reads production dotenv or Railway, never prints the
// key, and spends at most MAX_CALLS short calls.
//
// Setup (owner, once):
//   mkdir -p ~/.vibhavgpt-live && chmod 700 ~/.vibhavgpt-live
//   printf '%s' '<a key with a small spend limit, not the production key>' > ~/.vibhavgpt-live/inference.key && chmod 600 ~/.vibhavgpt-live/inference.key
// Run:
//   LIVE_MODELS="<chat model id>,<another>" LIVE_INTENT_MODEL="<small model id>" node scripts/live-skill-adherence.mjs
//   (LIVE_BASE_URL defaults to the router, https://openrouter.ai/api/v1; it must be https.)
//
// What it checks, with the app's own code: the classifier prompt and reader (skills/intent.js) choose the science skill for a question
// that shares no words with it and choose nothing for unrelated messages; then, for each chat model, the skill block the chat sends
// (skills/selection.js) makes the answer follow the skill: four named sections, one A–D multiple-choice question, the exact closing line.
import { checkScienceReply } from "./skill-format.mjs";
import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
const { describeCandidates, skillIntentMessages, parseSkillIntent } = await import("../src/skills/intent.js");
const { selectSkills, skillsPromptBlock } = await import("../src/skills/selection.js");

const MAX_CALLS = 24;
const base = process.env.LIVE_BASE_URL || "https://openrouter.ai/api/v1";
if (!/^https:\/\//.test(base)) throw Error("LIVE_BASE_URL must be https");
const models = String(process.env.LIVE_MODELS || "").split(",").map((m) => m.trim()).filter(Boolean);
const intentModel = String(process.env.LIVE_INTENT_MODEL || "").trim();
if (!models.length || !intentModel) throw Error("Set LIVE_MODELS and LIVE_INTENT_MODEL");

const file = await open(join(homedir(), ".vibhavgpt-live", "inference.key"), constants.O_RDONLY | constants.O_NOFOLLOW);
let key;
try {
  const stat = await file.stat();
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size > 512) throw Error("Unsafe key file: it must be yours and chmod 600");
  key = (await file.readFile("utf8")).trim();
  if (!/^[!-~]{12,256}$/.test(key)) throw Error("Invalid key format");
} finally { await file.close(); }

let calls = 0;
let tokens = 0;
async function chat(model, messages, maxTokens, extra = {}) {
  if (++calls > MAX_CALLS) throw Error("Call budget reached");
  const response = await fetch(`${base}/chat/completions`, {
    method: "POST", redirect: "error",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages, max_tokens: maxTokens, ...extra }),
  });
  if (!response.ok) return { error: `HTTP ${response.status}` };
  const data = await response.json();
  tokens += (data.usage?.prompt_tokens ?? 0) + (data.usage?.completion_tokens ?? 0);
  return { content: String(data.choices?.[0]?.message?.content ?? ""), cost: data.usage?.cost ?? null };
}

const SCIENCE = { id: "science", name: "science-explainer", description: "Explains scientific concepts clearly for a curious learner", enabled: true, settings: {}, source: "manual", resources: [],
  triggers: ["explain the science"],
  instructions: "Use for any question about why or how something in nature or the body happens. Answer in exactly four sections with these headings: Short answer, How it works, An everyday example, Check yourself. In Check yourself, ask one multiple-choice question with options A, B, C and D, and do not give the answer. End with exactly this line: Stay curious." };
const OTHERS = [
  { id: "recipes", name: "Recipe formatter", description: "Format cooking recipes", instructions: "List ingredients, then numbered steps.", triggers: ["recipe"], enabled: true, settings: {}, resources: [] },
  { id: "email", name: "Polite email", description: "Write short polite emails", instructions: "Greeting, one short paragraph, sign-off.", triggers: ["email"], enabled: true, settings: {}, resources: [] },
];
const results = [];
const record = (name, pass, detail = "") => { results.push({ name, pass }); console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };

let scienceMatch = [];
// 1. The classifier, as the app asks it.
for (const [message, expected] of [["Why do we get goosebumps?", ["science"]], ["How do bees see ultraviolet light?", ["science"]], ["Thanks, that's all for today.", []], ["What's a good name for my cat?", []]]) {
  const offered = describeCandidates([SCIENCE, ...OTHERS]);
  const reply = await chat(intentModel, skillIntentMessages({ message, candidates: offered }), 60, { response_format: { type: "json_object" } });
  const ids = reply.error ? null : parseSkillIntent(reply.content, offered);
  if (message === "Why do we get goosebumps?") scienceMatch = ids ?? [];
  record(`classifier: "${message}"`, JSON.stringify(ids) === JSON.stringify(expected), reply.error ?? `chose ${JSON.stringify(ids)}`);
}

// 2. Each chat model, given the skill block the app sends.
const block = skillsPromptBlock(selectSkills({ skills: [SCIENCE, ...OTHERS], request: "Why do we get goosebumps?", intentIds: scienceMatch }));
for (const model of models) {
  if (!scienceMatch.includes("science")) { record(model + " automatic selection", false); continue; }
  const reply = await chat(model, [
    { role: "system", content: "You are VibhavGPT, a helpful assistant." },
    { role: "user", content: block },
    { role: "user", content: "Why do we get goosebumps?" },
  ], 900);
  if (reply.error) { record(`${model}: answered`, false, reply.error); continue; }
  const checks = checkScienceReply(reply.content);
  record(model + " ordered sections", checks.sections);
  record(model + " one A–D question", checks.question);
  record(model + " exact closing line", checks.closing);
}
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed · ${calls} calls · ${tokens} tokens`);
if (results.some(result => !result.pass)) process.exitCode = 1;
