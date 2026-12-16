CREATE INDEX IF NOT EXISTS "report_participants_player_active_idx"
ON "report_participants" ("player_id", "report_id")
WHERE "deleted_at" IS NULL;
