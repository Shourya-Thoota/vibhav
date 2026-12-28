import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanPreferredName, defaultOnboarding, MANAGED_BLOCK_START, mergeInstructions, normalizeOnboarding,
  ONBOARDING_STEPS, personalityInstructions, ROLE_OPTIONS, stripManagedInstructions,
} from "../frontend/src/onboarding.js";

test("older saved answers gain the new questions' defaults", () => {
  const legacy = { onboarding_completed: true, role: ["code"], personality: { concise_detailed: 20 }, primary_capability: "study", theme: "nebula" };
  const record = normalizeOnboarding(legacy);
  assert.equal(record.preferred_name, "");
  assert.equal(record.expertise, "some");
  assert.equal(record.units, "auto");
  assert.equal(record.sky, "light");
  assert.equal(record.theme, "nebula");
  assert.equal(record.personality.concise_detailed, 20);
});

// The Code role was retired in #5 and is offered again as "Coding & building" (owner's survey brief, 2026-11-20), next to "3D Build
// mode". Build is a paid workspace, so neither answer lands a new account behind a plan wall: both open in Chat.
test("the Code role is offered again as Coding & building, lands in Chat, and unknown roles are still dropped safely", () => {
  const roleStep = ONBOARDING_STEPS.find((step) => step.id === "role");
  assert.equal(roleStep.options.find((option) => option.value === "code")?.label, "Coding & building");
  assert.equal(ROLE_OPTIONS.find((option) => option.value === "code")?.mode, "chat");
  const record = normalizeOnboarding({ onboarding_completed: true, role: ["code", "study", "write", "not-a-role"] });
  assert.deepEqual(record.role, ["code", "study", "write"]);
  assert.deepEqual(normalizeOnboarding({ role: ["not-a-role"] }).role, []);
  assert.equal(record.onboarding_completed, true, "an older answer set still counts as finished");
});

test("unknown answers fall back instead of reaching the prompt", () => {
  const record = normalizeOnboarding({ expertise: "wizard", units: "cubits", sky: "plaid" });
  assert.deepEqual([record.expertise, record.units, record.sky], ["some", "auto", "light"]);
});

test("a preferred name is one short line of plain text", () => {
  assert.equal(cleanPreferredName("  Ada\nLovelace  "), "Ada Lovelace");
  assert.equal(cleanPreferredName("<b>Ada</b>"), "bAda/b");
  assert.equal(cleanPreferredName("x".repeat(80)).length, 40);
});

test("the managed block carries name, background and units, and nothing for defaults", () => {
  assert.equal(personalityInstructions(defaultOnboarding()), "");
  const block = personalityInstructions({ ...defaultOnboarding(), preferred_name: "Ada", expertise: "expert", units: "metric" });
  assert.match(block, /Call the user Ada/);
  assert.match(block, /expert background/);
  assert.match(block, /metric units/);
  // Older callers still pass only the personality axes.
  assert.match(personalityInstructions({ ...defaultOnboarding().personality, concise_detailed: 10 }), /brief/);
});

test("merging keeps the user's own text and replaces only the managed block", () => {
  const first = mergeInstructions("Use TypeScript.", { ...defaultOnboarding(), units: "imperial" });
  assert.ok(first.startsWith("Use TypeScript."));
  assert.equal(first.split(MANAGED_BLOCK_START).length, 2);
  const second = mergeInstructions(first, { ...defaultOnboarding(), units: "metric" });
  assert.doesNotMatch(second, /imperial/);
  assert.equal(stripManagedInstructions(second), "Use TypeScript.");
});

test("every step has a headline and the last step offers the sky", () => {
  for (const step of ONBOARDING_STEPS) assert.ok(step.headline, step.id);
  assert.equal(ONBOARDING_STEPS.at(-1).kind, "themes");
  assert.deepEqual(ONBOARDING_STEPS.map((step) => step.id), ["welcome", "name", "role", "expertise", "personality", "units", "capability", "buddy", "theme"]);
});
