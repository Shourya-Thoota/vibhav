// The "What will you use VibhavGPT for?" answers (2026-11-20): ten tiles, up to three picks, and the same stored shape as before. The
// survey's PATCH /api/profile/onboarding contract and the server's re-validation (storedOnboardingAnswers, which runs the client's own
// normalizeOnboarding) are unchanged; only the list of accepted role values grew, and an older value is still accepted.
import test from "node:test";
import assert from "node:assert/strict";
import { landingModeFor, normalizeOnboarding, ONBOARDING_STEPS, ROLE_LEGACY_OPTIONS, ROLE_OPTIONS, ROLE_PICK_LIMIT, roleLabel } from "../frontend/src/onboarding.js";

test("ten use-case tiles with the requested labels, picked up to three", () => {
  assert.deepEqual(ROLE_OPTIONS.map((option) => option.label), ["Studying & homework", "Coding & building", "3D Build mode", "Writing & editing", "Research", "AI images", "Email & calendar", "Docs & sheets", "Business & startups", "Everyday chat"]);
  assert.equal(new Set(ROLE_OPTIONS.map((option) => option.value)).size, 10, "ten distinct values");
  assert.equal(ROLE_PICK_LIMIT, 3);
  const step = ONBOARDING_STEPS.find((item) => item.id === "role");
  assert.deepEqual({ kind: step.kind, field: step.field, limit: step.limit, headline: step.headline, subline: step.subline }, { kind: "tiles", field: "role", limit: 3, headline: "What will you use VibhavOS for?", subline: "Pick up to 3. We'll set things up around them." });
  // The earlier values keep their meaning, so an answer saved before reads the same.
  for (const value of ["study", "write", "research", "images"]) assert.ok(ROLE_OPTIONS.some((option) => option.value === value), value);
  // No vendor name in a label.
  for (const option of ROLE_OPTIONS) assert.doesNotMatch(option.label, /openai|anthropic|google|gemini|claude|gpt-|llama|mistral|deepseek|qwen|kimi/i);
});

test("stored answers: new and older values kept in order, unknown values and repeats dropped, the shape unchanged", () => {
  const record = normalizeOnboarding({ role: ["code", "explore", "nope", "code", "build-3d"] });
  assert.deepEqual(record.role, ["code", "explore", "build-3d"]);
  assert.ok(Array.isArray(record.role));
  assert.deepEqual(normalizeOnboarding({ role: "code" }).role, [], "not an array: no roles");
  // A record saved before the limit existed is read as it was; the limit is the survey's.
  assert.deepEqual(normalizeOnboarding({ role: ["study", "write", "research", "images"] }).role, ["study", "write", "research", "images"]);
  assert.equal(ROLE_LEGACY_OPTIONS[0].value, "explore");
  assert.equal(roleLabel("explore"), "Explore ideas", "Settings still names an older answer");
  assert.equal(roleLabel("docs"), "Docs & sheets");
  assert.equal(roleLabel("unknown"), null);
});

test("the server keeps the new roles through the same re-validation", async () => {
  const { storedOnboardingAnswers } = await import("../src/profile/router.js");
  const stored = storedOnboardingAnswers({ preferred_name: "Sam", onboarding_completed: true, role: ["study", "code", "email"], theme: "deep-space" });
  assert.deepEqual(stored.role, ["study", "code", "email"]);
  assert.equal("preferred_name" in stored, false, "the name is still not stored with the answers");
});

test("landing: Build is a paid workspace, so coding and 3D answers land in Chat; Study and images keep their workspaces", () => {
  assert.equal(landingModeFor({ role: ["code", "build-3d"] }), "chat");
  assert.equal(landingModeFor({ role: ["code", "study"] }), "study");
  assert.equal(landingModeFor({ role: ["images"] }), "image");
  assert.equal(landingModeFor({ primary_capability: "study", role: ["images"] }), "study", "the capability answer still decides first");
});
