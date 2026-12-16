CREATE TABLE "commander_seasons" (
	"id" text PRIMARY KEY NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"rule_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commander_seasons_window_check" CHECK ("commander_seasons"."starts_at" < "commander_seasons"."ends_at"),
	CONSTRAINT "commander_seasons_duration_check" CHECK ("commander_seasons"."ends_at" = "commander_seasons"."starts_at" + interval '90 days'),
	CONSTRAINT "commander_seasons_status_check" CHECK ("commander_seasons"."status" in ('active', 'closed')),
	CONSTRAINT "commander_seasons_rule_version_check" CHECK (char_length("commander_seasons"."rule_version") > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "commander_seasons_one_active_idx" ON "commander_seasons" USING btree ("status") WHERE "commander_seasons"."status" = 'active';
--> statement-breakpoint
INSERT INTO "commander_seasons" ("id", "starts_at", "ends_at", "status", "rule_version")
VALUES (
  'season-initial-0032',
  date_trunc('day', current_timestamp),
  date_trunc('day', current_timestamp) + interval '90 days',
  'active',
  'season-xp-1'
);
--> statement-breakpoint
ALTER TABLE "players" DROP CONSTRAINT "players_total_xp_units_check";
--> statement-breakpoint
ALTER TABLE "players" DROP CONSTRAINT "players_commander_level_check";
--> statement-breakpoint
WITH normalized AS (
  SELECT
    source.id,
    source.old_level,
    source.capped_xp,
    (
      SELECT max(level)::integer
      FROM generate_series(1, 50) AS level
      WHERE ((level - 1) * (3868 + 134 * (level - 2)) / 2) <= source.capped_xp
    ) AS recalculated_level
  FROM (
    SELECT id, commander_level AS old_level, least(total_xp_units, 252350) AS capped_xp
    FROM players
  ) AS source
)
UPDATE "players"
SET
  "total_xp_units" = normalized.capped_xp,
  "commander_level" = normalized.recalculated_level,
  "unspent_commander_points" = least(
    "players"."unspent_commander_points" + greatest(normalized.recalculated_level - normalized.old_level, 0),
    normalized.recalculated_level - 1
  )
FROM normalized
WHERE "players"."id" = normalized.id;
--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "commander_season_id" text;
--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "commander_state_version" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_total_xp_units_check" CHECK ("players"."total_xp_units" between 0 and 252350);
--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_commander_level_check" CHECK ("players"."commander_level" between 1 and 50);
--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_commander_level_xp_check" CHECK (
  "players"."total_xp_units" >= (("players"."commander_level" - 1) * (3868 + 134 * ("players"."commander_level" - 2)) / 2)
  AND ("players"."commander_level" = 50 OR "players"."total_xp_units" < ("players"."commander_level" * (3868 + 134 * ("players"."commander_level" - 1)) / 2))
);
--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_unspent_commander_points_level_check" CHECK ("players"."unspent_commander_points" <= "players"."commander_level" - 1);
--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_commander_state_version_check" CHECK ("players"."commander_state_version" >= 0);
--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_commander_season_id_commander_seasons_id_fk" FOREIGN KEY ("commander_season_id") REFERENCES "public"."commander_seasons"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "commander_xp_events" (
	"player_id" text NOT NULL,
	"season_id" text NOT NULL,
	"event_id" text NOT NULL,
	"input_fingerprint" text NOT NULL,
	"xp_rule_version" text NOT NULL,
	"event_kind" text NOT NULL,
	"repeat_key" text NOT NULL,
	"base_xp" integer NOT NULL,
	"band_base_xp" integer NOT NULL,
	"eligible_for_catch_up" boolean NOT NULL,
	"awarded_xp" integer NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"awarded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "commander_xp_events_event_id_check" CHECK (char_length("commander_xp_events"."event_id") > 0),
	CONSTRAINT "commander_xp_events_input_fingerprint_check" CHECK (char_length("commander_xp_events"."input_fingerprint") = 64),
	CONSTRAINT "commander_xp_events_rule_version_check" CHECK (char_length("commander_xp_events"."xp_rule_version") > 0),
	CONSTRAINT "commander_xp_events_event_kind_check" CHECK (char_length("commander_xp_events"."event_kind") > 0),
	CONSTRAINT "commander_xp_events_repeat_key_check" CHECK (char_length("commander_xp_events"."repeat_key") > 0),
	CONSTRAINT "commander_xp_events_base_xp_check" CHECK ("commander_xp_events"."base_xp" >= 0),
	CONSTRAINT "commander_xp_events_band_base_xp_check" CHECK ("commander_xp_events"."band_base_xp" > 0),
	CONSTRAINT "commander_xp_events_awarded_xp_check" CHECK ("commander_xp_events"."awarded_xp" >= 0)
);
--> statement-breakpoint
ALTER TABLE "commander_xp_events" ADD CONSTRAINT "commander_xp_events_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "commander_xp_events" ADD CONSTRAINT "commander_xp_events_season_id_commander_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."commander_seasons"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "commander_xp_events_player_event_unique" ON "commander_xp_events" USING btree ("player_id", "event_id");
--> statement-breakpoint
CREATE INDEX "commander_xp_events_repeat_history_idx" ON "commander_xp_events" USING btree ("player_id", "season_id", "repeat_key", "awarded_at");
--> statement-breakpoint
CREATE TABLE "commander_season_records" (
	"player_id" text NOT NULL,
	"season_id" text NOT NULL,
	"final_level" integer NOT NULL,
	"final_total_xp_units" integer NOT NULL,
	"final_state_version" integer NOT NULL,
	"memorial_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"archived_at" timestamp with time zone NOT NULL,
	CONSTRAINT "commander_season_records_player_season_pk" PRIMARY KEY("player_id","season_id"),
	CONSTRAINT "commander_season_records_level_check" CHECK ("commander_season_records"."final_level" between 1 and 50),
	CONSTRAINT "commander_season_records_total_xp_check" CHECK ("commander_season_records"."final_total_xp_units" between 0 and 252350),
	CONSTRAINT "commander_season_records_state_version_check" CHECK ("commander_season_records"."final_state_version" >= 0)
);
--> statement-breakpoint
ALTER TABLE "commander_season_records" ADD CONSTRAINT "commander_season_records_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "commander_season_records" ADD CONSTRAINT "commander_season_records_season_id_commander_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."commander_seasons"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "commander_skill_allocations" (
	"player_id" text NOT NULL,
	"season_id" text NOT NULL,
	"skill_key" text NOT NULL,
	"points" integer NOT NULL,
	CONSTRAINT "commander_skill_allocations_player_season_skill_pk" PRIMARY KEY("player_id","season_id","skill_key"),
	CONSTRAINT "commander_skill_allocations_skill_key_check" CHECK (char_length("commander_skill_allocations"."skill_key") > 0),
	CONSTRAINT "commander_skill_allocations_points_check" CHECK ("commander_skill_allocations"."points" > 0)
);
--> statement-breakpoint
ALTER TABLE "commander_skill_allocations" ADD CONSTRAINT "commander_skill_allocations_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "commander_skill_allocations" ADD CONSTRAINT "commander_skill_allocations_season_id_commander_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."commander_seasons"("id") ON DELETE restrict ON UPDATE no action;
