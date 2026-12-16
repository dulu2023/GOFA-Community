CREATE TABLE IF NOT EXISTS void_reward_threshold_reconciliations (
  engagement_id text NOT NULL,
  player_id text NOT NULL,
  credited_crystals integer NOT NULL,
  corrected_crystals integer NOT NULL,
  excess_crystals integer NOT NULL,
  reconciled_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT void_reward_threshold_reconciliations_pk
    PRIMARY KEY (engagement_id, player_id),
  CONSTRAINT void_reward_threshold_reconciliations_values_check
    CHECK (
      credited_crystals >= 0
      AND corrected_crystals >= 0
      AND excess_crystals > 0
      AND excess_crystals = credited_crystals - corrected_crystals
    )
);
--> statement-breakpoint
ALTER TABLE void_battle_reward_receipts
  DROP CONSTRAINT IF EXISTS void_battle_reward_receipts_nonnegative;
--> statement-breakpoint
ALTER TABLE void_battle_reward_receipts
  DROP CONSTRAINT IF EXISTS void_battle_reward_receipts_crystals_check;
--> statement-breakpoint
ALTER TABLE void_battle_reward_receipts
  DROP CONSTRAINT IF EXISTS void_battle_reward_receipts_combat_kills_check;
--> statement-breakpoint
ALTER TABLE void_battle_reward_receipts
  DROP CONSTRAINT IF EXISTS void_battle_reward_receipts_check;
--> statement-breakpoint
WITH classified_receipts AS (
  SELECT
    receipt.engagement_id,
    receipt.player_id,
    CASE WHEN EXISTS (
      SELECT 1
      FROM battle_engagement_phases phase
      WHERE phase.engagement_id = receipt.engagement_id
        AND phase.phase = 'ship'
        AND (
          (
            phase.outcome = 'attacker'
            AND (
              EXISTS (
                SELECT 1
                FROM battle_engagements engagement
                WHERE engagement.id = receipt.engagement_id
                  AND engagement.attacker_id = receipt.player_id
              )
              OR EXISTS (
                SELECT 1
                FROM battle_engagement_participants participant
                WHERE participant.engagement_id = receipt.engagement_id
                  AND participant.player_id = receipt.player_id
                  AND participant.side = 'attacker'
              )
            )
          )
          OR (
            phase.outcome = 'defender'
            AND (
              EXISTS (
                SELECT 1
                FROM battle_engagements engagement
                WHERE engagement.id = receipt.engagement_id
                  AND engagement.defender_id = receipt.player_id
              )
              OR EXISTS (
                SELECT 1
                FROM battle_engagement_participants participant
                WHERE participant.engagement_id = receipt.engagement_id
                  AND participant.player_id = receipt.player_id
                  AND participant.side = 'defender'
              )
            )
          )
        )
    )
      THEN floor(receipt.combat_kills / 1000.0)::integer
      ELSE floor(receipt.combat_kills / 2000.0)::integer
    END AS corrected_crystals
  FROM void_battle_reward_receipts receipt
), credited_receipts AS (
  SELECT
    classified.*,
    CASE
      WHEN outbox.payload ->> 'voidCrystalsAwarded' ~ '^[0-9]{1,10}$'
        THEN (outbox.payload ->> 'voidCrystalsAwarded')::bigint
      ELSE NULL
    END AS credited_crystals
  FROM classified_receipts classified
  JOIN outbox_events outbox
    ON outbox.id = 'void-crystals:' || classified.engagement_id || ':' || classified.player_id
   AND outbox.type = 'mothership.changed'
   AND outbox.entity_id = classified.player_id
), inserted_reconciliations AS (
  INSERT INTO void_reward_threshold_reconciliations (
    engagement_id,
    player_id,
    credited_crystals,
    corrected_crystals,
    excess_crystals,
    reconciled_at
  )
  SELECT
    engagement_id,
    player_id,
    credited_crystals::integer,
    corrected_crystals,
    (credited_crystals - corrected_crystals)::integer,
    now()
  FROM credited_receipts
  WHERE credited_crystals BETWEEN 0 AND 2147483647
    AND credited_crystals > corrected_crystals
  ON CONFLICT (engagement_id, player_id) DO NOTHING
  RETURNING player_id, excess_crystals
), player_corrections AS (
  SELECT player_id, sum(excess_crystals)::bigint AS excess_crystals
  FROM inserted_reconciliations
  GROUP BY player_id
)
UPDATE player_void_crystals wallet
SET
  count = greatest(
    0::bigint,
    wallet.count::bigint - correction.excess_crystals
  )::integer,
  updated_at = now()
FROM player_corrections correction
WHERE wallet.player_id = correction.player_id;
--> statement-breakpoint
WITH classified_receipts AS (
  SELECT
    receipt.engagement_id,
    receipt.player_id,
    receipt.combat_kills,
    CASE WHEN EXISTS (
      SELECT 1
      FROM battle_engagement_phases phase
      WHERE phase.engagement_id = receipt.engagement_id
        AND phase.phase = 'ship'
        AND (
          (
            phase.outcome = 'attacker'
            AND (
              EXISTS (
                SELECT 1
                FROM battle_engagements engagement
                WHERE engagement.id = receipt.engagement_id
                  AND engagement.attacker_id = receipt.player_id
              )
              OR EXISTS (
                SELECT 1
                FROM battle_engagement_participants participant
                WHERE participant.engagement_id = receipt.engagement_id
                  AND participant.player_id = receipt.player_id
                  AND participant.side = 'attacker'
              )
            )
          )
          OR (
            phase.outcome = 'defender'
            AND (
              EXISTS (
                SELECT 1
                FROM battle_engagements engagement
                WHERE engagement.id = receipt.engagement_id
                  AND engagement.defender_id = receipt.player_id
              )
              OR EXISTS (
                SELECT 1
                FROM battle_engagement_participants participant
                WHERE participant.engagement_id = receipt.engagement_id
                  AND participant.player_id = receipt.player_id
                  AND participant.side = 'defender'
              )
            )
          )
        )
    ) THEN 1000.0 ELSE 2000.0 END AS threshold
  FROM void_battle_reward_receipts receipt
)
UPDATE void_battle_reward_receipts receipt
SET crystals = floor(classified.combat_kills / classified.threshold)
FROM classified_receipts classified
WHERE receipt.engagement_id = classified.engagement_id
  AND receipt.player_id = classified.player_id
  AND receipt.crystals <> floor(classified.combat_kills / classified.threshold);
--> statement-breakpoint
ALTER TABLE void_battle_reward_receipts
  ADD CONSTRAINT void_battle_reward_receipts_nonnegative
  CHECK (
    combat_kills >= 0
    AND (
      crystals = floor(combat_kills / 1000.0)
      OR crystals = floor(combat_kills / 2000.0)
    )
  );
