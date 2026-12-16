CREATE TABLE "fleet_order_legs" (
	"order_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"mode" text NOT NULL,
	"from_system_id" text NOT NULL,
	"to_system_id" text NOT NULL,
	"via_planet_id" text,
	"duration_ms" integer NOT NULL,
	CONSTRAINT "fleet_order_legs_order_id_sequence_pk" PRIMARY KEY("order_id","sequence")
);
--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN "stationed_planet_id" text;--> statement-breakpoint
UPDATE "fleets"
SET "stationed_planet_id" = (
	SELECT "planets"."id"
	FROM "planets"
	WHERE "planets"."system_id" = "fleets"."system_id"
		AND "planets"."owner_id" = "fleets"."owner_id"
	ORDER BY "planets"."id"
	LIMIT 1
)
WHERE "fleets"."stationed_planet_id" IS NULL
	AND "fleets"."status" = 'idle';--> statement-breakpoint
ALTER TABLE "fleet_order_legs" ADD CONSTRAINT "fleet_order_legs_order_id_fleet_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."fleet_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleet_order_legs" ADD CONSTRAINT "fleet_order_legs_from_system_id_systems_id_fk" FOREIGN KEY ("from_system_id") REFERENCES "public"."systems"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleet_order_legs" ADD CONSTRAINT "fleet_order_legs_to_system_id_systems_id_fk" FOREIGN KEY ("to_system_id") REFERENCES "public"."systems"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleet_order_legs" ADD CONSTRAINT "fleet_order_legs_via_planet_id_planets_id_fk" FOREIGN KEY ("via_planet_id") REFERENCES "public"."planets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_stationed_planet_id_planets_id_fk" FOREIGN KEY ("stationed_planet_id") REFERENCES "public"."planets"("id") ON DELETE set null ON UPDATE no action;
