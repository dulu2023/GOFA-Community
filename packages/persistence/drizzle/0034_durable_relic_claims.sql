DROP INDEX "due_jobs_active_relic_production_unique";
--> statement-breakpoint
ALTER TABLE "due_jobs"
  ADD COLUMN "actor_id" text,
  ADD COLUMN "ready_at" timestamp with time zone,
  ADD COLUMN "claimed_at" timestamp with time zone,
  ADD COLUMN "claim_receipt" jsonb,
  ADD COLUMN "invalid_reason" text;
--> statement-breakpoint
UPDATE "due_jobs" AS dj
SET "actor_id" = p."owner_id"
FROM "planet_structures" AS ps
JOIN "planets" AS p ON p."id" = ps."planet_id"
WHERE dj."kind" = 'relic_production'
  AND dj."entity_id" = ps."id"
  AND ps."type" = 'citadelRelicCenter'
  AND ps."level" = 1
  AND p."owner_id" IS NOT NULL
  AND p."planet_type" = 'citadel'
  AND p."citadel_type" IN ('red', 'yellow', 'blue');
--> statement-breakpoint
UPDATE "due_jobs"
SET "due_at" = "due_at" - interval '1 hour',
    "status" = 'scheduled',
    "lease_until" = NULL
WHERE "kind" = 'relic_production'
  AND "status" IN ('scheduled', 'resolving')
  AND "actor_id" IS NOT NULL;
--> statement-breakpoint
UPDATE "due_jobs"
SET "status" = 'invalidated',
    "lease_until" = NULL,
    "ready_at" = NULL,
    "claimed_at" = NULL,
    "claim_receipt" = NULL,
    "invalid_reason" = CASE
      WHEN "status" = 'resolved' THEN 'LEGACY_RELIC_PRODUCTION_RESOLVED'
      ELSE 'RELIC_PRODUCTION_SOURCE_INVALID'
    END
WHERE "kind" = 'relic_production'
  AND ("status" <> 'scheduled' OR "actor_id" IS NULL);
--> statement-breakpoint
INSERT INTO "due_jobs"
  ("id", "kind", "entity_id", "actor_id", "due_at", "status", "attempts")
SELECT '0034-relic-production:' || ps."id", 'relic_production', ps."id", p."owner_id",
       now() + interval '11 hours', 'scheduled', 0
FROM "planet_structures" AS ps
JOIN "planets" AS p ON p."id" = ps."planet_id"
WHERE ps."type" = 'citadelRelicCenter'
  AND ps."level" = 1
  AND p."owner_id" IS NOT NULL
  AND p."planet_type" = 'citadel'
  AND p."citadel_type" IN ('red', 'yellow', 'blue')
  AND NOT EXISTS (
    SELECT 1 FROM "due_jobs" AS dj
    WHERE dj."kind" = 'relic_production'
      AND dj."entity_id" = ps."id"
      AND dj."status" IN ('scheduled', 'resolving', 'readyToClaim')
  )
ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "due_jobs" ADD CONSTRAINT "due_jobs_actor_id_players_id_fk"
FOREIGN KEY ("actor_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "due_jobs_active_relic_production_unique"
ON "due_jobs" ("entity_id")
WHERE "kind" = 'relic_production'
  AND "status" IN ('scheduled', 'resolving', 'readyToClaim');
--> statement-breakpoint
ALTER TABLE "due_jobs" ADD CONSTRAINT "due_jobs_relic_lifecycle_check" CHECK (
  "kind" <> 'relic_production' OR (
    ("status" = 'scheduled' AND "actor_id" IS NOT NULL AND "lease_until" IS NULL
      AND "ready_at" IS NULL AND "claimed_at" IS NULL
      AND "claim_receipt" IS NULL AND "invalid_reason" IS NULL)
    OR ("status" = 'resolving' AND "actor_id" IS NOT NULL AND "lease_until" IS NOT NULL
      AND "ready_at" IS NULL AND "claimed_at" IS NULL
      AND "claim_receipt" IS NULL AND "invalid_reason" IS NULL)
    OR ("status" = 'readyToClaim' AND "actor_id" IS NOT NULL AND "lease_until" IS NULL
      AND "ready_at" IS NOT NULL AND "ready_at" >= "due_at" AND "claimed_at" IS NULL
      AND "claim_receipt" IS NULL AND "invalid_reason" IS NULL)
    OR ("status" = 'claimed' AND "actor_id" IS NOT NULL AND "lease_until" IS NULL
      AND "ready_at" IS NOT NULL AND "ready_at" >= "due_at"
      AND "claimed_at" IS NOT NULL AND "claimed_at" >= "ready_at"
      AND "claim_receipt" IS NOT NULL AND "invalid_reason" IS NULL)
    OR ("status" = 'invalidated' AND "lease_until" IS NULL
      AND "claimed_at" IS NULL AND "claim_receipt" IS NULL
      AND "invalid_reason" IS NOT NULL AND char_length("invalid_reason") > 0)
  )
);
