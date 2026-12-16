DO $$
DECLARE
  conflict_planet_id text;
  conflict_item_key text;
BEGIN
  IF EXISTS (
    SELECT planet_id
    FROM planet_structures
    WHERE type = 'citadelRelicCenter'
    GROUP BY planet_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23505',
      MESSAGE = 'Legacy planet has more than one relic center',
      HINT = 'Resolve duplicate citadelRelicCenter rows before retrying migration 0029.';
  END IF;

  SELECT planet_id, item_key
  INTO conflict_planet_id, conflict_item_key
  FROM structure_function_jobs
  WHERE kind = 'researchTechnology'
    AND status IN ('scheduled', 'resolving')
  GROUP BY planet_id, item_key
  HAVING count(*) > 1
  ORDER BY planet_id, item_key
  LIMIT 1;

  IF conflict_planet_id IS NOT NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '23505',
      MESSAGE = format(
        'Legacy active technology jobs conflict for planet %s and item %s',
        conflict_planet_id,
        conflict_item_key
      ),
      HINT = 'Resolve one of the duplicate active research jobs before retrying migration 0029; no job was deleted or cancelled.';
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "mothership_blueprint_jobs" DROP CONSTRAINT "mothership_blueprint_jobs_status_check";--> statement-breakpoint
ALTER TABLE "mothership_refit_jobs" DROP CONSTRAINT "mothership_refit_jobs_status_check";--> statement-breakpoint
ALTER TABLE "scan_missions" DROP CONSTRAINT "scan_missions_status_check";--> statement-breakpoint
ALTER TABLE "structure_function_jobs" DROP CONSTRAINT "structure_function_jobs_status_check";--> statement-breakpoint
ALTER TABLE "structure_jobs" DROP CONSTRAINT "structure_jobs_status_check";--> statement-breakpoint
ALTER TABLE "scan_missions" DROP CONSTRAINT "scan_missions_scanning_array_id_planet_structures_id_fk";
--> statement-breakpoint
DROP INDEX "scan_missions_active_planet_unique";--> statement-breakpoint
DROP INDEX "mothership_blueprint_jobs_active_target_idx";--> statement-breakpoint
DROP INDEX "mothership_refit_jobs_active_owner_idx";--> statement-breakpoint
DROP INDEX "structure_function_jobs_active_structure_idx";--> statement-breakpoint
DROP INDEX "structure_function_jobs_active_technology_idx";--> statement-breakpoint
DROP INDEX "structure_function_jobs_active_blueprint_idx";--> statement-breakpoint
ALTER TABLE "scan_missions" ALTER COLUMN "scanning_array_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mothership_blueprint_jobs" ADD COLUMN "ready_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mothership_blueprint_jobs" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mothership_blueprint_jobs" ADD COLUMN "xp_award_units" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mothership_blueprint_jobs" ADD COLUMN "frozen_result" jsonb;--> statement-breakpoint
ALTER TABLE "mothership_blueprint_jobs" ADD COLUMN "claim_receipt" jsonb;--> statement-breakpoint
ALTER TABLE "mothership_blueprint_jobs" ADD COLUMN "invalid_reason" text;--> statement-breakpoint
ALTER TABLE "mothership_refit_jobs" ADD COLUMN "ready_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mothership_refit_jobs" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mothership_refit_jobs" ADD COLUMN "xp_award_units" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mothership_refit_jobs" ADD COLUMN "frozen_result" jsonb;--> statement-breakpoint
ALTER TABLE "mothership_refit_jobs" ADD COLUMN "claim_receipt" jsonb;--> statement-breakpoint
ALTER TABLE "mothership_refit_jobs" ADD COLUMN "invalid_reason" text;--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "total_xp_units" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "commander_level" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "unspent_commander_points" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "mission_id" text;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD COLUMN "reservation_status" text DEFAULT 'consumed' NOT NULL;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD COLUMN "reserved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD COLUMN "origin_planet_id" text;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD COLUMN "return_planet_id" text;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD COLUMN "outbound_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD COLUMN "executing_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD COLUMN "returning_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD COLUMN "reward_outcome" jsonb;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD COLUMN "acknowledged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD COLUMN "ready_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD COLUMN "xp_award_units" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD COLUMN "frozen_result" jsonb;--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD COLUMN "claim_receipt" jsonb;--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD COLUMN "invalid_reason" text;--> statement-breakpoint
ALTER TABLE "structure_jobs" ADD COLUMN "ready_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "structure_jobs" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "structure_jobs" ADD COLUMN "xp_award_units" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "structure_jobs" ADD COLUMN "frozen_result" jsonb;--> statement-breakpoint
ALTER TABLE "structure_jobs" ADD COLUMN "claim_receipt" jsonb;--> statement-breakpoint
ALTER TABLE "structure_jobs" ADD COLUMN "invalid_reason" text;--> statement-breakpoint
UPDATE "players"
SET "total_xp_units" = floor(6000::numeric * "experience_progress_ppm" / 1000000.0)::integer,
    "commander_level" = 1,
    "unspent_commander_points" = 0;--> statement-breakpoint
UPDATE "structure_jobs"
SET "status" = 'claimed', "claimed_at" = "completes_at"
WHERE "status" = 'resolved';--> statement-breakpoint
UPDATE "structure_function_jobs"
SET "status" = 'claimed', "claimed_at" = "terminal_at"
WHERE "status" = 'resolved';--> statement-breakpoint
UPDATE "mothership_refit_jobs"
SET "status" = 'claimed', "claimed_at" = "terminal_at"
WHERE "status" = 'resolved';--> statement-breakpoint
UPDATE "mothership_blueprint_jobs"
SET "status" = 'claimed', "claimed_at" = "terminal_at"
WHERE "status" = 'resolved';--> statement-breakpoint
UPDATE "scan_missions"
SET "status" = CASE "status"
  WHEN 'inProgress' THEN 'executing'
  WHEN 'claimed' THEN 'completed'
  WHEN 'dropped' THEN 'withdrawn'
  ELSE "status"
END,
"reservation_status" = CASE "status"
  WHEN 'claimed' THEN 'released'
  WHEN 'dropped' THEN 'released'
  ELSE 'consumed'
END,
"acknowledged_at" = CASE
  WHEN "status" = 'claimed' THEN coalesce("terminal_at", "completes_at", "discovered_at")
  ELSE "acknowledged_at"
END,
"completed_at" = CASE
  WHEN "status" in ('completed', 'claimed') THEN coalesce("terminal_at", "completes_at", "discovered_at")
  ELSE "completed_at"
END;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD CONSTRAINT "scan_missions_origin_planet_id_planets_id_fk" FOREIGN KEY ("origin_planet_id") REFERENCES "public"."planets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD CONSTRAINT "scan_missions_return_planet_id_planets_id_fk" FOREIGN KEY ("return_planet_id") REFERENCES "public"."planets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_missions" ADD CONSTRAINT "scan_missions_scanning_array_id_planet_structures_id_fk" FOREIGN KEY ("scanning_array_id") REFERENCES "public"."planet_structures"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
DROP TRIGGER IF EXISTS "planet_structures_one_relic_center_per_planet" ON "planet_structures";--> statement-breakpoint
CREATE UNIQUE INDEX "planet_structures_one_relic_center_per_planet" ON "planet_structures" USING btree ("planet_id") WHERE "planet_structures"."type" = 'citadelRelicCenter';--> statement-breakpoint
CREATE UNIQUE INDEX "reports_mission_id_unique" ON "reports" USING btree ("mission_id") WHERE "reports"."mission_id" is not null;--> statement-breakpoint
CREATE INDEX "scan_missions_active_scanning_array_idx" ON "scan_missions" USING btree ("scanning_array_id") WHERE "scan_missions"."reservation_status" in ('reserved', 'consumed') and "scan_missions"."acknowledged_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "mothership_blueprint_jobs_active_target_idx" ON "mothership_blueprint_jobs" USING btree ("owner_id","blueprint_type") WHERE "mothership_blueprint_jobs"."status" in ('scheduled', 'resolving', 'readyToClaim');--> statement-breakpoint
CREATE UNIQUE INDEX "mothership_refit_jobs_active_owner_idx" ON "mothership_refit_jobs" USING btree ("owner_id") WHERE "mothership_refit_jobs"."status" in ('scheduled', 'resolving', 'readyToClaim');--> statement-breakpoint
CREATE UNIQUE INDEX "structure_function_jobs_active_structure_idx" ON "structure_function_jobs" USING btree ("structure_id") WHERE "structure_function_jobs"."status" in ('scheduled', 'resolving', 'readyToClaim');--> statement-breakpoint
CREATE UNIQUE INDEX "structure_function_jobs_active_technology_idx" ON "structure_function_jobs" USING btree ("planet_id","item_key") WHERE "structure_function_jobs"."kind" = 'researchTechnology' and "structure_function_jobs"."status" in ('scheduled', 'resolving', 'readyToClaim');--> statement-breakpoint
CREATE UNIQUE INDEX "structure_function_jobs_active_blueprint_idx" ON "structure_function_jobs" USING btree ("actor_id","item_key") WHERE "structure_function_jobs"."kind" = 'researchBlueprint' and "structure_function_jobs"."status" in ('scheduled', 'resolving', 'readyToClaim');--> statement-breakpoint
ALTER TABLE "mothership_blueprint_jobs" ADD CONSTRAINT "mothership_blueprint_jobs_xp_award_units_check" CHECK ("mothership_blueprint_jobs"."xp_award_units" >= 0);--> statement-breakpoint
ALTER TABLE "mothership_blueprint_jobs" ADD CONSTRAINT "mothership_blueprint_jobs_status_check" CHECK ("mothership_blueprint_jobs"."status" in ('scheduled', 'resolving', 'readyToClaim', 'claimed', 'cancelled', 'invalidated'));--> statement-breakpoint
ALTER TABLE "mothership_refit_jobs" ADD CONSTRAINT "mothership_refit_jobs_xp_award_units_check" CHECK ("mothership_refit_jobs"."xp_award_units" >= 0);--> statement-breakpoint
ALTER TABLE "mothership_refit_jobs" ADD CONSTRAINT "mothership_refit_jobs_status_check" CHECK ("mothership_refit_jobs"."status" in ('scheduled', 'resolving', 'readyToClaim', 'claimed', 'cancelled', 'invalidated'));--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_total_xp_units_check" CHECK ("players"."total_xp_units" >= 0);--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_commander_level_check" CHECK ("players"."commander_level" >= 1);--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_unspent_commander_points_check" CHECK ("players"."unspent_commander_points" >= 0);--> statement-breakpoint
ALTER TABLE "scan_missions" ADD CONSTRAINT "scan_missions_reservation_status_check" CHECK ("scan_missions"."reservation_status" in ('reserved', 'released', 'consumed', 'invalidated'));--> statement-breakpoint
ALTER TABLE "scan_missions" ADD CONSTRAINT "scan_missions_status_check" CHECK ("scan_missions"."status" in ('discovered', 'outbound', 'executing', 'returning', 'completed', 'withdrawn', 'failed'));--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD CONSTRAINT "structure_function_jobs_xp_award_units_check" CHECK ("structure_function_jobs"."xp_award_units" >= 0);--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD CONSTRAINT "structure_function_jobs_status_check" CHECK ("structure_function_jobs"."status" in ('scheduled', 'resolving', 'readyToClaim', 'claimed', 'cancelled', 'invalidated'));--> statement-breakpoint
ALTER TABLE "structure_jobs" ADD CONSTRAINT "structure_jobs_xp_award_units_check" CHECK ("structure_jobs"."xp_award_units" >= 0);--> statement-breakpoint
ALTER TABLE "structure_jobs" ADD CONSTRAINT "structure_jobs_status_check" CHECK ("structure_jobs"."status" in ('scheduled', 'resolving', 'readyToClaim', 'claimed', 'cancelled', 'invalidated'));
