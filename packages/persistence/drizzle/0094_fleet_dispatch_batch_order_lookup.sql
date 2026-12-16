CREATE INDEX IF NOT EXISTS fleet_dispatch_batches_order_ids_gin_idx
ON fleet_dispatch_batches USING gin (order_ids);
