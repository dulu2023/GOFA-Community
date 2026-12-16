CREATE TABLE IF NOT EXISTS account_fleet_capacity_expansions (
  player_id text NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  kind text NOT NULL,
  ordinal integer NOT NULL,
  idempotency_key text NOT NULL,
  input_fingerprint text NOT NULL,
  credit_price integer NOT NULL,
  credits_spent integer NOT NULL,
  acquired_at timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT account_fleet_capacity_expansions_pk PRIMARY KEY (player_id, kind, ordinal),
  CONSTRAINT account_fleet_capacity_expansions_kind_check CHECK (kind IN ('carrier', 'ship')),
  CONSTRAINT account_fleet_capacity_expansions_ordinal_check CHECK (ordinal >= 1),
  CONSTRAINT account_fleet_capacity_expansions_fingerprint_check CHECK (char_length(input_fingerprint) = 64),
  CONSTRAINT account_fleet_capacity_expansions_price_check CHECK (credit_price >= 0 AND credits_spent >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS account_fleet_capacity_expansions_player_idempotency_unique
  ON account_fleet_capacity_expansions (player_id, idempotency_key);

CREATE INDEX IF NOT EXISTS structure_function_jobs_actor_production_status_idx
  ON structure_function_jobs (actor_id, kind, status)
  WHERE kind IN ('buildCarrier', 'buildShip')
    AND status IN ('scheduled', 'resolving', 'readyToClaim');
