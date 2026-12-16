-- Permanent servers keep the existing progression identity and all player XP.
-- Accept the permanent endpoint as well as historical 90-day season windows.
ALTER TABLE commander_seasons DROP CONSTRAINT IF EXISTS commander_seasons_duration_check;
ALTER TABLE commander_seasons ADD CONSTRAINT commander_seasons_duration_check
  CHECK (ends_at = starts_at + interval '90 days'
    OR ends_at = timestamptz '9999-12-31 00:00:00+00');
UPDATE commander_seasons
SET ends_at = timestamptz '9999-12-31 00:00:00+00',
    freezes_at = timestamptz '9999-12-30 00:00:00+00',
    settles_at = timestamptz '9999-12-31 00:00:00+00'
WHERE id = 'season-initial-0032' AND status = 'active';
