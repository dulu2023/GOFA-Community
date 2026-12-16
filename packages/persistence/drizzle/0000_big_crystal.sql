CREATE TABLE "due_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"entity_id" text NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"lease_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "espionage_orders" (
	"id" text PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"target_planet_id" text NOT NULL,
	"drone_count" integer NOT NULL,
	"attacker_scan_level" integer NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"idempotency_key" text NOT NULL,
	CONSTRAINT "espionage_orders_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "fleet_order_units" (
	"order_id" text NOT NULL,
	"unit_type" text NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "fleet_order_units_order_id_unit_type_pk" PRIMARY KEY("order_id","unit_type")
);
--> statement-breakpoint
CREATE TABLE "fleet_orders" (
	"id" text PRIMARY KEY NOT NULL,
	"fleet_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"kind" text NOT NULL,
	"origin_planet_id" text NOT NULL,
	"target_planet_id" text NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"idempotency_key" text NOT NULL,
	CONSTRAINT "fleet_orders_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "fleet_ships" (
	"fleet_id" text NOT NULL,
	"ship_model" text NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "fleet_ships_fleet_id_ship_model_pk" PRIMARY KEY("fleet_id","ship_model")
);
--> statement-breakpoint
CREATE TABLE "fleets" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"carrier_model" text NOT NULL,
	"capacity" integer NOT NULL,
	"system_id" text NOT NULL,
	"status" text NOT NULL,
	"troops" integer NOT NULL,
	"cargo_metal" integer NOT NULL,
	"cargo_gas" integer NOT NULL,
	"cargo_crystal" integer NOT NULL,
	"current_target_id" text,
	"due_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "invites" (
	"id" text PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"player_id" text NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invites_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"entity_id" text NOT NULL,
	"event_version" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "planet_economies" (
	"planet_id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"per_hour_metal" integer NOT NULL,
	"per_hour_gas" integer NOT NULL,
	"per_hour_crystal" integer NOT NULL,
	"inventory_metal" integer NOT NULL,
	"inventory_gas" integer NOT NULL,
	"inventory_crystal" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "planets" (
	"id" text PRIMARY KEY NOT NULL,
	"system_id" text NOT NULL,
	"name" text NOT NULL,
	"owner_id" text,
	"planet_type" text NOT NULL,
	"species_bonus_species" text NOT NULL,
	"species_bonus_value" double precision NOT NULL,
	"slots" integer NOT NULL,
	"efficiency" integer NOT NULL,
	"abundance_metal" double precision NOT NULL,
	"abundance_gas" double precision NOT NULL,
	"abundance_crystal" double precision NOT NULL,
	"citadel_type" text
);
--> statement-breakpoint
CREATE TABLE "players" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"species" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "processed_commands" (
	"idempotency_key" text PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"response_version" text NOT NULL,
	"response" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "report_participants" (
	"report_id" text NOT NULL,
	"player_id" text NOT NULL,
	CONSTRAINT "report_participants_report_id_player_id_pk" PRIMARY KEY("report_id","player_id")
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" text PRIMARY KEY NOT NULL,
	"category" text NOT NULL,
	"order_id" text NOT NULL,
	"rule_version" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "systems" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"x" double precision NOT NULL,
	"y" double precision NOT NULL
);
--> statement-breakpoint
ALTER TABLE "espionage_orders" ADD CONSTRAINT "espionage_orders_actor_id_players_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "espionage_orders" ADD CONSTRAINT "espionage_orders_target_planet_id_planets_id_fk" FOREIGN KEY ("target_planet_id") REFERENCES "public"."planets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleet_order_units" ADD CONSTRAINT "fleet_order_units_order_id_fleet_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."fleet_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleet_orders" ADD CONSTRAINT "fleet_orders_fleet_id_fleets_id_fk" FOREIGN KEY ("fleet_id") REFERENCES "public"."fleets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleet_orders" ADD CONSTRAINT "fleet_orders_actor_id_players_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleet_orders" ADD CONSTRAINT "fleet_orders_origin_planet_id_planets_id_fk" FOREIGN KEY ("origin_planet_id") REFERENCES "public"."planets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleet_orders" ADD CONSTRAINT "fleet_orders_target_planet_id_planets_id_fk" FOREIGN KEY ("target_planet_id") REFERENCES "public"."planets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleet_ships" ADD CONSTRAINT "fleet_ships_fleet_id_fleets_id_fk" FOREIGN KEY ("fleet_id") REFERENCES "public"."fleets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_owner_id_players_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_system_id_systems_id_fk" FOREIGN KEY ("system_id") REFERENCES "public"."systems"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_current_target_id_planets_id_fk" FOREIGN KEY ("current_target_id") REFERENCES "public"."planets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planet_economies" ADD CONSTRAINT "planet_economies_planet_id_planets_id_fk" FOREIGN KEY ("planet_id") REFERENCES "public"."planets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planet_economies" ADD CONSTRAINT "planet_economies_owner_id_players_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planets" ADD CONSTRAINT "planets_system_id_systems_id_fk" FOREIGN KEY ("system_id") REFERENCES "public"."systems"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planets" ADD CONSTRAINT "planets_owner_id_players_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processed_commands" ADD CONSTRAINT "processed_commands_actor_id_players_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_participants" ADD CONSTRAINT "report_participants_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_participants" ADD CONSTRAINT "report_participants_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;