UPDATE "fleets" AS "fleet"
SET "stationed_planet_id" = NULL
WHERE "fleet"."stationed_planet_id" IS NOT NULL
	AND (
		"fleet"."status" <> 'idle'
		OR NOT EXISTS (
			SELECT 1
			FROM "planets" AS "station"
			WHERE "station"."id" = "fleet"."stationed_planet_id"
				AND "station"."system_id" = "fleet"."system_id"
		)
	);--> statement-breakpoint
INSERT INTO "players" ("id", "name", "species", "scan_level")
VALUES ('player-delta', 'Commander Delta', 'terran', 3)
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint
INSERT INTO "alliance_members" ("player_id", "alliance_id")
SELECT 'player-delta', 'alliance-aurora'
WHERE EXISTS (
	SELECT 1 FROM "alliances" WHERE "id" = 'alliance-aurora'
)
ON CONFLICT ("player_id") DO NOTHING;--> statement-breakpoint
WITH "legacy_mido" AS MATERIALIZED (
	SELECT "system"."id"
	FROM "systems" AS "system"
	JOIN "planets" AS "planet" ON "planet"."system_id" = "system"."id"
	WHERE "system"."id" = 'system-5'
		AND "system"."name" = 'Mido'
	GROUP BY "system"."id"
	HAVING count(*) = 8
		AND count(*) FILTER (
			WHERE "planet"."id" IN (
				'system-5-planet-1',
				'system-5-planet-2',
				'system-5-planet-3',
				'system-5-planet-4',
				'system-5-planet-5',
				'system-5-planet-6',
				'system-5-planet-7',
				'system-5-planet-8'
			)
		) = 8
		AND count(*) FILTER (
			WHERE "planet"."id" IN (
				'system-5-planet-1',
				'system-5-planet-2',
				'system-5-planet-3',
				'system-5-planet-4',
				'system-5-planet-5'
			)
				AND "planet"."owner_id" = 'player-alpha'
		) = 5
		AND count(*) FILTER (
			WHERE "planet"."id" IN (
				'system-5-planet-6',
				'system-5-planet-7',
				'system-5-planet-8'
			)
				AND "planet"."owner_id" IS NULL
		) = 3
),
"ranked_mido" AS MATERIALIZED (
	SELECT
		"planet"."id",
		row_number() OVER (
			PARTITION BY "planet"."system_id"
			ORDER BY "planet"."id"
		) AS "ownership_rank"
	FROM "planets" AS "planet"
	JOIN "legacy_mido" ON "legacy_mido"."id" = "planet"."system_id"
)
UPDATE "planets" AS "planet"
SET "owner_id" = CASE
	WHEN "ranked_mido"."ownership_rank" <= 3 THEN 'player-delta'
	WHEN "ranked_mido"."ownership_rank" <= 5 THEN 'player-alpha'
	ELSE NULL
END
FROM "ranked_mido"
WHERE "planet"."id" = "ranked_mido"."id";--> statement-breakpoint
UPDATE "planet_economies" AS "economy"
SET "owner_id" = 'player-delta'
FROM "planets" AS "planet"
WHERE "economy"."planet_id" = 'system-5-planet-1'
	AND "planet"."id" = "economy"."planet_id"
	AND "planet"."owner_id" = 'player-delta'
	AND "economy"."owner_id" = 'player-alpha';
