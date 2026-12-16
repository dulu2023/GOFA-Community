ALTER TABLE "structure_function_jobs" ADD COLUMN "terminal_at" timestamp with time zone;--> statement-breakpoint
UPDATE "structure_function_jobs"
SET "terminal_at" = "completes_at"
WHERE "status" IN ('resolved', 'cancelled');--> statement-breakpoint
CREATE INDEX "structure_function_jobs_planet_terminal_idx" ON "structure_function_jobs" USING btree ("planet_id","terminal_at");
