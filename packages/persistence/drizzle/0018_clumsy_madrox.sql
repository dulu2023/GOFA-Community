CREATE TABLE "planet_technologies" (
	"planet_id" text NOT NULL,
	"type" text NOT NULL,
	"level" integer NOT NULL,
	"rule_version" text NOT NULL,
	CONSTRAINT "planet_technologies_planet_id_type_pk" PRIMARY KEY("planet_id","type"),
	CONSTRAINT "planet_technologies_level_check" CHECK ("planet_technologies"."level" between 1 and 20),
	CONSTRAINT "planet_technologies_type_check" CHECK ("planet_technologies"."type" in ('siloTechnology', 'extractionOptimization', 'planetaryFortification', 'signalAnalysis'))
);
--> statement-breakpoint
CREATE TABLE "player_blueprints" (
	"player_id" text NOT NULL,
	"type" text NOT NULL,
	"acquired_at" timestamp with time zone NOT NULL,
	"rule_version" text NOT NULL,
	CONSTRAINT "player_blueprints_player_id_type_pk" PRIMARY KEY("player_id","type")
);
--> statement-breakpoint
CREATE TABLE "player_godstones" (
	"player_id" text NOT NULL,
	"type" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"rule_version" text NOT NULL,
	CONSTRAINT "player_godstones_player_id_type_pk" PRIMARY KEY("player_id","type"),
	CONSTRAINT "player_godstones_count_check" CHECK ("player_godstones"."count" >= 0),
	CONSTRAINT "player_godstones_type_check" CHECK ("player_godstones"."type" in ('redGodstone', 'yellowGodstone', 'blueGodstone'))
);
--> statement-breakpoint
CREATE TABLE "structure_function_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"planet_id" text NOT NULL,
	"structure_id" text NOT NULL,
	"structure_type" text NOT NULL,
	"kind" text NOT NULL,
	"item_key" text NOT NULL,
	"quantity" integer NOT NULL,
	"target_level" integer,
	"status" text NOT NULL,
	"paid_cost" jsonb NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"completes_at" timestamp with time zone NOT NULL,
	"idempotency_key" text NOT NULL,
	"rule_version" text NOT NULL,
	CONSTRAINT "structure_function_jobs_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "structure_function_jobs_quantity_check" CHECK ("structure_function_jobs"."quantity" between 1 and 100),
	CONSTRAINT "structure_function_jobs_target_level_check" CHECK ("structure_function_jobs"."target_level" is null or "structure_function_jobs"."target_level" between 1 and 20),
	CONSTRAINT "structure_function_jobs_status_check" CHECK ("structure_function_jobs"."status" in ('scheduled', 'resolving', 'resolved', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "battle_engagements" DROP CONSTRAINT "battle_engagements_counts_check";
--> statement-breakpoint
ALTER TABLE "battle_engagements" ADD COLUMN "defender_defense_ppm" integer DEFAULT 10000 NOT NULL;
--> statement-breakpoint
ALTER TABLE "planet_technologies" ADD CONSTRAINT "planet_technologies_planet_id_planets_id_fk" FOREIGN KEY ("planet_id") REFERENCES "public"."planets"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "player_blueprints" ADD CONSTRAINT "player_blueprints_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "player_godstones" ADD CONSTRAINT "player_godstones_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD CONSTRAINT "structure_function_jobs_planet_id_planets_id_fk" FOREIGN KEY ("planet_id") REFERENCES "public"."planets"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "structure_function_jobs_planet_status_idx" ON "structure_function_jobs" USING btree ("planet_id","status","completes_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "structure_function_jobs_active_structure_idx" ON "structure_function_jobs" USING btree ("structure_id") WHERE "structure_function_jobs"."status" in ('scheduled', 'resolving');
--> statement-breakpoint
ALTER TABLE "battle_engagements" ADD CONSTRAINT "battle_engagements_counts_check" CHECK ("battle_engagements"."ground_attack" >= 0 and "battle_engagements"."ground_defense" >= 0 and "battle_engagements"."defender_defense_ppm" >= 10000 and "battle_engagements"."version" >= 0);
