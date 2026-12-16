CREATE TABLE alliance_deferred_retreats (
  fleet_id text PRIMARY KEY REFERENCES fleets(id) ON DELETE CASCADE,
  planet_id text NOT NULL REFERENCES planets(id),
  former_owner_id text NOT NULL,
  created_at timestamptz NOT NULL
);
