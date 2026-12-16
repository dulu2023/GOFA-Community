-- On a populated live database, pre-create both indexes CONCURRENTLY outside
-- the migration transaction. These statements then record the same definitions
-- without rebuilding the indexes or taking a long write lock.
CREATE INDEX IF NOT EXISTS due_jobs_entity_kind_idx
  ON due_jobs (entity_id, kind);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS fleet_orders_idempotency_prefix_idx
  ON fleet_orders (idempotency_key text_pattern_ops);
