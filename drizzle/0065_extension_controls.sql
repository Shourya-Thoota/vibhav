ALTER TABLE "user_connectors" ADD COLUMN "blocked_tools" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_skills" ADD COLUMN "revisions" jsonb DEFAULT '[]'::jsonb NOT NULL;
