-- Reverses drizzle/0063_chat_runs.sql. Outside the journal: the deploy's migration runner never applies it.
DROP TABLE IF EXISTS "chat_run_holds";
DROP TABLE IF EXISTS "chat_runs";
