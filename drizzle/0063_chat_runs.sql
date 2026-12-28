-- Restart-safe replies (Stage 3 of the core AI overhaul, 2026-12-11). A reply's run is kept here while it runs: its owner, conversation,
-- phase, a checkpoint of the text written so far and a heartbeat from the API process running it. A run whose heartbeat stops (a deploy or
-- crash) is marked interrupted once; its partial text is saved as an interrupted reply with Retry, and nothing is started again.
-- chat_run_holds records every usage reservation a run took, whether its provider call was sent, and the provider's generation id, so an
-- interrupted run's holds are reconciled exactly once: never sent is released; sent is settled only at the provider's confirmed usage, or
-- released if that cannot be confirmed in time. Additive only.
-- Deploy order: 0062 (PayPal, PR #218) carries an earlier timestamp; it must be applied before this one or drizzle will skip it.
CREATE TABLE IF NOT EXISTS "chat_runs" (
  "id" uuid PRIMARY KEY,
  "user_id" text NOT NULL,
  "conversation_id" uuid,
  "user_message_id" uuid,
  "mode" text DEFAULT 'chat' NOT NULL,
  "turn_key" text,
  "state" text DEFAULT 'running' NOT NULL,
  "instance_id" text NOT NULL,
  "phase" text DEFAULT 'preparing' NOT NULL,
  "partial_text" text DEFAULT '' NOT NULL,
  "attachment_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone,
  "interrupted_message_id" uuid,
  "reconciled_at" timestamp with time zone,
  CONSTRAINT "chat_runs_state_check" CHECK ("state" IN ('running', 'completed', 'failed', 'stopped', 'interrupted'))
);
CREATE INDEX IF NOT EXISTS "chat_runs_state_heartbeat_idx" ON "chat_runs" ("state", "heartbeat_at");
CREATE INDEX IF NOT EXISTS "chat_runs_user_state_idx" ON "chat_runs" ("user_id", "state");
CREATE UNIQUE INDEX IF NOT EXISTS "chat_runs_user_turn_key_idx" ON "chat_runs" ("user_id", "turn_key") WHERE "turn_key" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "chat_run_holds" (
  "usage_event_id" uuid PRIMARY KEY,
  "run_id" uuid NOT NULL REFERENCES "chat_runs"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL,
  "model" text NOT NULL,
  "credit_reservation_id" uuid,
  "reserved_at" timestamp with time zone DEFAULT now() NOT NULL,
  "dispatched_at" timestamp with time zone,
  "provider" text,
  "generation_id" text,
  "outcome" text,
  "outcome_detail" jsonb,
  "attempts" integer DEFAULT 0 NOT NULL,
  "next_attempt_at" timestamp with time zone,
  "resolved_at" timestamp with time zone,
  CONSTRAINT "chat_run_holds_outcome_check" CHECK ("outcome" IS NULL OR "outcome" IN ('already_settled', 'released_not_dispatched', 'settled_confirmed', 'released_unconfirmed', 'kept_delivered', 'released_not_delivered'))
);
CREATE INDEX IF NOT EXISTS "chat_run_holds_run_idx" ON "chat_run_holds" ("run_id");
CREATE INDEX IF NOT EXISTS "chat_run_holds_pending_idx" ON "chat_run_holds" ("next_attempt_at") WHERE "outcome" IS NULL;
