-- Extend commander progression and the linked planet-capacity lookup to level 1000.
-- Existing XP, levels, skills, planets and licenses are preserved.
ALTER TABLE players DROP CONSTRAINT players_total_xp_units_check;
ALTER TABLE players DROP CONSTRAINT players_commander_level_check;
ALTER TABLE players DROP CONSTRAINT players_commander_level_xp_check;
ALTER TABLE player_season_states DROP CONSTRAINT player_season_states_total_xp_check;
ALTER TABLE player_season_states DROP CONSTRAINT player_season_states_commander_level_check;
ALTER TABLE player_season_states DROP CONSTRAINT player_season_states_level_xp_check;
ALTER TABLE commander_season_records DROP CONSTRAINT commander_season_records_level_check;
ALTER TABLE commander_season_records DROP CONSTRAINT commander_season_records_total_xp_check;
--> statement-breakpoint
ALTER TABLE players ADD CONSTRAINT players_total_xp_units_check CHECK (total_xp_units between 0 and 68731200);
ALTER TABLE players ADD CONSTRAINT players_commander_level_check CHECK (commander_level between 1 and 1000);
ALTER TABLE players ADD CONSTRAINT players_commander_level_xp_check CHECK (
  total_xp_units >= ((commander_level - 1) * (3868 + 134 * (commander_level - 2)) / 2)
  AND (commander_level = 1000 OR total_xp_units < (commander_level * (3868 + 134 * (commander_level - 1)) / 2))
);
ALTER TABLE player_season_states ADD CONSTRAINT player_season_states_total_xp_check CHECK (total_xp_units between 0 and 68731200);
ALTER TABLE player_season_states ADD CONSTRAINT player_season_states_commander_level_check CHECK (commander_level between 1 and 1000);
ALTER TABLE player_season_states ADD CONSTRAINT player_season_states_level_xp_check CHECK (
  total_xp_units >= ((commander_level - 1) * (3868 + 134 * (commander_level - 2)) / 2)
  AND (commander_level = 1000 OR total_xp_units < (commander_level * (3868 + 134 * (commander_level - 1)) / 2))
);
ALTER TABLE commander_season_records ADD CONSTRAINT commander_season_records_level_check CHECK (final_level between 1 and 1000);
ALTER TABLE commander_season_records ADD CONSTRAINT commander_season_records_total_xp_check CHECK (final_total_xp_units between 0 and 68731200);
