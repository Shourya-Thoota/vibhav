-- Content safety (2026-11-24): the account's "mature content" setting (src/chat/output-safety.js). Off by default, so every existing account
-- and every missing value means off. Additive only.
ALTER TABLE "account_preferences" ADD COLUMN IF NOT EXISTS "mature_content" boolean DEFAULT false NOT NULL;
