ALTER TABLE "planet_economies" DROP CONSTRAINT "planet_economies_owner_id_players_id_fk";
--> statement-breakpoint
ALTER TABLE "planet_economies" ALTER COLUMN "owner_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "planet_economies" ADD CONSTRAINT "planet_economies_owner_id_players_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;