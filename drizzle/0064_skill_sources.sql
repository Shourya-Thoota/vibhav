-- Structured skills (Stage 5 of the core AI overhaul, 2026-12-11). A skill keeps its trigger phrases, version, an optional one-line image
-- style, its bundled text reference files, and where it came from (written here, an uploaded file, or a GitHub repository at a commit),
-- so it can be selected per request and updated from its source. Additive only; existing skills read as written here ('manual').
-- Deploy order: after 0062 (PayPal, PR #218) and 0063 (restart-safe replies, PR #232), which carry earlier timestamps.
ALTER TABLE "user_skills" ADD COLUMN IF NOT EXISTS "triggers" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "user_skills" ADD COLUMN IF NOT EXISTS "version" text;
ALTER TABLE "user_skills" ADD COLUMN IF NOT EXISTS "image_style" text;
ALTER TABLE "user_skills" ADD COLUMN IF NOT EXISTS "resources" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "user_skills" ADD COLUMN IF NOT EXISTS "source" text DEFAULT 'manual' NOT NULL;
ALTER TABLE "user_skills" ADD COLUMN IF NOT EXISTS "source_url" text;
ALTER TABLE "user_skills" ADD COLUMN IF NOT EXISTS "source_path" text;
ALTER TABLE "user_skills" ADD COLUMN IF NOT EXISTS "source_ref" text;
ALTER TABLE "user_skills" ADD COLUMN IF NOT EXISTS "source_sha" text;
ALTER TABLE "user_skills" ADD COLUMN IF NOT EXISTS "source_checked_at" timestamp with time zone;
ALTER TABLE "user_skills" ADD COLUMN IF NOT EXISTS "last_used_at" timestamp with time zone;
DO $$ BEGIN
  ALTER TABLE "user_skills" ADD CONSTRAINT "user_skills_source_check" CHECK ("source" IN ('manual', 'upload', 'github'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
