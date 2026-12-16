CREATE INDEX IF NOT EXISTS outbox_events_unpublished_created_idx
  ON outbox_events (created_at, id)
  WHERE published_at IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS due_jobs_scheduled_ready_idx
  ON due_jobs (GREATEST(due_at, COALESCE(retry_after, due_at)), id)
  WHERE status = 'scheduled';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS due_jobs_resolving_lease_idx
  ON due_jobs (lease_until, GREATEST(due_at, COALESCE(retry_after, due_at)), id)
  WHERE status = 'resolving';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS fleet_orders_scheduled_id_idx
  ON fleet_orders (id)
  WHERE status = 'scheduled';
