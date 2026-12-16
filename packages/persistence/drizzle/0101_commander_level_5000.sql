-- Extend commander progression to level 5000 without rewriting player state.
-- The XP curve is unchanged; bigint casts prevent overflow in constraint arithmetic.
ALTER TABLE players DROP CONSTRAINT IF EXISTS players_total_xp_units_check;
ALTER TABLE players DROP CONSTRAINT IF EXISTS players_commander_level_check;
ALTER TABLE players DROP CONSTRAINT IF EXISTS players_commander_level_xp_check;
ALTER TABLE player_season_states DROP CONSTRAINT IF EXISTS player_season_states_total_xp_check;
ALTER TABLE player_season_states DROP CONSTRAINT IF EXISTS player_season_states_commander_level_check;
ALTER TABLE player_season_states DROP CONSTRAINT IF EXISTS player_season_states_level_xp_check;
ALTER TABLE commander_season_records DROP CONSTRAINT IF EXISTS commander_season_records_level_check;
ALTER TABLE commander_season_records DROP CONSTRAINT IF EXISTS commander_season_records_total_xp_check;
--> statement-breakpoint
ALTER TABLE players ADD CONSTRAINT players_total_xp_units_check CHECK (total_xp_units between 0 and 1683663200) NOT VALID;
ALTER TABLE players ADD CONSTRAINT players_commander_level_check CHECK (commander_level between 1 and 5000) NOT VALID;
ALTER TABLE players ADD CONSTRAINT players_commander_level_xp_check CHECK (
  total_xp_units >= (((commander_level - 1)::bigint * (3868 + 134::bigint * (commander_level - 2))) / 2)
  AND (commander_level = 5000 OR total_xp_units < (commander_level::bigint * (3868 + 134::bigint * (commander_level - 1)) / 2))
) NOT VALID;
ALTER TABLE player_season_states ADD CONSTRAINT player_season_states_total_xp_check CHECK (total_xp_units between 0 and 1683663200) NOT VALID;
ALTER TABLE player_season_states ADD CONSTRAINT player_season_states_commander_level_check CHECK (commander_level between 1 and 5000) NOT VALID;
ALTER TABLE player_season_states ADD CONSTRAINT player_season_states_level_xp_check CHECK (
  total_xp_units >= (((commander_level - 1)::bigint * (3868 + 134::bigint * (commander_level - 2))) / 2)
  AND (commander_level = 5000 OR total_xp_units < (commander_level::bigint * (3868 + 134::bigint * (commander_level - 1)) / 2))
) NOT VALID;
ALTER TABLE commander_season_records ADD CONSTRAINT commander_season_records_level_check CHECK (final_level between 1 and 5000) NOT VALID;
ALTER TABLE commander_season_records ADD CONSTRAINT commander_season_records_total_xp_check CHECK (final_total_xp_units between 0 and 1683663200) NOT VALID;
