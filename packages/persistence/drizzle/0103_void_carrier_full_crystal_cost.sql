ALTER TABLE "player_void_crystals"
  DROP CONSTRAINT IF EXISTS "player_void_crystals_nonnegative",
  DROP CONSTRAINT IF EXISTS "player_void_crystals_count_check";
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "void_carrier_crystal_reconciliations" (
  "job_id" text PRIMARY KEY NOT NULL,
  "player_id" text NOT NULL,
  "quantity" integer NOT NULL,
  "crystals_deducted" integer NOT NULL,
  "reconciled_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "void_carrier_crystal_reconciliations_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "void_carrier_crystal_reconciliations_deduction_check" CHECK ("crystals_deducted" = "quantity" * 25)
);
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'void_carrier_recon_job_fk') THEN
    ALTER TABLE "void_carrier_crystal_reconciliations"
      ADD CONSTRAINT "void_carrier_recon_job_fk"
      FOREIGN KEY ("job_id") REFERENCES "public"."structure_function_jobs"("id")
      ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'void_carrier_recon_player_fk') THEN
    ALTER TABLE "void_carrier_crystal_reconciliations"
      ADD CONSTRAINT "void_carrier_recon_player_fk"
      FOREIGN KEY ("player_id") REFERENCES "public"."players"("id")
      ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;
