CREATE TABLE "account_permanent_expansion_licenses" (
	"player_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"receipt_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_permanent_expansion_licenses_pk" PRIMARY KEY("player_id","ordinal"),
	CONSTRAINT "account_permanent_expansion_licenses_ordinal_check" CHECK ("account_permanent_expansion_licenses"."ordinal" between 1 and 4)
);
--> statement-breakpoint
CREATE TABLE "alliance_season_participants" (
	"alliance_id" text NOT NULL,
	"player_id" text NOT NULL,
	"season_id" text NOT NULL,
	"confirmed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "alliance_season_participants_alliance_player_season_pk" PRIMARY KEY("alliance_id","player_id","season_id")
);
--> statement-breakpoint
CREATE TABLE "expansion_license_purchase_receipts" (
	"id" text PRIMARY KEY NOT NULL,
	"player_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"input_fingerprint" text NOT NULL,
	"kind" text NOT NULL,
	"season_id" text,
	"ordinal" integer NOT NULL,
	"quote_version" text NOT NULL,
	"quote_fingerprint" text NOT NULL,
	"credit_price" integer NOT NULL,
	"credential_price" integer NOT NULL,
	"credits_spent" integer NOT NULL,
	"credentials_spent" integer NOT NULL,
	"max_credits_to_spend" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expansion_license_receipts_kind_check" CHECK ("expansion_license_purchase_receipts"."kind" in ('permanent', 'seasonal')),
	CONSTRAINT "expansion_license_receipts_ordinal_check" CHECK ("expansion_license_purchase_receipts"."ordinal" between 1 and 4),
	CONSTRAINT "expansion_license_receipts_input_fingerprint_check" CHECK (char_length("expansion_license_purchase_receipts"."input_fingerprint") = 64),
	CONSTRAINT "expansion_license_receipts_quote_fingerprint_check" CHECK (char_length("expansion_license_purchase_receipts"."quote_fingerprint") = 64),
	CONSTRAINT "expansion_license_receipts_prices_check" CHECK ("expansion_license_purchase_receipts"."credit_price" >= 0 and "expansion_license_purchase_receipts"."credential_price" > 0),
	CONSTRAINT "expansion_license_receipts_spend_check" CHECK ("expansion_license_purchase_receipts"."credits_spent" >= 0 and "expansion_license_purchase_receipts"."credentials_spent" >= 0 and "expansion_license_purchase_receipts"."max_credits_to_spend" >= 0),
	CONSTRAINT "expansion_license_receipts_scope_check" CHECK (("expansion_license_purchase_receipts"."kind" = 'permanent' and "expansion_license_purchase_receipts"."season_id" is null)
        or ("expansion_license_purchase_receipts"."kind" = 'seasonal' and "expansion_license_purchase_receipts"."season_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "player_season_states" (
	"player_id" text NOT NULL,
	"season_id" text NOT NULL,
	"status" text DEFAULT 'dormant' NOT NULL,
	"credential_balance" integer DEFAULT 0 NOT NULL,
	"commander_level" integer DEFAULT 1 NOT NULL,
	"total_xp_units" integer DEFAULT 0 NOT NULL,
	"unspent_commander_points" integer DEFAULT 0 NOT NULL,
	"assigned_region_id" text,
	"initial_planet_id" text,
	"state_version" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "player_season_states_player_season_pk" PRIMARY KEY("player_id","season_id"),
	CONSTRAINT "player_season_states_status_check" CHECK ("player_season_states"."status" in ('dormant', 'enrolled', 'active', 'settled')),
	CONSTRAINT "player_season_states_credential_check" CHECK ("player_season_states"."credential_balance" >= 0),
	CONSTRAINT "player_season_states_total_xp_check" CHECK ("player_season_states"."total_xp_units" between 0 and 252350),
	CONSTRAINT "player_season_states_commander_level_check" CHECK ("player_season_states"."commander_level" between 1 and 50),
	CONSTRAINT "player_season_states_unspent_points_check" CHECK ("player_season_states"."unspent_commander_points" >= 0),
	CONSTRAINT "player_season_states_level_xp_check" CHECK ("player_season_states"."total_xp_units" >= (("player_season_states"."commander_level" - 1) * (3868 + 134 * ("player_season_states"."commander_level" - 2)) / 2)
        and ("player_season_states"."commander_level" = 50 or "player_season_states"."total_xp_units" < ("player_season_states"."commander_level" * (3868 + 134 * ("player_season_states"."commander_level" - 1)) / 2))),
	CONSTRAINT "player_season_states_unspent_level_check" CHECK ("player_season_states"."unspent_commander_points" <= "player_season_states"."commander_level" - 1),
	CONSTRAINT "player_season_states_version_check" CHECK ("player_season_states"."state_version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "season_settlements" (
	"settlement_id" text PRIMARY KEY NOT NULL,
	"season_id" text NOT NULL,
	"checkpoint" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "season_settlements_id_check" CHECK (char_length("season_settlements"."settlement_id") > 0),
	CONSTRAINT "season_settlements_checkpoint_check" CHECK (char_length("season_settlements"."checkpoint") > 0)
);
--> statement-breakpoint
CREATE TABLE "seasonal_expansion_licenses" (
	"player_id" text NOT NULL,
	"season_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"receipt_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seasonal_expansion_licenses_pk" PRIMARY KEY("player_id","season_id","ordinal"),
	CONSTRAINT "seasonal_expansion_licenses_ordinal_check" CHECK ("seasonal_expansion_licenses"."ordinal" between 1 and 4)
);
--> statement-breakpoint
ALTER TABLE "commander_seasons" DROP CONSTRAINT "commander_seasons_status_check";--> statement-breakpoint
ALTER TABLE "commander_seasons" ADD COLUMN "freezes_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "commander_seasons" ADD COLUMN "settles_at" timestamp with time zone;--> statement-breakpoint
UPDATE "commander_seasons"
SET "freezes_at" = "ends_at" - interval '1 day',
    "settles_at" = "ends_at",
    "status" = CASE WHEN "status" = 'closed' THEN 'archived' ELSE "status" END;--> statement-breakpoint
ALTER TABLE "commander_seasons" ALTER COLUMN "freezes_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "commander_seasons" ALTER COLUMN "settles_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "account_permanent_expansion_licenses" ADD CONSTRAINT "account_permanent_expansion_licenses_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alliance_season_participants" ADD CONSTRAINT "alliance_season_participants_alliance_id_alliances_id_fk" FOREIGN KEY ("alliance_id") REFERENCES "public"."alliances"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alliance_season_participants" ADD CONSTRAINT "alliance_season_participants_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alliance_season_participants" ADD CONSTRAINT "alliance_season_participants_season_id_commander_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."commander_seasons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expansion_license_purchase_receipts" ADD CONSTRAINT "expansion_license_purchase_receipts_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expansion_license_purchase_receipts" ADD CONSTRAINT "expansion_license_purchase_receipts_season_id_commander_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."commander_seasons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_season_states" ADD CONSTRAINT "player_season_states_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_season_states" ADD CONSTRAINT "player_season_states_season_id_commander_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."commander_seasons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "season_settlements" ADD CONSTRAINT "season_settlements_season_id_commander_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."commander_seasons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seasonal_expansion_licenses" ADD CONSTRAINT "seasonal_expansion_licenses_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seasonal_expansion_licenses" ADD CONSTRAINT "seasonal_expansion_licenses_season_id_commander_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."commander_seasons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
INSERT INTO "player_season_states" (
  "player_id", "season_id", "status", "credential_balance", "commander_level",
  "total_xp_units", "unspent_commander_points", "state_version"
)
SELECT "id", "commander_season_id", 'active', 0, "commander_level",
       "total_xp_units", "unspent_commander_points", "commander_state_version"
FROM "players"
WHERE "commander_season_id" IS NOT NULL
ON CONFLICT ("player_id", "season_id") DO NOTHING;--> statement-breakpoint
CREATE OR REPLACE FUNCTION sync_player_season_commander_state()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.commander_season_id IS NOT NULL THEN
    INSERT INTO player_season_states (
      player_id, season_id, status, credential_balance, commander_level,
      total_xp_units, unspent_commander_points, state_version
    ) VALUES (
      NEW.id, NEW.commander_season_id, 'active', 0, NEW.commander_level,
      NEW.total_xp_units, NEW.unspent_commander_points, NEW.commander_state_version
    )
    ON CONFLICT (player_id, season_id) DO UPDATE SET
      commander_level = EXCLUDED.commander_level,
      total_xp_units = EXCLUDED.total_xp_units,
      unspent_commander_points = EXCLUDED.unspent_commander_points,
      state_version = EXCLUDED.state_version;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER players_sync_season_commander_state
AFTER INSERT OR UPDATE OF commander_season_id, commander_level, total_xp_units,
  unspent_commander_points, commander_state_version ON players
FOR EACH ROW EXECUTE FUNCTION sync_player_season_commander_state();--> statement-breakpoint
CREATE UNIQUE INDEX "account_permanent_expansion_licenses_receipt_unique" ON "account_permanent_expansion_licenses" USING btree ("receipt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "alliance_season_participants_player_season_unique" ON "alliance_season_participants" USING btree ("player_id","season_id");--> statement-breakpoint
CREATE UNIQUE INDEX "expansion_license_receipts_player_idempotency_unique" ON "expansion_license_purchase_receipts" USING btree ("player_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "season_settlements_season_unique" ON "season_settlements" USING btree ("season_id");--> statement-breakpoint
CREATE UNIQUE INDEX "seasonal_expansion_licenses_receipt_unique" ON "seasonal_expansion_licenses" USING btree ("receipt_id");--> statement-breakpoint
ALTER TABLE "commander_seasons" ADD CONSTRAINT "commander_seasons_protocol_window_check" CHECK ("commander_seasons"."starts_at" < "commander_seasons"."freezes_at" and "commander_seasons"."freezes_at" < "commander_seasons"."settles_at");--> statement-breakpoint
ALTER TABLE "commander_seasons" ADD CONSTRAINT "commander_seasons_status_check" CHECK ("commander_seasons"."status" in ('registration', 'active', 'frozen', 'settling', 'archived'));
