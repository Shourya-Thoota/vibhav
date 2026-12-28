-- Only after exporting overrides and revisions. Prefer rolling forward with restrictions intact.
ALTER TABLE "user_skills" DROP COLUMN "revisions";
--> statement-breakpoint
ALTER TABLE "user_connectors" DROP COLUMN "blocked_tools";
