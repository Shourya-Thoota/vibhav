ALTER TABLE "user_skills" ADD COLUMN "settings" jsonb DEFAULT '{}'::jsonb NOT NULL;
