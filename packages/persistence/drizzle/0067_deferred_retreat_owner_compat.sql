-- Some early 0066 installs predate the owner context column. Preserve queued
-- retreats while bringing those saves forward; current installs are unchanged.
ALTER TABLE alliance_deferred_retreats ADD COLUMN IF NOT EXISTS former_owner_id text;
--> statement-breakpoint
UPDATE alliance_deferred_retreats r
SET former_owner_id = coalesce(p.owner_id, f.owner_id)
FROM planets p, fleets f
WHERE r.planet_id=p.id AND r.fleet_id=f.id AND r.former_owner_id IS NULL;
--> statement-breakpoint
ALTER TABLE alliance_deferred_retreats ALTER COLUMN former_owner_id SET NOT NULL;
