CREATE TABLE "alliance_members" (
	"player_id" text PRIMARY KEY NOT NULL,
	"alliance_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alliance_relations" (
	"from_alliance_id" text NOT NULL,
	"to_alliance_id" text NOT NULL,
	"relation" text NOT NULL,
	CONSTRAINT "alliance_relations_from_alliance_id_to_alliance_id_pk" PRIMARY KEY("from_alliance_id","to_alliance_id")
);
--> statement-breakpoint
CREATE TABLE "alliances" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"tag" text NOT NULL,
	"color" text NOT NULL,
	CONSTRAINT "alliances_tag_unique" UNIQUE("tag")
);
--> statement-breakpoint
ALTER TABLE "planet_garrisons" ADD COLUMN "spy_drones" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "alliance_members" ADD CONSTRAINT "alliance_members_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alliance_members" ADD CONSTRAINT "alliance_members_alliance_id_alliances_id_fk" FOREIGN KEY ("alliance_id") REFERENCES "public"."alliances"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alliance_relations" ADD CONSTRAINT "alliance_relations_from_alliance_id_alliances_id_fk" FOREIGN KEY ("from_alliance_id") REFERENCES "public"."alliances"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alliance_relations" ADD CONSTRAINT "alliance_relations_to_alliance_id_alliances_id_fk" FOREIGN KEY ("to_alliance_id") REFERENCES "public"."alliances"("id") ON DELETE cascade ON UPDATE no action;