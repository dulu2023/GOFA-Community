DROP TRIGGER IF EXISTS planets_require_assigned_birth_slot ON planets;
--> statement-breakpoint
DROP FUNCTION IF EXISTS require_assigned_birth_slot_for_occupation();
--> statement-breakpoint
DELETE FROM planet_birth_slots WHERE assigned_player_id IS NULL;
