DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM structure_function_jobs
    WHERE status = 'readyToClaim'
      AND kind IN ('quickScan', 'deepScan')
      AND (
        actor_id IS NULL
        OR ready_at IS NULL
        OR frozen_result IS NULL
        OR frozen_result->>'kind' <> 'scanDiscovery'
        OR frozen_result->'value'->>'scanningArrayId' <> structure_id
        OR frozen_result->'value'->>'scanType' <> CASE kind
          WHEN 'quickScan' THEN 'quick'
          ELSE 'deep'
        END
        OR coalesce(frozen_result->'value'->>'seed', '') = ''
        OR NOT EXISTS (
          SELECT 1 FROM planet_structures
          WHERE planet_structures.id = structure_function_jobs.structure_id
            AND planet_structures.planet_id = structure_function_jobs.planet_id
        )
      )
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      MESSAGE = 'Malformed ready scan cannot be detached',
      HINT = 'Repair actor, ready_at, and frozen scan discovery data before retrying migration 0030.';
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD COLUMN "source_structure_level" integer;--> statement-breakpoint
UPDATE "structure_function_jobs"
SET "source_structure_level" = "planet_structures"."level"
FROM "planet_structures"
WHERE "structure_function_jobs"."structure_id" = "planet_structures"."id"
  AND "structure_function_jobs"."planet_id" = "planet_structures"."planet_id";--> statement-breakpoint
UPDATE "structure_function_jobs"
SET "frozen_result" = jsonb_set(
  "structure_function_jobs"."frozen_result",
  '{value,sourceStructureLevel}',
  to_jsonb("structure_function_jobs"."source_structure_level"),
  true
)
WHERE "structure_function_jobs"."status" = 'readyToClaim'
  AND "structure_function_jobs"."kind" IN ('quickScan', 'deepScan');--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ALTER COLUMN "planet_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ALTER COLUMN "structure_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "scan_missions" ALTER COLUMN "planet_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD COLUMN "source_planet_id" text;--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD COLUMN "source_structure_id" text;--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD COLUMN "detached_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "structure_function_jobs_detached_actor_status_idx"
  ON "structure_function_jobs" ("actor_id", "status", "ready_at", "id")
  WHERE "planet_id" IS NULL AND "structure_id" IS NULL;--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD CONSTRAINT "structure_function_jobs_attachment_check" CHECK (
  (
    "planet_id" IS NOT NULL
    AND "structure_id" IS NOT NULL
    AND "source_planet_id" IS NULL
    AND "source_structure_id" IS NULL
    AND "detached_at" IS NULL
  )
  OR
  (
    "planet_id" IS NULL
    AND "structure_id" IS NULL
    AND "status" IN ('readyToClaim', 'claimed')
    AND "kind" IN ('quickScan', 'deepScan')
    AND "actor_id" IS NOT NULL
    AND "ready_at" IS NOT NULL
    AND "frozen_result" IS NOT NULL
    AND "source_structure_level" IS NOT NULL
    AND "source_structure_level" > 0
    AND "frozen_result"->>'kind' = 'scanDiscovery'
    AND "source_planet_id" IS NOT NULL
    AND "source_structure_id" IS NOT NULL
    AND "frozen_result"->'value'->>'scanningArrayId' = "source_structure_id"
    AND "frozen_result"->'value'->>'scanType' = CASE "kind"
      WHEN 'quickScan' THEN 'quick'
      ELSE 'deep'
    END
    AND ("frozen_result"->'value'->>'sourceStructureLevel')::integer = "source_structure_level"
    AND coalesce("frozen_result"->'value'->>'seed', '') <> ''
    AND "detached_at" IS NOT NULL
  )
);
