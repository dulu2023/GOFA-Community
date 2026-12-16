CREATE OR REPLACE FUNCTION "enforce_one_relic_center_per_planet"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."type" = 'citadelRelicCenter' AND EXISTS (
    SELECT 1 FROM "planet_structures"
    WHERE "planet_id" = NEW."planet_id"
      AND "type" = 'citadelRelicCenter'
      AND "id" <> NEW."id"
  ) THEN
    RAISE EXCEPTION 'Each planet can have only one relic center'
      USING ERRCODE = '23505', CONSTRAINT = 'planet_structures_one_relic_center_per_planet';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "planet_structures_one_relic_center_per_planet"
BEFORE INSERT OR UPDATE OF "planet_id", "type" ON "planet_structures"
FOR EACH ROW EXECUTE FUNCTION "enforce_one_relic_center_per_planet"();
