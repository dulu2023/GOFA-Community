CREATE INDEX IF NOT EXISTS scan_missions_expiration_idx
  ON scan_missions (discovered_at, id)
  WHERE (
    status = 'discovered'
    OR (
      status = 'failed'
      AND reward_outcome IS NULL
      AND completed_at IS NULL
      AND acknowledged_at IS NULL
    )
  );
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS scan_missions_pending_settlement_idx
  ON scan_missions (completed_at, id)
  WHERE status = 'completed'
    AND acknowledged_at IS NULL;
