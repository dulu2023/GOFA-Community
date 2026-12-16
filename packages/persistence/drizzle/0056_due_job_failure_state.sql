ALTER TABLE "due_jobs" ADD COLUMN "retry_after" timestamp with time zone;--> statement-breakpoint
-- Legacy attempts included successful phase transitions, not only retries.
UPDATE "due_jobs" SET "attempts" = 0 WHERE "status" IN ('scheduled', 'resolving');--> statement-breakpoint
ALTER TABLE "due_jobs" DROP CONSTRAINT IF EXISTS "due_jobs_relic_lifecycle_check";--> statement-breakpoint
ALTER TABLE "due_jobs" ADD CONSTRAINT "due_jobs_relic_lifecycle_check" CHECK (kind <> 'relic_production' OR (
  (status = 'scheduled' AND actor_id IS NOT NULL AND lease_until IS NULL AND ready_at IS NULL AND claimed_at IS NULL AND claim_receipt IS NULL AND invalid_reason IS NULL)
  OR (status = 'resolving' AND actor_id IS NOT NULL AND lease_until IS NOT NULL AND ready_at IS NULL AND claimed_at IS NULL AND claim_receipt IS NULL AND invalid_reason IS NULL)
  OR (status = 'readyToClaim' AND actor_id IS NOT NULL AND lease_until IS NULL AND ready_at IS NOT NULL AND ready_at >= due_at AND claimed_at IS NULL AND claim_receipt IS NULL AND invalid_reason IS NULL)
  OR (status = 'claimed' AND actor_id IS NOT NULL AND lease_until IS NULL AND ready_at IS NOT NULL AND ready_at >= due_at AND claimed_at IS NOT NULL AND claimed_at >= ready_at AND claim_receipt IS NOT NULL AND invalid_reason IS NULL)
  OR (status IN ('invalidated', 'failed') AND lease_until IS NULL AND claimed_at IS NULL AND claim_receipt IS NULL AND invalid_reason IS NOT NULL AND char_length(invalid_reason) > 0)
));
