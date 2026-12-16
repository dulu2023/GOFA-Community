ALTER TABLE "structure_jobs"
  ADD COLUMN IF NOT EXISTS "ready_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "claimed_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "xp_award_units" integer DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS "frozen_result" jsonb,
  ADD COLUMN IF NOT EXISTS "claim_receipt" jsonb,
  ADD COLUMN IF NOT EXISTS "invalid_reason" text;
--> statement-breakpoint
ALTER TABLE "structure_jobs"
  DROP CONSTRAINT IF EXISTS "structure_jobs_xp_award_units_check",
  DROP CONSTRAINT IF EXISTS "structure_jobs_status_check";
--> statement-breakpoint
UPDATE "structure_jobs"
SET "status" = 'claimed',
    "claimed_at" = coalesce("claimed_at", "completes_at")
WHERE "status" = 'resolved';
--> statement-breakpoint
ALTER TABLE "structure_jobs"
  ADD CONSTRAINT "structure_jobs_xp_award_units_check"
    CHECK ("xp_award_units" >= 0),
  ADD CONSTRAINT "structure_jobs_status_check"
    CHECK ("status" in ('scheduled', 'resolving', 'readyToClaim', 'claimed', 'cancelled', 'invalidated'));
