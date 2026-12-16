UPDATE planet_economies AS economy
SET owner_id = planet.owner_id
FROM planets AS planet
WHERE economy.planet_id = planet.id
  AND planet.owner_id IS NOT NULL
  AND economy.owner_id <> planet.owner_id;
--> statement-breakpoint
INSERT INTO planet_economies (
  planet_id, owner_id,
  per_hour_metal, per_hour_gas, per_hour_crystal,
  inventory_metal, inventory_gas, inventory_crystal
)
SELECT id, owner_id,
  GREATEST(1, ROUND(efficiency * abundance_metal))::integer,
  GREATEST(1, ROUND(efficiency * abundance_gas))::integer,
  GREATEST(1, ROUND(efficiency * abundance_crystal))::integer,
  0, 0, 0
FROM planets
WHERE owner_id IS NOT NULL
ON CONFLICT (planet_id) DO NOTHING;
