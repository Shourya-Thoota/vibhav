CREATE TABLE "search_usage" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "account_hash" text NOT NULL,
  "scope_hash" text NOT NULL,
  "endpoint" text NOT NULL CHECK (endpoint IN ('context','web')),
  "state" text NOT NULL CHECK (state IN ('pending','success','failed','unknown')),
  "rate_micros" integer NOT NULL CHECK (rate_micros > 0),
  "cost_micros" integer,
  "http_status" integer,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX "search_usage_scope_idx" ON "search_usage" ("scope_hash", "created_at");
--> statement-breakpoint
CREATE INDEX "search_usage_account_idx" ON "search_usage" ("account_hash", "created_at");
