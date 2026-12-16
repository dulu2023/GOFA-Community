ALTER TABLE "report_participants" ADD COLUMN "read_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX "report_participants_unread_player_idx" ON "report_participants" ("player_id") WHERE "read_at" IS NULL;
