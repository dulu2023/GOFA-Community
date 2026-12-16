DROP INDEX "structure_function_jobs_active_structure_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "structure_function_jobs_active_structure_idx"
  ON "structure_function_jobs" USING btree ("structure_id")
  WHERE "structure_function_jobs"."kind" not in ('quickScan', 'deepScan')
    and "structure_function_jobs"."status" in ('scheduled', 'resolving', 'readyToClaim');
