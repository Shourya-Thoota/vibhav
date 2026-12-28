import test from "node:test";
import assert from "node:assert/strict";
import { liveStatusLabel } from "../frontend/src/live-status.js";

const VENDOR_LABELS = [
  "OpenAI is slow",
  "OPENAI rate limited",
  "anthropic outage",
  "Contacting Anthropic",
  "Claude is drafting",
  "Waiting on Gemini",
  "GEMINI flash",
  "ChatGPT-4o unavailable",
  "grok-4 stalled",
  "OpenRouter busy",
  "openrouter timeout",
];

const VENDOR_IN_OUTPUT = /\b(openai|anthropic|claude|gemini|chatgpt|gpt-\d|grok|openrouter)\b/i;

test("custom status labels that echo vendor or model names never reach the UI verbatim", () => {
  for (const label of VENDOR_LABELS) {
    const shown = liveStatusLabel({ phase: "activity", label });
    assert.doesNotMatch(shown, VENDOR_IN_OUTPUT, `must not echo: ${label}`);
    assert.match(shown, /^Thinking\.\.\./, `generic fallback for: ${label}`);
  }
});

test("legitimate activity labels without vendor tokens still display", () => {
  assert.equal(liveStatusLabel({ phase: "activity", label: "Searching Google Drive..." }), "Searching Google Drive...");
  assert.equal(liveStatusLabel({ phase: "attachments" }), "Processing attachments...");
});

test("connector service names are product names, not upstream model vendors", () => {
  const text = liveStatusLabel({ phase: "connector_reading", service: "Google Drive" });
  assert.match(text, /Google Drive/);
  assert.doesNotMatch(text, VENDOR_IN_OUTPUT);
});