CREATE TABLE IF NOT EXISTS "fleet_dispatch_batches" (
  "id" text PRIMARY KEY NOT NULL,
  "actor_id" text NOT NULL,
  "kind" text NOT NULL,
  "target_planet_id" text NOT NULL,
  "sync_mode" text NOT NULL,
  "status" text NOT NULL DEFAULT 'scheduled',
  "order_ids" jsonb NOT NULL,
  "idempotency_key" text NOT NULL UNIQUE,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "fleet_dispatch_batches_actor_id_players_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."players"("id") ON DELETE restrict,
  CONSTRAINT "fleet_dispatch_batches_target_planet_id_planets_id_fk" FOREIGN KEY ("target_planet_id") REFERENCES "public"."planets"("id") ON DELETE restrict,
  CONSTRAINT "fleet_dispatch_batches_kind_check" CHECK ("kind" in ('attack', 'transport', 'transfer', 'station')),
  CONSTRAINT "fleet_dispatch_batches_sync_mode_check" CHECK ("sync_mode" = 'slowest'),
  CONSTRAINT "fleet_dispatch_batches_status_check" CHECK ("status" in ('scheduled', 'failed', 'completed'))
);
