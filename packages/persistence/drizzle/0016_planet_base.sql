ALTER TABLE "planet_economies" ADD COLUMN "capacity_metal" integer DEFAULT 5000 NOT NULL;
ALTER TABLE "planet_economies" ADD COLUMN "capacity_gas" integer DEFAULT 5000 NOT NULL;
ALTER TABLE "planet_economies" ADD COLUMN "capacity_crystal" integer DEFAULT 5000 NOT NULL;
ALTER TABLE "planet_economies" ADD COLUMN "remainder_metal_milli" double precision DEFAULT 0 NOT NULL;
ALTER TABLE "planet_economies" ADD COLUMN "remainder_gas_milli" double precision DEFAULT 0 NOT NULL;
ALTER TABLE "planet_economies" ADD COLUMN "remainder_crystal_milli" double precision DEFAULT 0 NOT NULL;
ALTER TABLE "planet_economies" ADD COLUMN "last_accrued_at" timestamp with time zone DEFAULT now() NOT NULL;
ALTER TABLE "planet_economies" ADD COLUMN "state_version" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TABLE "planet_structures" (
  "id" text PRIMARY KEY NOT NULL,
  "planet_id" text NOT NULL,
  "slot_index" integer NOT NULL,
  "type" text NOT NULL,
  "level" integer NOT NULL,
  "version" integer DEFAULT 0 NOT NULL,
  "rule_version" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "planet_structures_slot_check" CHECK ("planet_structures"."slot_index" >= 0),
  CONSTRAINT "planet_structures_level_check" CHECK ("planet_structures"."level" between 1 and 20),
  CONSTRAINT "planet_structures_version_check" CHECK ("planet_structures"."version" >= 0),
  CONSTRAINT "planet_structures_type_check" CHECK ("planet_structures"."type" in ('headquarters', 'metalExtractor', 'gasExtractor', 'crystalExtractor', 'barracks', 'shipyard', 'laboratory', 'scanningArray', 'planetaryDefense', 'storageTradeCenter', 'citadelRelicCenter'))
);
--> statement-breakpoint
CREATE TABLE "structure_jobs" (
  "id" text PRIMARY KEY NOT NULL,
  "planet_id" text NOT NULL,
  "structure_id" text NOT NULL,
  "slot_index" integer NOT NULL,
  "type" text NOT NULL,
  "kind" text NOT NULL,
  "status" text NOT NULL,
  "old_level" integer NOT NULL,
  "target_level" integer NOT NULL,
  "paid_cost" jsonb NOT NULL,
  "submitted_at" timestamp with time zone NOT NULL,
  "completes_at" timestamp with time zone NOT NULL,
  "idempotency_key" text NOT NULL,
  "rule_version" text NOT NULL,
  CONSTRAINT "structure_jobs_idempotency_key_unique" UNIQUE("idempotency_key"),
  CONSTRAINT "structure_jobs_slot_check" CHECK ("structure_jobs"."slot_index" >= 0),
  CONSTRAINT "structure_jobs_kind_check" CHECK ("structure_jobs"."kind" in ('build', 'upgrade')),
  CONSTRAINT "structure_jobs_status_check" CHECK ("structure_jobs"."status" in ('scheduled', 'resolving', 'resolved', 'cancelled')),
  CONSTRAINT "structure_jobs_levels_check" CHECK ("structure_jobs"."old_level" >= 0 and "structure_jobs"."target_level" between 1 and 20)
);
--> statement-breakpoint
ALTER TABLE "planet_structures" ADD CONSTRAINT "planet_structures_planet_id_planets_id_fk" FOREIGN KEY ("planet_id") REFERENCES "public"."planets"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "structure_jobs" ADD CONSTRAINT "structure_jobs_planet_id_planets_id_fk" FOREIGN KEY ("planet_id") REFERENCES "public"."planets"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "planet_structures_planet_slot_unique" ON "planet_structures" USING btree ("planet_id", "slot_index");
CREATE INDEX "planet_structures_planet_type_idx" ON "planet_structures" USING btree ("planet_id", "type");
CREATE INDEX "structure_jobs_planet_status_idx" ON "structure_jobs" USING btree ("planet_id", "status");
--> statement-breakpoint
INSERT INTO "planet_structures" ("id", "planet_id", "slot_index", "type", "level", "rule_version")
SELECT 'hq-' || "id", "id", 0, 'headquarters', 1, 'slice-planet-base-1'
FROM "planets"
WHERE "owner_id" IS NOT NULL
ON CONFLICT ("planet_id", "slot_index") DO NOTHING;
--> statement-breakpoint
INSERT INTO "planet_structures" ("id", "planet_id", "slot_index", "type", "level", "rule_version")
SELECT 'metal-' || "id", "id", 1, 'metalExtractor', 1, 'slice-planet-base-1'
FROM "planets"
WHERE "owner_id" IS NOT NULL AND "slots" > 1
ON CONFLICT ("planet_id", "slot_index") DO NOTHING;
--> statement-breakpoint
INSERT INTO "planet_structures" ("id", "planet_id", "slot_index", "type", "level", "rule_version")
SELECT 'gas-' || "id", "id", 2, 'gasExtractor', 1, 'slice-planet-base-1'
FROM "planets"
WHERE "owner_id" IS NOT NULL AND "slots" > 2
ON CONFLICT ("planet_id", "slot_index") DO NOTHING;
--> statement-breakpoint
INSERT INTO "planet_structures" ("id", "planet_id", "slot_index", "type", "level", "rule_version")
SELECT 'crystal-' || "id", "id", 3, 'crystalExtractor', 1, 'slice-planet-base-1'
FROM "planets"
WHERE "owner_id" IS NOT NULL AND "slots" > 3
ON CONFLICT ("planet_id", "slot_index") DO NOTHING;
--> statement-breakpoint
UPDATE "planet_economies"
SET "capacity_metal" = greatest(5000, "inventory_metal"),
    "capacity_gas" = greatest(5000, "inventory_gas"),
    "capacity_crystal" = greatest(5000, "inventory_crystal");
--> statement-breakpoint
WITH "planet_base_rates" AS (
  SELECT
    "planets"."id" AS "planet_id",
    floor(
      30
      * round("planets"."abundance_metal" * 10000)
      * CASE
          WHEN "planets"."species_bonus_species" IN ('all', "players"."species")
            THEN 10000 + round("planets"."species_bonus_value" * 10000)
          ELSE 10000
        END
      / 100000000
    )::integer * (1 + CASE WHEN EXISTS (
      SELECT 1 FROM "planet_structures"
      WHERE "planet_structures"."planet_id" = "planets"."id"
        AND "planet_structures"."type" = 'metalExtractor'
    ) THEN 1 ELSE 0 END) AS "per_hour_metal",
    floor(
      30
      * round("planets"."abundance_gas" * 10000)
      * CASE
          WHEN "planets"."species_bonus_species" IN ('all', "players"."species")
            THEN 10000 + round("planets"."species_bonus_value" * 10000)
          ELSE 10000
        END
      / 100000000
    )::integer * (1 + CASE WHEN EXISTS (
      SELECT 1 FROM "planet_structures"
      WHERE "planet_structures"."planet_id" = "planets"."id"
        AND "planet_structures"."type" = 'gasExtractor'
    ) THEN 1 ELSE 0 END) AS "per_hour_gas",
    floor(
      30
      * round("planets"."abundance_crystal" * 10000)
      * CASE
          WHEN "planets"."species_bonus_species" IN ('all', "players"."species")
            THEN 10000 + round("planets"."species_bonus_value" * 10000)
          ELSE 10000
        END
      / 100000000
    )::integer * (1 + CASE WHEN EXISTS (
      SELECT 1 FROM "planet_structures"
      WHERE "planet_structures"."planet_id" = "planets"."id"
        AND "planet_structures"."type" = 'crystalExtractor'
    ) THEN 1 ELSE 0 END) AS "per_hour_crystal"
  FROM "planets"
  INNER JOIN "players" ON "players"."id" = "planets"."owner_id"
)
UPDATE "planet_economies"
SET "per_hour_metal" = "planet_base_rates"."per_hour_metal",
    "per_hour_gas" = "planet_base_rates"."per_hour_gas",
    "per_hour_crystal" = "planet_base_rates"."per_hour_crystal"
FROM "planet_base_rates"
WHERE "planet_economies"."planet_id" = "planet_base_rates"."planet_id";
