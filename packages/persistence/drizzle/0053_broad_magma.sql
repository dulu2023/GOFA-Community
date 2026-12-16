ALTER TABLE "structure_function_jobs"
  DROP CONSTRAINT "structure_function_jobs_quantity_check";
--> statement-breakpoint
ALTER TABLE "structure_function_jobs"
  ADD CONSTRAINT "structure_function_jobs_quantity_check"
  CHECK ("structure_function_jobs"."quantity" between 1 and 2_147_483_647);
