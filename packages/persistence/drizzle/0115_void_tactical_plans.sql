CREATE TABLE IF NOT EXISTS void_tactical_plans (
  npc_player_id text PRIMARY KEY REFERENCES void_npc_players(player_id) ON DELETE RESTRICT,
  target_planet_id text NOT NULL REFERENCES planets(id) ON DELETE RESTRICT,
  target_owner_id text NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
  phase text NOT NULL,
  baseline_combat_ships integer NOT NULL,
  baseline_fleet_count integer NOT NULL,
  bait_order_ids jsonb NOT NULL,
  reserved_fleet_ids jsonb NOT NULL,
  observe_after timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  cooldown_until timestamptz NOT NULL,
  last_outcome text NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT void_tactical_plans_phase_check CHECK (phase IN ('observing','cooldown')),
  CONSTRAINT void_tactical_plans_counts_check CHECK (baseline_combat_ships >= 0 AND baseline_fleet_count >= 0),
  CONSTRAINT void_tactical_plans_arrays_check CHECK
    (jsonb_typeof(bait_order_ids) = 'array' AND jsonb_typeof(reserved_fleet_ids) = 'array')
);
