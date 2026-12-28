-- Reverses drizzle/0060_dictation_usage.sql. Outside the journal: the deploy's migration runner never applies it.
DROP TABLE IF EXISTS "dictation_usage";
