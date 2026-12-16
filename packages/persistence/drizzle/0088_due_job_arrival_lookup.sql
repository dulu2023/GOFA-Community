CREATE INDEX IF NOT EXISTS due_jobs_active_entity_kind_due_idx
  ON due_jobs (entity_id, kind, due_at)
  WHERE status IN ('scheduled', 'resolving');
