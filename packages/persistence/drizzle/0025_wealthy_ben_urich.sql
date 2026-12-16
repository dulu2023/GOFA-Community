ALTER TABLE "battle_engagements" ADD COLUMN "defender_fleet_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "battle_engagements"
SET "defender_fleet_ids" = coalesce((
	SELECT jsonb_agg("candidate"."id" ORDER BY "candidate"."id")
	FROM "fleets" "candidate"
	LEFT JOIN "planets" "target"
		ON "target"."id" = "battle_engagements"."target_planet_id"
	LEFT JOIN "alliance_members" "target_membership"
		ON "target_membership"."player_id" = "target"."owner_id"
	LEFT JOIN "alliance_members" "candidate_membership"
		ON "candidate_membership"."player_id" = "candidate"."owner_id"
	LEFT JOIN "motherships" "anchored_mothership"
		ON "anchored_mothership"."anchorage_planet_id" = "battle_engagements"."target_planet_id"
		AND "anchored_mothership"."harbor_posture" = 'defending'
	WHERE (
		(
			"candidate"."status" = 'idle'
			AND "candidate"."stationed_planet_id" = "battle_engagements"."target_planet_id"
			AND (
				"candidate"."owner_id" = "target"."owner_id"
				OR "candidate_membership"."alliance_id" = "target_membership"."alliance_id"
			)
		)
		OR (
			"candidate"."status" = 'docked'
			AND "candidate"."harbor_owner_id" = "anchored_mothership"."owner_id"
		)
	)
	AND (
		"candidate"."troops" > 0
		OR EXISTS (
			SELECT 1
			FROM "fleet_ships" "candidate_ships"
			WHERE "candidate_ships"."fleet_id" = "candidate"."id"
				AND "candidate_ships"."count" > 0
				AND lower("candidate_ships"."ship_model") NOT LIKE 'freighter%'
		)
	)
), '[]'::jsonb)
WHERE "battle_engagements"."status" = 'active';
