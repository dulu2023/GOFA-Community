CREATE TABLE "planet_birth_slots" (
	"planet_id" text PRIMARY KEY NOT NULL,
	"assigned_player_id" text,
	"assigned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "planet_birth_slots_assignment_check" CHECK (("planet_birth_slots"."assigned_player_id" is null and "planet_birth_slots"."assigned_at" is null)
        or ("planet_birth_slots"."assigned_player_id" is not null and "planet_birth_slots"."assigned_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "playtest_recovery_credentials" (
	"id" text PRIMARY KEY NOT NULL,
	"selector" text NOT NULL,
	"player_id" text NOT NULL,
	"secret_hash" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"consumed_at" timestamp with time zone,
	"replacement_id" text,
	CONSTRAINT "playtest_recovery_credentials_status_check" CHECK ("playtest_recovery_credentials"."status" in ('active', 'consumed')),
	CONSTRAINT "playtest_recovery_credentials_lifecycle_check" CHECK (("playtest_recovery_credentials"."status" = 'active' and "playtest_recovery_credentials"."consumed_at" is null and "playtest_recovery_credentials"."replacement_id" is null)
        or ("playtest_recovery_credentials"."status" = 'consumed' and "playtest_recovery_credentials"."consumed_at" is not null and "playtest_recovery_credentials"."replacement_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "name_key" text;--> statement-breakpoint
CREATE FUNCTION normalize_player_name_key(input text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$
  SELECT lower(
    regexp_replace(
      normalize(input, NFKC),
      U&'^[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+|[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+$',
      '',
      'g'
    ) COLLATE "und-x-icu"
  )
$$;--> statement-breakpoint
UPDATE "players" SET "name_key" = normalize_player_name_key("name");--> statement-breakpoint
DO $$
DECLARE collision text;
BEGIN
  SELECT string_agg(name_key, ', ' ORDER BY name_key) INTO collision
  FROM (
    SELECT name_key FROM players GROUP BY name_key HAVING count(*) > 1
  ) collisions;
  IF collision IS NOT NULL THEN
    RAISE EXCEPTION 'Normalized commander names collide: %', collision
      USING ERRCODE = '23505';
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "players" ALTER COLUMN "name_key" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "planet_birth_slots" ADD CONSTRAINT "planet_birth_slots_planet_id_planets_id_fk" FOREIGN KEY ("planet_id") REFERENCES "public"."planets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planet_birth_slots" ADD CONSTRAINT "planet_birth_slots_assigned_player_id_players_id_fk" FOREIGN KEY ("assigned_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" ADD CONSTRAINT "playtest_recovery_credentials_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" ADD CONSTRAINT "playtest_recovery_credentials_replacement_id_playtest_recovery_credentials_id_fk" FOREIGN KEY ("replacement_id") REFERENCES "public"."playtest_recovery_credentials"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "planet_birth_slots_assigned_player_unique" ON "planet_birth_slots" USING btree ("assigned_player_id");--> statement-breakpoint
CREATE INDEX "planet_birth_slots_available_idx" ON "planet_birth_slots" USING btree ("planet_id") WHERE "planet_birth_slots"."assigned_player_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "playtest_recovery_credentials_selector_unique" ON "playtest_recovery_credentials" USING btree ("selector");--> statement-breakpoint
CREATE UNIQUE INDEX "playtest_recovery_credentials_one_active_per_player" ON "playtest_recovery_credentials" USING btree ("player_id") WHERE "playtest_recovery_credentials"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "players_name_key_unique" ON "players" USING btree ("name_key");--> statement-breakpoint
INSERT INTO "systems" ("id", "name", "kind", "x", "y") VALUES
  ('system-birth-a', 'Aster Reach', 'public', -400, -180),
  ('system-birth-b', 'Beacon Verge', 'public', -140, 180),
  ('system-birth-c', 'Cinder Passage', 'public', 140, -180),
  ('system-birth-d', 'Dawn Expanse', 'public', 360, 180);--> statement-breakpoint
INSERT INTO "planets" (
  "id", "system_id", "name", "owner_id", "planet_type", "species_bonus_species",
  "species_bonus_value", "slots", "efficiency", "abundance_metal", "abundance_gas",
  "abundance_crystal", "citadel_type"
) VALUES
  ('system-birth-a-planet-1', 'system-birth-a', 'A-1', NULL, 'rocky', 'terran', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-a-planet-2', 'system-birth-a', 'A-2', NULL, 'oceanic', 'nivelian', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-a-planet-3', 'system-birth-a', 'A-3', NULL, 'icy', 'vossk', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-a-planet-4', 'system-birth-a', 'A-4', NULL, 'jungle', 'terran', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-a-planet-5', 'system-birth-a', 'A-5', NULL, 'desert', 'nivelian', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-b-planet-1', 'system-birth-b', 'B-1', NULL, 'rocky', 'terran', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-b-planet-2', 'system-birth-b', 'B-2', NULL, 'oceanic', 'nivelian', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-b-planet-3', 'system-birth-b', 'B-3', NULL, 'icy', 'vossk', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-b-planet-4', 'system-birth-b', 'B-4', NULL, 'jungle', 'terran', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-b-planet-5', 'system-birth-b', 'B-5', NULL, 'desert', 'nivelian', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-c-planet-1', 'system-birth-c', 'C-1', NULL, 'rocky', 'terran', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-c-planet-2', 'system-birth-c', 'C-2', NULL, 'oceanic', 'nivelian', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-c-planet-3', 'system-birth-c', 'C-3', NULL, 'icy', 'vossk', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-c-planet-4', 'system-birth-c', 'C-4', NULL, 'jungle', 'terran', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-c-planet-5', 'system-birth-c', 'C-5', NULL, 'desert', 'nivelian', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-d-planet-1', 'system-birth-d', 'D-1', NULL, 'rocky', 'terran', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-d-planet-2', 'system-birth-d', 'D-2', NULL, 'oceanic', 'nivelian', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-d-planet-3', 'system-birth-d', 'D-3', NULL, 'icy', 'vossk', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-d-planet-4', 'system-birth-d', 'D-4', NULL, 'jungle', 'terran', 0.05, 8, 10, 1, 1, 1, NULL),
  ('system-birth-d-planet-5', 'system-birth-d', 'D-5', NULL, 'desert', 'nivelian', 0.05, 8, 10, 1, 1, 1, NULL);--> statement-breakpoint
INSERT INTO "planet_birth_slots" ("planet_id") VALUES
  ('system-birth-a-planet-1'),
  ('system-birth-a-planet-2'),
  ('system-birth-a-planet-3'),
  ('system-birth-a-planet-4'),
  ('system-birth-a-planet-5'),
  ('system-birth-b-planet-1'),
  ('system-birth-b-planet-2'),
  ('system-birth-b-planet-3'),
  ('system-birth-b-planet-4'),
  ('system-birth-b-planet-5'),
  ('system-birth-c-planet-1'),
  ('system-birth-c-planet-2'),
  ('system-birth-c-planet-3'),
  ('system-birth-c-planet-4'),
  ('system-birth-c-planet-5'),
  ('system-birth-d-planet-1'),
  ('system-birth-d-planet-2'),
  ('system-birth-d-planet-3'),
  ('system-birth-d-planet-4'),
  ('system-birth-d-planet-5');--> statement-breakpoint
CREATE FUNCTION require_assigned_birth_slot_for_occupation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.owner_id IS NULL
     AND NEW.owner_id IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM planet_birth_slots
       WHERE planet_id = NEW.id AND assigned_player_id IS NULL
     ) THEN
    RAISE EXCEPTION 'Birth slot must be assigned before occupation'
      USING ERRCODE = '23514', CONSTRAINT = 'planet_birth_slots_assignment_required';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER planets_require_assigned_birth_slot
BEFORE UPDATE OF owner_id ON planets
FOR EACH ROW EXECUTE FUNCTION require_assigned_birth_slot_for_occupation();
