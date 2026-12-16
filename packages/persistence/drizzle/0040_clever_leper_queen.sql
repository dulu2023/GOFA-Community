ALTER TABLE "battle_engagement_participants" DROP CONSTRAINT "battle_engagement_participants_engagement_id_order_id_pk";--> statement-breakpoint
ALTER TABLE "battle_engagement_participants" ALTER COLUMN "order_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "battle_engagement_participants" ADD COLUMN "participant_id" text;--> statement-breakpoint
UPDATE "battle_engagement_participants"
SET "participant_id" = md5("engagement_id" || ':' || "fleet_id" || ':' || coalesce("order_id", 'defender'));--> statement-breakpoint
ALTER TABLE "battle_engagement_participants" ALTER COLUMN "participant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "battle_engagement_participants" ADD CONSTRAINT "battle_engagement_participants_participant_id_pk" PRIMARY KEY ("participant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "battle_participants_engagement_fleet_idx" ON "battle_engagement_participants" USING btree ("engagement_id","fleet_id");
