CREATE TABLE alliance_governance (
 alliance_id text PRIMARY KEY REFERENCES alliances(id) ON DELETE CASCADE,
 description text NOT NULL DEFAULT '', flag text NOT NULL DEFAULT 'star',
 capacity_floor integer NOT NULL DEFAULT 0 CHECK (capacity_floor>=0), legacy boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE alliance_offices (
 player_id text PRIMARY KEY REFERENCES alliance_members(player_id) ON DELETE CASCADE,
 role text NOT NULL DEFAULT 'member' CHECK (role IN ('member','seniorMember','officer','seniorOfficer','leader')),
 joined_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE alliance_requests (
 id text PRIMARY KEY, kind text NOT NULL CHECK(kind IN ('application','invitation','friendship','peace')),
 alliance_id text NOT NULL REFERENCES alliances(id) ON DELETE CASCADE,
 target_alliance_id text REFERENCES alliances(id) ON DELETE CASCADE,
 player_id text REFERENCES players(id) ON DELETE CASCADE, actor_id text NOT NULL REFERENCES players(id),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected','withdrawn','invalidated')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX alliance_requests_pending ON alliance_requests(alliance_id,status);
CREATE TABLE alliance_events (id text PRIMARY KEY, alliance_id text NOT NULL, actor_id text NOT NULL, body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX alliance_events_timeline ON alliance_events(alliance_id,created_at);
CREATE TABLE alliance_command_receipts (
 actor_id text NOT NULL REFERENCES players(id) ON DELETE CASCADE, command_id text NOT NULL,
 fingerprint text NOT NULL, result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(actor_id,command_id)
);
-- Stable legacy bootstrap only; never rename alliances, reassign membership or alter diplomacy.
INSERT INTO alliance_governance(alliance_id,capacity_floor,legacy)
 SELECT a.id,greatest(49,(SELECT count(*) FROM alliance_members m WHERE m.alliance_id=a.id)),true FROM alliances a;
INSERT INTO alliance_offices(player_id,role)
 SELECT player_id,CASE WHEN row_number() OVER(PARTITION BY alliance_id ORDER BY player_id)=1 THEN 'leader' ELSE 'member' END FROM alliance_members;
