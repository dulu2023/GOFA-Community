ALTER TABLE battle_engagements ADD COLUMN combat_at timestamptz;
-- NULL preserves already-active historical engagements and their frozen rules.
