-- No fleet FK: enqueue while holding the planet lock without taking a fleet
-- row lock in the opposite order to fleet commands. Worker revalidates IDs.
CREATE TABLE abandoned_planet_retreats (
  fleet_id text PRIMARY KEY,
  planet_id text NOT NULL,
  created_at timestamptz NOT NULL
);
