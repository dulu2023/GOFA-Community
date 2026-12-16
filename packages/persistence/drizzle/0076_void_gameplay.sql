CREATE TABLE player_void_crystals (
 player_id text PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
 count integer NOT NULL DEFAULT 0 CHECK (count >= 0), updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE void_npc_players (
 player_id text PRIMARY KEY REFERENCES players(id) ON DELETE RESTRICT,
 enabled boolean NOT NULL DEFAULT false, next_respawn_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE player_activity (
 player_id text PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
 last_active_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO player_activity(player_id) SELECT id FROM players;
--> statement-breakpoint
CREATE TABLE void_outposts (
 id text PRIMARY KEY, planet_id text NOT NULL UNIQUE REFERENCES planets(id) ON DELETE RESTRICT,
 npc_player_id text NOT NULL REFERENCES void_npc_players(player_id) ON DELETE RESTRICT,
 production_at timestamptz NOT NULL, decision_at timestamptz NOT NULL,
 lost_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE void_fleet_origins (
 fleet_id text PRIMARY KEY REFERENCES fleets(id) ON DELETE CASCADE,
 outpost_id text NOT NULL REFERENCES void_outposts(id) ON DELETE RESTRICT
);
CREATE INDEX void_fleet_origins_outpost_idx ON void_fleet_origins(outpost_id);
--> statement-breakpoint
CREATE TABLE void_battle_reward_receipts (
 engagement_id text NOT NULL REFERENCES battle_engagements(id) ON DELETE RESTRICT,
 player_id text NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
 combat_kills integer NOT NULL CHECK(combat_kills >= 0),
 crystals integer NOT NULL CHECK(crystals = floor(combat_kills / 1000.0)),
 awarded_at timestamptz NOT NULL, PRIMARY KEY(engagement_id,player_id)
);
