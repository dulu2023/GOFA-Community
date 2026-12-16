ALTER TABLE systems ADD COLUMN map_region text NOT NULL DEFAULT 'main';
ALTER TABLE systems ADD CONSTRAINT systems_map_region_check
  CHECK (map_region IN ('main', 'voidFortress'));
CREATE INDEX systems_map_region_idx ON systems(map_region, id);
--> statement-breakpoint
ALTER TABLE void_outposts ADD COLUMN profile text NOT NULL DEFAULT 'standard';
ALTER TABLE void_outposts ADD CONSTRAINT void_outposts_profile_check
  CHECK (profile IN ('standard', 'fortress'));
CREATE INDEX void_outposts_profile_active_idx ON void_outposts(profile, decision_at)
  WHERE lost_at IS NULL;
--> statement-breakpoint
CREATE TABLE void_hostility_events (
  order_id text PRIMARY KEY REFERENCES fleet_orders(id) ON DELETE RESTRICT,
  engagement_id text NOT NULL REFERENCES battle_engagements(id) ON DELETE RESTRICT,
  attacker_player_id text NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
  defender_void_player_id text NOT NULL REFERENCES void_npc_players(player_id) ON DELETE RESTRICT,
  target_planet_id text NOT NULL REFERENCES planets(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX void_hostility_events_attacker_occurred_idx
  ON void_hostility_events(attacker_player_id, occurred_at DESC);
--> statement-breakpoint
INSERT INTO void_hostility_events (
  order_id,
  engagement_id,
  attacker_player_id,
  defender_void_player_id,
  target_planet_id,
  occurred_at
)
SELECT DISTINCT ON (participant.order_id)
  participant.order_id,
  engagement.id,
  participant.player_id,
  engagement.defender_id,
  engagement.target_planet_id,
  participant.arrival_at
FROM battle_engagement_participants participant
JOIN battle_engagements engagement ON engagement.id = participant.engagement_id
JOIN void_npc_players npc ON npc.player_id = engagement.defender_id
WHERE participant.side = 'attacker'
  AND participant.order_id IS NOT NULL
  AND participant.player_id <> engagement.defender_id
ORDER BY participant.order_id, participant.arrival_at ASC, engagement.id ASC
ON CONFLICT (order_id) DO NOTHING;
