CREATE TABLE "battle_engagement_participants" (
	"engagement_id" text NOT NULL,
	"order_id" text NOT NULL,
	"fleet_id" text NOT NULL,
	"player_id" text NOT NULL,
	"alliance_id" text,
	"side" text NOT NULL,
	"arrival_at" timestamp with time zone NOT NULL,
	"ships_before" jsonb NOT NULL,
	"troops_before" integer NOT NULL,
	"ships_after" jsonb NOT NULL,
	"troops_after" integer NOT NULL,
	"effective_output" integer DEFAULT 0 NOT NULL,
	"terminal_action" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "battle_engagement_participants_engagement_id_order_id_pk" PRIMARY KEY("engagement_id","order_id"),
	CONSTRAINT "battle_participants_side_check" CHECK ("battle_engagement_participants"."side" in ('attacker', 'defender')),
	CONSTRAINT "battle_participants_counts_check" CHECK ("battle_engagement_participants"."troops_before" >= 0 and "battle_engagement_participants"."troops_after" >= 0 and "battle_engagement_participants"."effective_output" >= 0),
	CONSTRAINT "battle_participants_terminal_check" CHECK ("battle_engagement_participants"."terminal_action" is null or "battle_engagement_participants"."terminal_action" in ('stationed', 'returning', 'destroyed', 'spent', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "battle_engagement_participants" ADD CONSTRAINT "battle_engagement_participants_engagement_id_battle_engagements_id_fk" FOREIGN KEY ("engagement_id") REFERENCES "public"."battle_engagements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "battle_engagement_participants" ADD CONSTRAINT "battle_engagement_participants_order_id_fleet_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."fleet_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "battle_engagement_participants" ADD CONSTRAINT "battle_engagement_participants_fleet_id_fleets_id_fk" FOREIGN KEY ("fleet_id") REFERENCES "public"."fleets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "battle_engagement_participants" ADD CONSTRAINT "battle_engagement_participants_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "battle_participants_active_order_idx" ON "battle_engagement_participants" USING btree ("order_id") WHERE "battle_engagement_participants"."terminal_action" is null;
