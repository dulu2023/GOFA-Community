ALTER TABLE void_battle_reward_receipts
  DROP CONSTRAINT IF EXISTS void_battle_reward_receipts_nonnegative;
--> statement-breakpoint
ALTER TABLE void_battle_reward_receipts
  ADD CONSTRAINT void_battle_reward_receipts_nonnegative
  CHECK (combat_kills >= 0 AND (crystals = floor(combat_kills / 1000.0) OR crystals = floor(combat_kills / 2000.0)));
