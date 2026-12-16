ALTER TABLE planet_blueprint_integrations
  ADD COLUMN IF NOT EXISTS level integer NOT NULL DEFAULT 1;
UPDATE planet_blueprint_integrations SET level = CASE
  WHEN status = 'certifying' THEN 0
  ELSE 1 + efficiency_bonus_ppm / 100 END;
ALTER TABLE planet_blueprint_integrations
  DROP CONSTRAINT IF EXISTS planet_blueprint_integrations_efficiency_check;
ALTER TABLE planet_blueprint_integrations
  ADD CONSTRAINT planet_blueprint_integrations_efficiency_check CHECK (efficiency_bonus_ppm BETWEEN 0 AND 900);
ALTER TABLE planet_blueprint_integrations
  DROP CONSTRAINT IF EXISTS planet_blueprint_integrations_level_check;
ALTER TABLE planet_blueprint_integrations
  ADD CONSTRAINT planet_blueprint_integrations_level_check CHECK (level BETWEEN 0 AND 10);
