-- Reverses drizzle/0061_buddy_profile.sql. Outside the journal: the deploy's migration runner never applies it.
ALTER TABLE "account_preferences" DROP COLUMN IF EXISTS "buddy_profile";
