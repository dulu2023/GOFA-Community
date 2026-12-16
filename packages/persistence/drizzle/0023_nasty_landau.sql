CREATE TABLE "player_blueprint_items" (
	"player_id" text NOT NULL,
	"type" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"rule_version" text NOT NULL,
	CONSTRAINT "player_blueprint_items_player_id_type_pk" PRIMARY KEY("player_id","type"),
	CONSTRAINT "player_blueprint_items_count_check" CHECK ("player_blueprint_items"."count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "scan_missions" (
	"id" text PRIMARY KEY NOT NULL,
	"planet_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"scanning_array_id" text NOT NULL,
	"scan_type" text NOT NULL,
	"mission_type" text NOT NULL,
	"status" text NOT NULL,
	"fleet_id" text,
	"reward" jsonb NOT NULL,
	"discovered_at" timestamp with time zone NOT NULL,
	"completes_at" timestamp with time zone,
	"terminal_at" timestamp with time zone,
	"rule_version" text NOT NULL,
	CONSTRAINT "scan_missions_scan_type_check" CHECK ("scan_missions"."scan_type" in ('quick', 'deep')),
	CONSTRAINT "scan_missions_type_check" CHECK ("scan_missions"."mission_type" in ('resource', 'pirate', 'special')),
	CONSTRAINT "scan_missions_status_check" CHECK ("scan_missions"."status" in ('discovered', 'inProgress', 'completed', 'claimed', 'dropped'))
);
--> statement-breakpoint
ALTER TABLE "planet_technologies" DROP CONSTRAINT "planet_technologies_type_check";--> statement-breakpoint
ALTER TABLE "planet_technologies" ADD COLUMN "structure_id" text;--> statement-breakpoint
ALTER TABLE "planet_technologies" ADD COLUMN "slot_index" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "planet_technologies"
SET "type" = CASE "type"
	WHEN 'siloTechnology' THEN 'planetaryStorage'
	WHEN 'extractionOptimization' THEN 'metalExtraction'
	WHEN 'planetaryFortification' THEN 'shipDefense'
	ELSE "type"
END
WHERE "type" IN ('siloTechnology', 'extractionOptimization', 'planetaryFortification');--> statement-breakpoint
DELETE FROM "planet_technologies" WHERE "type" = 'signalAnalysis';--> statement-breakpoint
WITH ranked_technologies AS (
	SELECT "planet_id", "type",
		row_number() over (PARTITION BY "planet_id" ORDER BY "type") AS rank
	FROM "planet_technologies"
), ranked_laboratories AS (
	SELECT "planet_id", "id",
		row_number() over (PARTITION BY "planet_id" ORDER BY "slot_index", "id") AS rank
	FROM "planet_structures"
	WHERE "type" = 'laboratory'
)
UPDATE "planet_technologies" AS technology
SET "structure_id" = laboratory."id"
FROM ranked_technologies AS ranked
INNER JOIN ranked_laboratories AS laboratory
	ON laboratory."planet_id" = ranked."planet_id" AND laboratory.rank = ranked.rank
WHERE technology."planet_id" = ranked."planet_id" AND technology."type" = ranked."type";--> statement-breakpoint
DELETE FROM "planet_technologies" WHERE "structure_id" IS NULL;--> statement-breakpoint
ALTER TABLE "planet_technologies" ALTER COLUMN "structure_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "player_blueprint_items" ADD CONSTRAINT "player_blueprint_items_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD CONSTRAINT "scan_missions_planet_id_planets_id_fk" FOREIGN KEY ("planet_id") REFERENCES "public"."planets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD CONSTRAINT "scan_missions_actor_id_players_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD CONSTRAINT "scan_missions_scanning_array_id_planet_structures_id_fk" FOREIGN KEY ("scanning_array_id") REFERENCES "public"."planet_structures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD CONSTRAINT "scan_missions_fleet_id_fleets_id_fk" FOREIGN KEY ("fleet_id") REFERENCES "public"."fleets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "scan_missions_active_planet_unique" ON "scan_missions" USING btree ("planet_id") WHERE "scan_missions"."status" in ('discovered', 'inProgress', 'completed');--> statement-breakpoint
CREATE INDEX "scan_missions_actor_status_idx" ON "scan_missions" USING btree ("actor_id","status");--> statement-breakpoint
ALTER TABLE "planet_technologies" ADD CONSTRAINT "planet_technologies_structure_id_planet_structures_id_fk" FOREIGN KEY ("structure_id") REFERENCES "public"."planet_structures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "planet_technologies_structure_slot_unique" ON "planet_technologies" USING btree ("structure_id","slot_index");--> statement-breakpoint
ALTER TABLE "planet_technologies" ADD CONSTRAINT "planet_technologies_slot_check" CHECK ("planet_technologies"."slot_index" >= 0);--> statement-breakpoint
ALTER TABLE "planet_technologies" ADD CONSTRAINT "planet_technologies_type_check" CHECK ("planet_technologies"."type" in ('metalExtraction', 'gasExtraction', 'crystalExtraction', 'planetaryStorage', 'shipDefense'));
