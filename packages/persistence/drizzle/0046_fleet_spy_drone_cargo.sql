ALTER TABLE fleets ADD COLUMN IF NOT EXISTS cargo_spy_drones integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE fleets ADD CONSTRAINT fleets_cargo_spy_drones_check CHECK (cargo_spy_drones >= 0);
