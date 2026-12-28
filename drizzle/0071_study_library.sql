-- The Study library (roadmap 26-29): subjects, saved sets (flashcards, tests, notes), what is in them, each answer given in a review, and
-- the opt-in learning profile. New tables only, used by src/study.
-- Dates are calendar days in the person's own time zone. due_on is the plain schedule's day; a subject's target date is applied when it is
-- read (src/study/schedule.js), so changing it never rewrites progress.
CREATE TABLE "study_subjects" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" text NOT NULL,
  "name" text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  "goal" text CHECK (char_length(goal) <= 300),
  "target_date" date,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX "study_subjects_user_name_uidx" ON "study_subjects" ("user_id", lower("name"));
--> statement-breakpoint
CREATE TABLE "study_sets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" text NOT NULL,
  "subject_id" uuid REFERENCES "study_subjects"("id") ON DELETE SET NULL,
  "kind" text NOT NULL CHECK (kind IN ('flashcards','test','note')),
  "title" text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  "body" text CHECK (char_length(body) <= 20000),
  "conversation_id" uuid REFERENCES "conversations"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX "study_sets_user_idx" ON "study_sets" ("user_id", "created_at");
--> statement-breakpoint
CREATE INDEX "study_sets_subject_idx" ON "study_sets" ("subject_id");
--> statement-breakpoint
CREATE INDEX "study_sets_conversation_idx" ON "study_sets" ("conversation_id");
--> statement-breakpoint
-- A card or a question. content holds its words (src/study/validate.js decides the shape).
CREATE TABLE "study_entries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "set_id" uuid NOT NULL REFERENCES "study_sets"("id") ON DELETE CASCADE,
  "position" integer NOT NULL,
  "kind" text NOT NULL CHECK (kind IN ('card','choice','written')),
  "content" jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object')
);
--> statement-breakpoint
CREATE INDEX "study_entries_set_idx" ON "study_entries" ("set_id", "position");
--> statement-breakpoint
CREATE TABLE "study_progress" (
  "user_id" text NOT NULL,
  "entry_id" uuid NOT NULL REFERENCES "study_entries"("id") ON DELETE CASCADE,
  "step" integer NOT NULL CHECK (step BETWEEN 0 AND 5),
  "due_on" date NOT NULL,
  "answered_on" date NOT NULL,
  "last_correct" boolean NOT NULL,
  PRIMARY KEY ("user_id", "entry_id")
);
--> statement-breakpoint
CREATE INDEX "study_progress_entry_idx" ON "study_progress" ("entry_id");
--> statement-breakpoint
-- One row for each answer. client_event_id is made by the app, so a repeated request is recognised. The previous_* columns are the
-- entry's progress just before this answer (all null when it had none), which is what an undo puts back.
CREATE TABLE "study_answers" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "user_id" text NOT NULL,
  "entry_id" uuid NOT NULL REFERENCES "study_entries"("id") ON DELETE CASCADE,
  "client_event_id" uuid NOT NULL,
  "mode" text NOT NULL CHECK (mode IN ('choose','recall','type')),
  "correct" boolean NOT NULL,
  "hinted" boolean NOT NULL DEFAULT false,
  "self_marked" boolean NOT NULL DEFAULT false,
  "answered_on" date NOT NULL,
  "previous_step" integer,
  "previous_due_on" date,
  "previous_answered_on" date,
  "previous_correct" boolean,
  "undone_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX "study_answers_event_uidx" ON "study_answers" ("user_id", "client_event_id");
--> statement-breakpoint
CREATE INDEX "study_answers_entry_idx" ON "study_answers" ("entry_id", "id");
--> statement-breakpoint
CREATE INDEX "study_answers_user_day_idx" ON "study_answers" ("user_id", "answered_on");
--> statement-breakpoint
-- Which subject an uploaded study file belongs to. The file itself stays where it is (attachments).
CREATE TABLE "study_materials" (
  "attachment_id" uuid PRIMARY KEY REFERENCES "attachments"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL,
  "subject_id" uuid NOT NULL REFERENCES "study_subjects"("id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX "study_materials_subject_idx" ON "study_materials" ("subject_id");
--> statement-breakpoint
CREATE INDEX "study_materials_user_idx" ON "study_materials" ("user_id");
--> statement-breakpoint
-- The learning profile: off until the person turns it on. feedback counts what they tapped under Study replies.
CREATE TABLE "study_profiles" (
  "user_id" text PRIMARY KEY,
  "profile" jsonb NOT NULL CHECK (jsonb_typeof(profile) = 'object'),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
