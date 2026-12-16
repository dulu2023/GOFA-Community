CREATE TABLE "planet_garrison_ships" (
	"planet_id" text NOT NULL,
	"ship_model" text NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "planet_garrison_ships_planet_id_ship_model_pk" PRIMARY KEY("planet_id","ship_model")
);
--> statement-breakpoint
CREATE TABLE "planet_garrisons" (
	"planet_id" text PRIMARY KEY NOT NULL,
	"troops" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "planet_garrison_ships" ADD CONSTRAINT "planet_garrison_ships_planet_id_planet_garrisons_planet_id_fk" FOREIGN KEY ("planet_id") REFERENCES "public"."planet_garrisons"("planet_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planet_garrisons" ADD CONSTRAINT "planet_garrisons_planet_id_planets_id_fk" FOREIGN KEY ("planet_id") REFERENCES "public"."planets"("id") ON DELETE cascade ON UPDATE no action;