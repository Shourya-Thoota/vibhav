-- Reverses drizzle/0058_image_context_preference.sql. Outside the journal: the deploy's migration runner never applies it.
ALTER TABLE "account_preferences" DROP COLUMN IF EXISTS "image_context";
