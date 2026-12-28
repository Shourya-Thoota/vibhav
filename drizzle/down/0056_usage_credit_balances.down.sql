-- Reverses drizzle/0056_usage_credit_balances.sql. Run by hand only (the deploy's migration runner never runs this folder). It drops the
-- read-only view and nothing else: the "credit_ledger" rows, and so every balance, are untouched, and the up migration can run again.
-- If the up migration was recorded in "drizzle"."__drizzle_migrations", re-applying it by hand is safe because it is CREATE OR REPLACE.
DROP VIEW IF EXISTS "usage_credit_balances";
