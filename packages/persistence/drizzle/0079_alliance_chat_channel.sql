CREATE TABLE alliance_channel_messages (
 sequence bigserial PRIMARY KEY,
 alliance_id text NOT NULL REFERENCES alliances(id) ON DELETE CASCADE,
 sender_id text NOT NULL REFERENCES players(id),
 body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 1000),
 created_at timestamptz NOT NULL,
 command_id text NOT NULL,
 UNIQUE(sender_id,command_id)
);
CREATE INDEX alliance_channel_history ON alliance_channel_messages(alliance_id,sequence DESC);
CREATE INDEX alliance_channel_cooldown ON alliance_channel_messages(sender_id,created_at DESC);
CREATE TABLE alliance_channel_reads (
 alliance_id text NOT NULL REFERENCES alliances(id) ON DELETE CASCADE,
 player_id text NOT NULL REFERENCES players(id) ON DELETE CASCADE,
 sequence bigint NOT NULL DEFAULT 0 CHECK(sequence>=0),
 PRIMARY KEY(alliance_id,player_id)
);
