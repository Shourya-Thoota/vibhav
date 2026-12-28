-- Use the conversation for images (2026-11-29): an account's switch for whether an image asked for in Chat or Study may carry context from
-- the conversation (src/generation/image-handoff.js). On by default, as images already did; additive only.
ALTER TABLE "account_preferences" ADD COLUMN IF NOT EXISTS "image_context" boolean DEFAULT true NOT NULL;
