-- Cloud dictation's daily allowance (Batch 3B #30), prepared while the feature is off: one row per person per UTC day, with the clips
-- sent and the seconds counted (src/dictation/service.js createPersistentDictationBudget). Only counts: no audio, no text. Rows are
-- written only once cloud dictation is switched on. Removed with the account (src/account/deletion.js, and the foreign key below).
-- Additive only: one new table.
CREATE TABLE IF NOT EXISTS "dictation_usage" (
  "user_id" text NOT NULL,
  "day" date NOT NULL,
  "clips" integer DEFAULT 0 NOT NULL,
  "seconds" integer DEFAULT 0 NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "dictation_usage_user_day_pk" PRIMARY KEY ("user_id", "day")
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'user') THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.table_constraints
      WHERE constraint_name = 'dictation_usage_user_id_user_id_fk'
    ) THEN
      ALTER TABLE "dictation_usage"
      ADD CONSTRAINT "dictation_usage_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;
    END IF;
  END IF;
END $$;
