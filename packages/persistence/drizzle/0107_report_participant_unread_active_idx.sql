CREATE INDEX IF NOT EXISTS "report_participants_unread_active_idx"
ON "report_participants" ("player_id", "report_id")
WHERE "read_at" IS NULL AND "deleted_at" IS NULL;
