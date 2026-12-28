-- Usage credits (2026-11-27). The purchased balance once called Flex Credits (legacy name), then "image & document credits", is now
-- called "usage credits" on screen. Nothing in the database was ever named after Flex: the balance is the sum of a user's rows in the
-- append-only "credit_ledger" (purchases, document reservations, voice holds and refunds, the 2026 100x denomination entries), and there is
-- no expiry. So no row is moved, copied, rewritten or deleted here, and 1 old credit is exactly 1 usage credit.
--
-- This adds one read-only view under the new name, computed live from the ledger, so code and support queries can read
-- "usage_credit_balances" while every existing reader of "credit_ledger" keeps working during and after the deploy (zero downtime, nothing
-- dropped). CREATE OR REPLACE makes it safe to run again. The reverse is drizzle/down/0056_usage_credit_balances.down.sql.
CREATE OR REPLACE VIEW "usage_credit_balances" AS
SELECT "user_id", COALESCE(SUM("credits"), 0)::bigint AS "balance"
FROM "credit_ledger"
GROUP BY "user_id";
