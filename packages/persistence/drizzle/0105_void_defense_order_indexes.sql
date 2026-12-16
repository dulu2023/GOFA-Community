CREATE INDEX IF NOT EXISTS "fleet_orders_void_defense_history_idx"
ON "fleet_orders" ("fleet_id", "submitted_at" DESC, "id" DESC)
WHERE "actor_id" = 'void-npc-faction'
  AND "kind" = 'transfer'
  AND "status" = 'resolved'
  AND "idempotency_key" LIKE 'void:defend:%';

CREATE INDEX IF NOT EXISTS "fleet_orders_void_transfer_response_idx"
ON "fleet_orders" ("target_planet_id", "submitted_at", "origin_planet_id")
WHERE "actor_id" = 'void-npc-faction'
  AND "kind" = 'transfer';
