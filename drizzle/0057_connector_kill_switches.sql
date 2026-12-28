-- Connector kill switches (2026-11-28): an operator turns a connector ("connector:<id>") or one tool ("tool:<name>") off for every account,
-- without a deploy (src/connectors/kill-switch.js, scripts/connector-kill-switch.mjs). No user data. Additive only.
CREATE TABLE IF NOT EXISTS "connector_kill_switches" (
  "target" text PRIMARY KEY NOT NULL,
  "disabled" boolean DEFAULT true NOT NULL,
  "reason" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
