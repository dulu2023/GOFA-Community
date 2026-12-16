CREATE TABLE IF NOT EXISTS "planet_blueprint_integrations" (
  "planet_id" text NOT NULL REFERENCES "planets"("id") ON DELETE CASCADE,
  "blueprint_type" text NOT NULL,
  "status" text NOT NULL,
  "efficiency_bonus_ppm" integer NOT NULL DEFAULT 0,
  "certified_at" timestamp with time zone,
  "adapted_at" timestamp with time zone,
  "rule_version" text NOT NULL,
  CONSTRAINT "planet_blueprint_integrations_pk" PRIMARY KEY ("planet_id", "blueprint_type"),
  CONSTRAINT "planet_blueprint_integrations_status_check" CHECK ("status" in ('certifying', 'certified', 'adapting', 'adapted')),
  CONSTRAINT "planet_blueprint_integrations_efficiency_check" CHECK ("efficiency_bonus_ppm" between 0 and 500)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "planet_blueprint_integrations_planet_idx"
  ON "planet_blueprint_integrations" ("planet_id", "status");
