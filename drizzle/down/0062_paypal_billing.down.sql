-- Reverses drizzle/0062_paypal_billing.sql. Outside the journal: the deploy's migration runner never applies it.
--
-- Order matters. Deploy the code without PayPal billing FIRST, then run this. The PayPal code reads paypal_subscriptions on every Stripe
-- checkout (one trial per account across providers), so dropping the table under it breaks checkout.
-- Run only while PayPal checkout is disabled, and export both tables first: they are the only link between a PayPal subscription or
-- credit order and its account. While any account has a "subscriptions" row with billing_source 'paypal', code without PayPal support
-- does not recognise it, and that account loses its plan; check for such rows before rolling back after PayPal has gone live.
--
-- The deploy's migrator (drizzle-orm, scripts/migrate-database.js) records 0062 in "drizzle"."__drizzle_migrations" and only ever runs
-- migrations newer than the newest row there, so dropping these tables does not make a later deploy recreate them (verified on
-- PostgreSQL 16.16, 2026-12-10). To bring them back, run drizzle/0062_paypal_billing.sql by hand: it is IF NOT EXISTS and always safe.
-- Deleting 0062's ledger row in the same transaction as this file also works, but only while 0062 is the newest migration; once a later
-- one is recorded, the migrator skips anything older, so re-running the file by hand is then the only way.
DROP TABLE IF EXISTS "paypal_credit_orders";
DROP TABLE IF EXISTS "paypal_subscriptions";
