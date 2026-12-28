-- PayPal billing (Batch 7, roadmap #9 and #10, 2026-12-09). Two new tables, nothing else: no existing table, column or row is changed.
-- "paypal_subscriptions" is one row per PayPal subscription checkout attempt (its id is the PayPal custom_id and request id), holding the
-- plan, the price agreed at checkout in cents (so a later list-price change never invalidates a subscriber's renewals) and the last
-- verified payment. "paypal_credit_orders" is one row per usage-credit order, keyed the same way, with the captured payment's id unique so
-- a capture is granted once. Entitlements still live in "subscriptions" and balances in "credit_ledger". IF NOT EXISTS makes it safe to
-- run again. The unique constraints carry the names drizzle-kit gives them (src/db/schema.js), so a later generate sees no drift.
-- The reverse is drizzle/down/0062_paypal_billing.down.sql.
CREATE TABLE IF NOT EXISTS "paypal_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"price_lookup_key" text NOT NULL,
	"plan_id" text NOT NULL,
	"trial" boolean NOT NULL,
	"amount_cents" integer NOT NULL,
	"provider_id" text,
	"approval_url" text,
	"status" text NOT NULL,
	"payment_id" text,
	"payment_invalidated" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "paypal_subscriptions_provider_id_unique" UNIQUE("provider_id"),
	CONSTRAINT "paypal_subscriptions_payment_id_unique" UNIQUE("payment_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "paypal_subscriptions_user_created_idx" ON "paypal_subscriptions" ("user_id", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "paypal_credit_orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"credits" integer NOT NULL,
	"order_id" text,
	"capture_id" text,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "paypal_credit_orders_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "paypal_credit_orders_capture_id_unique" UNIQUE("capture_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "paypal_credit_orders_user_created_idx" ON "paypal_credit_orders" ("user_id", "created_at");
