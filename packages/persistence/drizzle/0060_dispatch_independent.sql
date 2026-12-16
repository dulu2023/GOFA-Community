ALTER TABLE "fleet_dispatch_batches" DROP CONSTRAINT IF EXISTS "fleet_dispatch_batches_sync_mode_check";
ALTER TABLE "fleet_dispatch_batches" ADD CONSTRAINT "fleet_dispatch_batches_sync_mode_check" CHECK ("sync_mode" IN ('slowest','independent'));
