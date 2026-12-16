CREATE INDEX IF NOT EXISTS scan_missions_actor_unack_discovered_idx
  ON scan_missions (actor_id, discovered_at DESC, id)
  WHERE acknowledged_at IS NULL
    AND status IN ('discovered', 'outbound', 'executing', 'returning', 'completed', 'failed');
