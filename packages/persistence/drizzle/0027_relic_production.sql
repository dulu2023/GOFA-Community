UPDATE "due_jobs"
SET "status" = 'resolved', "lease_until" = NULL
WHERE "kind" = 'structure'
  AND "entity_id" IN (
    SELECT "id" FROM "structure_jobs"
    WHERE "type" = 'citadelRelicCenter'
      AND "kind" = 'upgrade'
      AND "status" IN ('scheduled', 'resolving')
  );

UPDATE "structure_jobs"
SET "status" = 'cancelled'
WHERE "type" = 'citadelRelicCenter'
  AND "kind" = 'upgrade'
  AND "status" IN ('scheduled', 'resolving');

UPDATE "due_jobs"
SET "status" = 'resolved', "lease_until" = NULL
WHERE "kind" = 'structure_function'
  AND "entity_id" IN (
    SELECT "id" FROM "structure_function_jobs"
    WHERE "kind" = 'extractGodstone'
      AND "status" IN ('scheduled', 'resolving')
  );

UPDATE "structure_function_jobs"
SET "status" = 'cancelled', "terminal_at" = now()
WHERE "kind" = 'extractGodstone'
  AND "status" IN ('scheduled', 'resolving');

UPDATE "planet_structures"
SET "level" = 1, "version" = "version" + 1
WHERE "type" = 'citadelRelicCenter' AND "level" <> 1;

CREATE UNIQUE INDEX "due_jobs_active_relic_production_unique"
ON "due_jobs" ("entity_id")
WHERE "kind" = 'relic_production' AND "status" IN ('scheduled', 'resolving');

INSERT INTO "due_jobs" ("id", "kind", "entity_id", "due_at", "status", "attempts")
SELECT 'relic-production:' || ps."id", 'relic_production', ps."id",
       now() + interval '12 hours', 'scheduled', 0
FROM "planet_structures" ps
JOIN "planets" p ON p."id" = ps."planet_id"
WHERE ps."type" = 'citadelRelicCenter'
  AND ps."level" = 1
  AND p."planet_type" = 'citadel'
  AND p."citadel_type" IN ('red', 'yellow', 'blue')
  AND p."owner_id" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "due_jobs" dj
    WHERE dj."kind" = 'relic_production'
      AND dj."entity_id" = ps."id"
      AND dj."status" IN ('scheduled', 'resolving')
  )
ON CONFLICT DO NOTHING;
