-- Production builds this index CONCURRENTLY before rollout. IF NOT EXISTS
-- lets the migration record the same index without rebuilding it at startup.
-- Keep it unfiltered so parameterized status queries can use generic plans.
CREATE INDEX IF NOT EXISTS "structure_function_jobs_actor_status_idx"
  ON "structure_function_jobs" ("actor_id", "status");
