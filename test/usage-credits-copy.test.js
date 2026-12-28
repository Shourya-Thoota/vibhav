// Usage credits copy guard (2026-11-27). The legacy name "Flex Credits" may remain only in code comments (marked legacy), migrations, and
// the tests that prove the carry-over; nothing a person can read on a page, in an error, in the assistant's product facts or at checkout
// says it. Every sentence that names usage credits names no AI vendor or provider. The no-refunds wording is unchanged.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(".");
// The name as a person reads it ("Flex Credits", "flex credit"); code identifiers such as flexCreditBalance and the file name
// flex-credits.js are not text anyone sees.
const LEGACY = /flexs+credits?/i;
const VENDOR = /\b(openai|anthropic|groq|openrouter|google|gemini|z\.ai|zhipu|glm|mistral|deepseek|qwen|llama|cohere|xai|grok|moonshot|kimi|claude|chatgpt|gpt-?\d)\b/i;

function walk(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist", ".git"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, exts, out);
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

// Code with its comments removed: what can reach a person is in the strings and markup that remain.
function withoutComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

const CODE = [
  ...walk(path.join(root, "frontend/src"), [".js", ".jsx", ".ts", ".tsx"]),
  ...walk(path.join(root, "frontend/ice-preview/src"), [".js", ".jsx", ".ts", ".tsx"]),
  ...walk(path.join(root, "frontend/scripts"), [".js", ".mjs"]),
  ...walk(path.join(root, "src"), [".js"]),
];
const PAGES = [
  ...fs.readdirSync(path.join(root, "frontend")).filter((name) => name.endsWith(".html")).map((name) => path.join(root, "frontend", name)),
  ...walk(path.join(root, "frontend/public"), [".html"]),
];

test("no user-facing text says Flex Credits: source strings, static pages and the server's messages", () => {
  const offenders = [];
  for (const file of [...CODE, ...PAGES]) {
    const text = withoutComments(fs.readFileSync(file, "utf8"));
    if (LEGACY.test(text)) offenders.push(path.relative(root, file));
  }
  assert.deepEqual(offenders, [], "the legacy name may stay only in comments, migrations and the carry-over tests");
});

const built = fs.existsSync(path.join(root, "frontend/dist/index.html"));
test("the built site (every page and script a visitor downloads) never says Flex Credits", { skip: !built && "frontend/dist is not built" }, () => {
  const offenders = walk(path.join(root, "frontend/dist"), [".html", ".js", ".json", ".xml", ".txt"]).filter((file) => LEGACY.test(fs.readFileSync(file, "utf8")));
  assert.deepEqual(offenders.map((file) => path.relative(root, file)), []);
});

test("the name never describes itself: no 'usage credits (previously called usage credits)'", () => {
  for (const file of [...CODE, ...PAGES]) {
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), /usage credits \((previously|formerly)( called)? usage credits\)/i, path.relative(root, file));
  }
});

test("every sentence that names usage credits names no AI vendor or provider", () => {
  const sentences = new Set();
  for (const file of CODE) {
    const text = withoutComments(fs.readFileSync(file, "utf8"));
    for (const match of text.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.)*usage credits?(?:(?!\1)[^\\\n]|\\.)*)\1/gi)) sentences.add(match[2]);
  }
  assert.ok(sentences.size >= 10, `found the usage credits copy (${sentences.size} strings)`);
  for (const sentence of sentences) assert.doesNotMatch(sentence, VENDOR, sentence);
});

test("the purchased balance's name, its button and its checkout say usage credits; the refund wording is exactly as before", async () => {
  const { USAGE_CREDITS_NAME, BUY_USAGE_CREDITS_LABEL } = await import("../frontend/src/flex-credits.js");
  const { CHECKOUT_TEXT } = await import("../src/billing/service.js");
  assert.equal(USAGE_CREDITS_NAME, "Usage credits");
  assert.equal(BUY_USAGE_CREDITS_LABEL, "Buy usage credits");
  assert.equal(CHECKOUT_TEXT.credits.submit.message, "This is a one-time purchase of VibhavOS usage credits. It does not renew.");
  const knowledge = fs.readFileSync(path.join(root, "frontend/src/product-knowledge.js"), "utf8");
  const REFUNDS = "Refund eligibility and processing follow applicable law and the billing provider's refund process. Contact support@vibhavgpt.com for assistance with billing questions.";
  assert.equal(knowledge.split(REFUNDS).length - 1, 2, "the refunds statement, word for word, in the product facts and the Terms row");
  // No new promise about refunds or expiry that the code does not keep: usage credits never expire (enforced), and are not refunded by the app.
  for (const file of CODE) {
    for (const match of withoutComments(fs.readFileSync(file, "utf8")).matchAll(/["'`][^"'`\n]*usage credits?[^"'`\n]*["'`]/gi)) {
      assert.doesNotMatch(match[0], /\brefund(ed|able|s)?\b|\bexpire (after|in|on)\b|\bmoney back\b/i, `${path.relative(root, file)}: ${match[0]}`);
    }
  }
});
