-- Reverses drizzle/0064_skill_sources.sql. Outside the journal: the deploy's migration runner never applies it.
ALTER TABLE "user_skills" DROP CONSTRAINT IF EXISTS "user_skills_source_check";
ALTER TABLE "user_skills" DROP COLUMN IF EXISTS "last_used_at", DROP COLUMN IF EXISTS "source_checked_at", DROP COLUMN IF EXISTS "source_sha",
  DROP COLUMN IF EXISTS "source_ref", DROP COLUMN IF EXISTS "source_path", DROP COLUMN IF EXISTS "source_url", DROP COLUMN IF EXISTS "source",
  DROP COLUMN IF EXISTS "resources", DROP COLUMN IF EXISTS "image_style", DROP COLUMN IF EXISTS "version", DROP COLUMN IF EXISTS "triggers";
