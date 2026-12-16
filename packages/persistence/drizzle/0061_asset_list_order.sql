-- Historical acquisition times are unknown. Keep historical assets first;
-- only future acquisitions and carrier creations receive a real timestamp.
ALTER TABLE "planets" ADD COLUMN "owner_acquired_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN "created_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "fleets" ALTER COLUMN "created_at" SET DEFAULT clock_timestamp();
--> statement-breakpoint
CREATE FUNCTION track_planet_acquisition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.owner_acquired_at := CASE WHEN NEW.owner_id IS NOT NULL THEN clock_timestamp() ELSE NULL END;
  ELSIF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    NEW.owner_acquired_at := CASE WHEN NEW.owner_id IS NOT NULL THEN clock_timestamp() ELSE NULL END;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER planets_track_acquisition BEFORE INSERT OR UPDATE OF owner_id ON "planets"
FOR EACH ROW EXECUTE FUNCTION track_planet_acquisition();
