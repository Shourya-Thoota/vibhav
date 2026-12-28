-- The buddy's personalization (Batch 4, #20, 2026-12-09): an opt-in profile of how the person likes to talk, { v, enabled, detail, energy,
-- humor, interests, goals, notes }, validated by frontend/src/buddy/buddy-profile.js and served by /api/me/preferences. Null means never
-- set up, which is off. Only what the person enters in Settings is stored; nothing is learned from conversations. Additive only.
ALTER TABLE "account_preferences" ADD COLUMN IF NOT EXISTS "buddy_profile" jsonb;
