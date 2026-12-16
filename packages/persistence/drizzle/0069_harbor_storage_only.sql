-- Storage-only harbor. Preserve fleets and existing combat snapshots.
UPDATE motherships SET harbor_posture = 'sheltered', pending_harbor_posture = NULL,
  harbor_posture_completes_at = NULL, state_version = state_version + 1
WHERE harbor_posture <> 'sheltered' OR pending_harbor_posture IS NOT NULL
  OR harbor_posture_completes_at IS NOT NULL;
--> statement-breakpoint
UPDATE due_jobs SET status = 'resolved', lease_until = NULL, retry_after = NULL
WHERE kind = 'mothership_harbor_posture' AND status IN ('scheduled', 'resolving');
