-- Reverses drizzle/0059_buddy_preferences.sql. Outside the journal: the deploy's migration runner never applies it.
ALTER TABLE "account_preferences" DROP COLUMN IF EXISTS "buddy";
