DO $$
BEGIN
	IF EXISTS (
		SELECT 1 FROM "motherships"
		WHERE "core_level" > 20 OR "harbor_level" > 20 OR "shield_level" > 20
	) THEN
		RAISE EXCEPTION USING
			ERRCODE = '23514',
			MESSAGE = 'Legacy mothership level exceeds the supported maximum of 20',
			HINT = 'Normalize core_level, harbor_level, and shield_level to the supported 1..20 range before retrying migration 0024.';
	END IF;
	IF EXISTS (
		SELECT 1
		FROM (
			SELECT
				"actor_id",
				CASE "item_key"
					WHEN 'fighterMk2' THEN 'fighterMk2Blueprint'
					WHEN 'bomberMk2' THEN 'bomberMk2Blueprint'
					WHEN 'interceptorMk2' THEN 'interceptorMk2Blueprint'
					WHEN 'freighterMk2' THEN 'freighterMk2Blueprint'
					WHEN 'carrierMk2' THEN 'carrierMk2Blueprint'
					WHEN 'fighterMk3' THEN 'fighterMk3Blueprint'
					WHEN 'bomberMk3' THEN 'bomberMk3Blueprint'
					WHEN 'interceptorMk3' THEN 'interceptorMk3Blueprint'
					WHEN 'carrierMk3' THEN 'carrierMk3Blueprint'
					ELSE "item_key"
				END AS "blueprint_type"
			FROM "structure_function_jobs"
			WHERE "kind" = 'researchBlueprint'
				AND "status" in ('scheduled', 'resolving')
		) "active_blueprints"
		GROUP BY "actor_id"
		HAVING count(DISTINCT "blueprint_type") > 1
	) THEN
		RAISE EXCEPTION USING
			ERRCODE = '23514',
			MESSAGE = 'Legacy player has more than one distinct active blueprint target',
			HINT = 'Resolve or cancel concurrent laboratory blueprint jobs before retrying migration 0024.';
	END IF;
END $$;
--> statement-breakpoint
CREATE TABLE "mothership_blueprint_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"blueprint_type" text NOT NULL,
	"status" text NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"completes_at" timestamp with time zone NOT NULL,
	"terminal_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"rule_version" text NOT NULL,
	CONSTRAINT "mothership_blueprint_jobs_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "mothership_blueprint_jobs_status_check" CHECK ("mothership_blueprint_jobs"."status" in ('scheduled', 'resolving', 'resolved', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "mothership_refit_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"module_type" text NOT NULL,
	"target_level" integer NOT NULL,
	"status" text NOT NULL,
	"paid_resources" jsonb NOT NULL,
	"paid_godstones" jsonb NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"completes_at" timestamp with time zone NOT NULL,
	"terminal_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"rule_version" text NOT NULL,
	CONSTRAINT "mothership_refit_jobs_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "mothership_refit_jobs_module_check" CHECK ("mothership_refit_jobs"."module_type" in ('core', 'harbor', 'shield', 'defenseSupport', 'blueprintResearch')),
	CONSTRAINT "mothership_refit_jobs_target_level_check" CHECK ("mothership_refit_jobs"."target_level" between 2 and 20),
	CONSTRAINT "mothership_refit_jobs_status_check" CHECK ("mothership_refit_jobs"."status" in ('scheduled', 'resolving', 'resolved', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "motherships" DROP CONSTRAINT "motherships_levels_check";--> statement-breakpoint
ALTER TABLE "motherships" ADD COLUMN "defense_support_level" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "motherships" ADD COLUMN "blueprint_research_level" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
UPDATE "motherships"
SET "core_level" = greatest("core_level", "harbor_level", "shield_level");--> statement-breakpoint
INSERT INTO "motherships" ("owner_id", "anchorage_planet_id", "state")
SELECT
	"actors"."actor_id",
	"owned_planet"."id",
	CASE WHEN "owned_planet"."id" IS NULL THEN 'exiled' ELSE 'anchored' END
FROM (
	SELECT DISTINCT "actor_id"
	FROM "structure_function_jobs"
	WHERE "kind" = 'researchBlueprint'
		AND "status" in ('scheduled', 'resolving')
) "actors"
LEFT JOIN LATERAL (
	SELECT "id"
	FROM "planets"
	WHERE "owner_id" = "actors"."actor_id"
	ORDER BY "id"
	LIMIT 1
) "owned_planet" ON true
LEFT JOIN "motherships" "existing"
	ON "existing"."owner_id" = "actors"."actor_id"
WHERE "existing"."owner_id" IS NULL;--> statement-breakpoint
ALTER TABLE "mothership_blueprint_jobs" ADD CONSTRAINT "mothership_blueprint_jobs_owner_id_motherships_owner_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."motherships"("owner_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mothership_refit_jobs" ADD CONSTRAINT "mothership_refit_jobs_owner_id_motherships_owner_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."motherships"("owner_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mothership_blueprint_jobs_owner_status_idx" ON "mothership_blueprint_jobs" USING btree ("owner_id","status","completes_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mothership_blueprint_jobs_active_target_idx" ON "mothership_blueprint_jobs" USING btree ("owner_id","blueprint_type") WHERE "mothership_blueprint_jobs"."status" in ('scheduled', 'resolving');--> statement-breakpoint
CREATE UNIQUE INDEX "mothership_refit_jobs_active_owner_idx" ON "mothership_refit_jobs" USING btree ("owner_id") WHERE "mothership_refit_jobs"."status" in ('scheduled', 'resolving');--> statement-breakpoint
CREATE INDEX "mothership_refit_jobs_owner_status_idx" ON "mothership_refit_jobs" USING btree ("owner_id","status","completes_at");--> statement-breakpoint
WITH "normalized_blueprint_jobs" AS (
	SELECT
		"structure_function_jobs".*,
		CASE "structure_function_jobs"."item_key"
			WHEN 'fighterMk2' THEN 'fighterMk2Blueprint'
			WHEN 'bomberMk2' THEN 'bomberMk2Blueprint'
			WHEN 'interceptorMk2' THEN 'interceptorMk2Blueprint'
			WHEN 'freighterMk2' THEN 'freighterMk2Blueprint'
			WHEN 'carrierMk2' THEN 'carrierMk2Blueprint'
			WHEN 'fighterMk3' THEN 'fighterMk3Blueprint'
			WHEN 'bomberMk3' THEN 'bomberMk3Blueprint'
			WHEN 'interceptorMk3' THEN 'interceptorMk3Blueprint'
			WHEN 'carrierMk3' THEN 'carrierMk3Blueprint'
			ELSE "structure_function_jobs"."item_key"
		END AS "blueprint_type"
	FROM "structure_function_jobs"
	WHERE "structure_function_jobs"."kind" = 'researchBlueprint'
		AND "structure_function_jobs"."status" in ('scheduled', 'resolving')
), "ranked_blueprint_jobs" AS (
	SELECT
		"normalized_blueprint_jobs".*,
		row_number() OVER (
			PARTITION BY "actor_id", "blueprint_type"
			ORDER BY "completes_at", "submitted_at", "id"
		) AS "migration_rank"
	FROM "normalized_blueprint_jobs"
)
INSERT INTO "mothership_blueprint_jobs" (
	"id", "owner_id", "blueprint_type", "status", "submitted_at", "completes_at",
	"terminal_at", "idempotency_key", "rule_version"
)
SELECT
	"ranked_blueprint_jobs"."id",
	"ranked_blueprint_jobs"."actor_id",
	"ranked_blueprint_jobs"."blueprint_type",
	"ranked_blueprint_jobs"."status",
	"ranked_blueprint_jobs"."submitted_at",
	"ranked_blueprint_jobs"."completes_at",
	"ranked_blueprint_jobs"."terminal_at",
	"ranked_blueprint_jobs"."idempotency_key",
	"ranked_blueprint_jobs"."rule_version"
FROM "ranked_blueprint_jobs"
INNER JOIN "motherships"
	ON "motherships"."owner_id" = "ranked_blueprint_jobs"."actor_id"
WHERE "ranked_blueprint_jobs"."migration_rank" = 1;--> statement-breakpoint
UPDATE "due_jobs"
SET "kind" = 'mothership_blueprint'
WHERE "kind" = 'structure_function'
	AND "entity_id" in (
		SELECT "id" FROM "mothership_blueprint_jobs"
		WHERE "status" in ('scheduled', 'resolving')
	);--> statement-breakpoint
UPDATE "due_jobs"
SET "status" = 'resolved', "lease_until" = NULL
WHERE "kind" = 'structure_function'
	AND "entity_id" in (
		SELECT "id" FROM "structure_function_jobs"
		WHERE "kind" = 'researchBlueprint'
			AND "status" in ('scheduled', 'resolving')
			AND "id" not in (SELECT "id" FROM "mothership_blueprint_jobs")
	);--> statement-breakpoint
UPDATE "structure_function_jobs"
SET "status" = 'cancelled', "terminal_at" = coalesce("terminal_at", now())
WHERE "kind" = 'researchBlueprint'
	AND "status" in ('scheduled', 'resolving')
	AND "id" not in (SELECT "id" FROM "mothership_blueprint_jobs");--> statement-breakpoint
DELETE FROM "structure_function_jobs"
WHERE "kind" = 'researchBlueprint'
	AND "status" in ('scheduled', 'resolving')
	AND "id" in (SELECT "id" FROM "mothership_blueprint_jobs");--> statement-breakpoint
ALTER TABLE "motherships" ADD CONSTRAINT "motherships_levels_check" CHECK ("motherships"."core_level" between 1 and 20
      and "motherships"."harbor_level" between 1 and 20
      and "motherships"."shield_level" between 1 and 20
      and "motherships"."defense_support_level" between 1 and 20
      and "motherships"."blueprint_research_level" between 1 and 20
      and "motherships"."harbor_level" <= "motherships"."core_level"
      and "motherships"."shield_level" <= "motherships"."core_level"
      and "motherships"."defense_support_level" <= "motherships"."core_level"
      and "motherships"."blueprint_research_level" <= "motherships"."core_level");
