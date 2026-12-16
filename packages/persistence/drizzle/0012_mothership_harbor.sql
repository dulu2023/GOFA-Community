CREATE TABLE "battle_engagement_phases" (
	"engagement_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"phase" text NOT NULL,
	"attacker_losses" jsonb NOT NULL,
	"defender_losses" jsonb NOT NULL,
	"outcome" text NOT NULL,
	"committed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "battle_engagement_phases_engagement_id_sequence_pk" PRIMARY KEY("engagement_id","sequence"),
	CONSTRAINT "battle_engagement_phases_sequence_check" CHECK ("battle_engagement_phases"."sequence" >= 0),
	CONSTRAINT "battle_engagement_phases_phase_check" CHECK ("battle_engagement_phases"."phase" in ('ship', 'bombardment', 'ground', 'occupation'))
);
--> statement-breakpoint
CREATE TABLE "battle_engagements" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"target_planet_id" text NOT NULL,
	"attacker_fleet_id" text NOT NULL,
	"attacker_id" text NOT NULL,
	"defender_id" text,
	"status" text NOT NULL,
	"current_phase" text NOT NULL,
	"next_phase_at" timestamp with time zone,
	"attacker_ships" jsonb NOT NULL,
	"defender_ships" jsonb NOT NULL,
	"ground_attack" integer NOT NULL,
	"ground_defense" integer NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"rule_version" text NOT NULL,
	"seed" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "battle_engagements_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "battle_engagements_status_check" CHECK ("battle_engagements"."status" in ('active', 'resolved', 'interrupted')),
	CONSTRAINT "battle_engagements_phase_check" CHECK ("battle_engagements"."current_phase" in ('ship', 'bombardment', 'ground', 'occupation')),
	CONSTRAINT "battle_engagements_counts_check" CHECK ("battle_engagements"."ground_attack" >= 0 and "battle_engagements"."ground_defense" >= 0 and "battle_engagements"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "motherships" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"anchorage_planet_id" text,
	"state" text NOT NULL,
	"state_version" integer DEFAULT 0 NOT NULL,
	"core_level" integer DEFAULT 1 NOT NULL,
	"harbor_level" integer DEFAULT 1 NOT NULL,
	"shield_level" integer DEFAULT 1 NOT NULL,
	"jump_cooldown_ends_at" timestamp with time zone,
	"harbor_posture" text DEFAULT 'sheltered' NOT NULL,
	"pending_harbor_posture" text,
	"harbor_posture_completes_at" timestamp with time zone,
	"shield_state" text DEFAULT 'inactive' NOT NULL,
	"shield_activates_at" timestamp with time zone,
	"shield_ends_at" timestamp with time zone,
	"shield_cooldown_ends_at" timestamp with time zone,
	"recovery_protection_ends_at" timestamp with time zone,
	"last_lost_anchorage_x" double precision,
	"last_lost_anchorage_y" double precision,
	"last_lost_anchorage_at" timestamp with time zone,
	"evacuation_event_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "motherships_state_check" CHECK ("motherships"."state" in ('anchored', 'jumping', 'evacuating', 'evacuation_wait', 'exiled')),
	CONSTRAINT "motherships_anchorage_state_check" CHECK (("motherships"."state" = 'anchored') = ("motherships"."anchorage_planet_id" is not null)),
	CONSTRAINT "motherships_levels_check" CHECK ("motherships"."core_level" > 0 and "motherships"."harbor_level" > 0 and "motherships"."shield_level" > 0),
	CONSTRAINT "motherships_state_version_check" CHECK ("motherships"."state_version" >= 0),
	CONSTRAINT "motherships_harbor_posture_check" CHECK ("motherships"."harbor_posture" in ('sheltered', 'defending')),
	CONSTRAINT "motherships_pending_posture_check" CHECK ("motherships"."pending_harbor_posture" is null or "motherships"."pending_harbor_posture" in ('sheltered', 'defending')),
	CONSTRAINT "motherships_shield_state_check" CHECK ("motherships"."shield_state" in ('inactive', 'preparing', 'active'))
);
--> statement-breakpoint
ALTER TABLE "fleets" ALTER COLUMN "system_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN "harbor_owner_id" text;--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN "harbor_berth_cost" integer;--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN "harbor_rule_version" text;--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "credits" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "experience_progress_ppm" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "battle_engagement_phases" ADD CONSTRAINT "battle_engagement_phases_engagement_id_battle_engagements_id_fk" FOREIGN KEY ("engagement_id") REFERENCES "public"."battle_engagements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "battle_engagements" ADD CONSTRAINT "battle_engagements_order_id_fleet_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."fleet_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "battle_engagements" ADD CONSTRAINT "battle_engagements_target_planet_id_planets_id_fk" FOREIGN KEY ("target_planet_id") REFERENCES "public"."planets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "battle_engagements" ADD CONSTRAINT "battle_engagements_attacker_fleet_id_fleets_id_fk" FOREIGN KEY ("attacker_fleet_id") REFERENCES "public"."fleets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "battle_engagements" ADD CONSTRAINT "battle_engagements_attacker_id_players_id_fk" FOREIGN KEY ("attacker_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "battle_engagements" ADD CONSTRAINT "battle_engagements_defender_id_players_id_fk" FOREIGN KEY ("defender_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "motherships" ADD CONSTRAINT "motherships_owner_id_players_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "motherships" ADD CONSTRAINT "motherships_anchorage_planet_id_planets_id_fk" FOREIGN KEY ("anchorage_planet_id") REFERENCES "public"."planets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "battle_engagements_active_target_idx" ON "battle_engagements" USING btree ("target_planet_id") WHERE "battle_engagements"."status" = 'active';--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_harbor_owner_id_motherships_owner_id_fk" FOREIGN KEY ("harbor_owner_id") REFERENCES "public"."motherships"("owner_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_status_check" CHECK ("fleets"."status" in ('idle', 'traveling', 'docked', 'destroyed'));--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_harbor_fields_check" CHECK (("fleets"."harbor_owner_id" is null and "fleets"."harbor_berth_cost" is null and "fleets"."harbor_rule_version" is null) or ("fleets"."harbor_owner_id" is not null and "fleets"."harbor_berth_cost" > 0 and "fleets"."harbor_rule_version" is not null));--> statement-breakpoint
INSERT INTO "motherships" (
	"owner_id",
	"anchorage_planet_id",
	"state"
)
SELECT
	"players"."id",
	"anchorage"."planet_id",
	CASE WHEN "anchorage"."planet_id" IS NULL THEN 'exiled' ELSE 'anchored' END
FROM "players"
LEFT JOIN LATERAL (
	SELECT "planets"."id" AS "planet_id"
	FROM "planets"
	INNER JOIN "systems" ON "systems"."id" = "planets"."system_id"
	WHERE "planets"."owner_id" = "players"."id"
		AND "systems"."kind" = 'public'
	ORDER BY "systems"."id", "planets"."id"
	LIMIT 1
) AS "anchorage" ON true
ON CONFLICT ("owner_id") DO NOTHING;
