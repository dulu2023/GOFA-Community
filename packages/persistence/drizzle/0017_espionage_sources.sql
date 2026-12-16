ALTER TABLE "espionage_orders" ADD COLUMN "source_planet_id" text;
ALTER TABLE "espionage_orders" ADD COLUMN "distance_efficiency_ppm" integer;
--> statement-breakpoint
UPDATE "espionage_orders"
SET "distance_efficiency_ppm" = 10000;
--> statement-breakpoint
UPDATE "processed_commands"
SET "response" = "processed_commands"."response" || jsonb_build_object(
  'sourcePlanetId', "espionage_orders"."source_planet_id",
  'distanceEfficiencyPpm', "espionage_orders"."distance_efficiency_ppm"
)
FROM "espionage_orders"
WHERE "processed_commands"."response_version" = 'espionage-order-1'
  AND "processed_commands"."response" ->> 'id' = "espionage_orders"."id";
--> statement-breakpoint
ALTER TABLE "espionage_orders" ALTER COLUMN "distance_efficiency_ppm" SET NOT NULL;
ALTER TABLE "espionage_orders" ADD CONSTRAINT "espionage_orders_source_planet_id_planets_id_fk"
  FOREIGN KEY ("source_planet_id") REFERENCES "public"."planets"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "espionage_orders" ADD CONSTRAINT "espionage_orders_distance_efficiency_check"
  CHECK ("distance_efficiency_ppm" between 2500 and 10000);
