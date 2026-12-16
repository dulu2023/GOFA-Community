ALTER TABLE "scan_missions"
  DROP CONSTRAINT IF EXISTS "scan_missions_scanning_array_id_planet_structures_id_fk";
--> statement-breakpoint
ALTER TABLE "scan_missions"
  ADD CONSTRAINT "scan_missions_scanning_array_id_planet_structures_id_fk"
  FOREIGN KEY ("scanning_array_id")
  REFERENCES "public"."planet_structures"("id")
  ON DELETE set null
  ON UPDATE no action;
