CREATE TABLE "coordinated_attack_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"attack_id" text NOT NULL,
	"player_id" text NOT NULL,
	"fleet_id" text NOT NULL,
	"order_id" text,
	"shortest_eta_at" timestamp with time zone NOT NULL,
	"synchronized_eta_at" timestamp with time zone NOT NULL,
	"route_snapshot" jsonb NOT NULL,
	"status" text DEFAULT 'joined' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coordinated_attack_entries_status_check" CHECK ("coordinated_attack_entries"."status" in ('joined', 'left', 'locked', 'resolving', 'completed', 'rejected')),
	CONSTRAINT "coordinated_attack_entries_version_check" CHECK ("coordinated_attack_entries"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "coordinated_attack_invites" (
	"id" text PRIMARY KEY NOT NULL,
	"attack_id" text NOT NULL,
	"invitee_player_id" text NOT NULL,
	"invited_by_player_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coordinated_attack_invites_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "coordinated_attack_invites_status_check" CHECK ("coordinated_attack_invites"."status" in ('pending', 'accepted', 'withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "coordinated_attacks" (
	"id" text PRIMARY KEY NOT NULL,
	"creator_id" text NOT NULL,
	"target_planet_id" text NOT NULL,
	"combat_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"idempotency_key" text NOT NULL,
	"rule_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coordinated_attacks_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "coordinated_attacks_status_check" CHECK ("coordinated_attacks"."status" in ('scheduled', 'locked', 'resolving', 'completed', 'cancelled')),
	CONSTRAINT "coordinated_attacks_version_check" CHECK ("coordinated_attacks"."version" >= 0)
);
--> statement-breakpoint
ALTER TABLE "coordinated_attack_entries" ADD CONSTRAINT "coordinated_attack_entries_attack_id_coordinated_attacks_id_fk" FOREIGN KEY ("attack_id") REFERENCES "public"."coordinated_attacks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coordinated_attack_entries" ADD CONSTRAINT "coordinated_attack_entries_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coordinated_attack_entries" ADD CONSTRAINT "coordinated_attack_entries_fleet_id_fleets_id_fk" FOREIGN KEY ("fleet_id") REFERENCES "public"."fleets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coordinated_attack_entries" ADD CONSTRAINT "coordinated_attack_entries_order_id_fleet_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."fleet_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coordinated_attack_invites" ADD CONSTRAINT "coordinated_attack_invites_attack_id_coordinated_attacks_id_fk" FOREIGN KEY ("attack_id") REFERENCES "public"."coordinated_attacks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coordinated_attack_invites" ADD CONSTRAINT "coordinated_attack_invites_invitee_player_id_players_id_fk" FOREIGN KEY ("invitee_player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coordinated_attack_invites" ADD CONSTRAINT "coordinated_attack_invites_invited_by_player_id_players_id_fk" FOREIGN KEY ("invited_by_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coordinated_attacks" ADD CONSTRAINT "coordinated_attacks_creator_id_players_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coordinated_attacks" ADD CONSTRAINT "coordinated_attacks_target_planet_id_planets_id_fk" FOREIGN KEY ("target_planet_id") REFERENCES "public"."planets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "coordinated_attack_entries_attack_fleet_unique" ON "coordinated_attack_entries" USING btree ("attack_id","fleet_id");--> statement-breakpoint
CREATE UNIQUE INDEX "coordinated_attack_entries_active_fleet_unique" ON "coordinated_attack_entries" USING btree ("fleet_id") WHERE "coordinated_attack_entries"."status" in ('joined', 'locked', 'resolving');--> statement-breakpoint
CREATE UNIQUE INDEX "coordinated_attack_invites_attack_player_unique" ON "coordinated_attack_invites" USING btree ("attack_id","invitee_player_id");--> statement-breakpoint
CREATE INDEX "coordinated_attacks_target_combat_idx" ON "coordinated_attacks" USING btree ("target_planet_id","combat_at");