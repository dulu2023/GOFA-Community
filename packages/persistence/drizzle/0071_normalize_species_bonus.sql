-- Older recovered seed rows stored affinity as 0.5/1.0. The current
-- presentation contract is 0%, 10%, or 20%; normalize only out-of-range
-- rows and leave valid legacy values untouched.
UPDATE planets
SET species_bonus_value = CASE
  WHEN planet_type = 'citadel' OR species_bonus_species = 'all' THEN 0.1
  WHEN (planet_type = 'rocky' AND species_bonus_species = 'terran')
    OR (planet_type = 'desert' AND species_bonus_species = 'terran')
    OR (planet_type IN ('oceanic', 'icy') AND species_bonus_species = 'nivelian')
    OR (planet_type = 'jungle' AND species_bonus_species = 'vossk')
    OR (planet_type = 'volcanic' AND species_bonus_species = 'vossk') THEN 0.2
  WHEN (planet_type = 'rocky' AND species_bonus_species = 'nivelian')
    OR (planet_type = 'desert' AND species_bonus_species = 'vossk')
    OR (planet_type IN ('oceanic', 'icy') AND species_bonus_species = 'terran')
    OR (planet_type = 'jungle' AND species_bonus_species = 'nivelian')
    OR (planet_type = 'volcanic' AND species_bonus_species = 'terran') THEN 0.1
  ELSE 0
END
WHERE species_bonus_value > 0.2;
