-- The VibhavGPT Buddy, Phase 1 (2026-12-04): an account's buddy, { v, enabled, name, shape, color }, validated by
-- frontend/src/buddy/buddy-model.js and served by /api/me/preferences. Null means never changed: the default buddy, which is on.
-- Additive only.
ALTER TABLE "account_preferences" ADD COLUMN IF NOT EXISTS "buddy" jsonb;
