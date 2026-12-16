CREATE INDEX IF NOT EXISTS structure_function_jobs_structure_recent_idx
  ON structure_function_jobs (planet_id, structure_id, coalesce(terminal_at, claimed_at, completes_at) DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS structure_function_jobs_planet_kind_idx
  ON structure_function_jobs (planet_id, kind, submitted_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS scan_missions_fleet_status_idx ON scan_missions (fleet_id, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS scan_missions_planet_reserved_idx
  ON scan_missions (planet_id, actor_id, reservation_status, discovered_at)
  WHERE acknowledged_at IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS reports_inbox_visible_id_idx ON reports (id)
  WHERE category IN ('battle','espionage','detected-spy','transport','alliance')
    OR (category = 'mission' AND payload->>'status' = 'completed');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS reports_category_created_idx ON reports (category, created_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS fleet_orders_actor_status_idx ON fleet_orders (actor_id, status);
