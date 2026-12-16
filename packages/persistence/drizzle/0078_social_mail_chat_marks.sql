CREATE TABLE player_mail (
 id text PRIMARY KEY, sender_id text NOT NULL REFERENCES players(id), recipient_id text NOT NULL REFERENCES players(id),
 title text NOT NULL CHECK(char_length(title) BETWEEN 1 AND 120), body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 5000),
 created_at timestamptz NOT NULL, read_at timestamptz, sender_deleted_at timestamptz, recipient_deleted_at timestamptz,
 command_id text NOT NULL, fingerprint text NOT NULL, UNIQUE(sender_id,command_id)
);
CREATE INDEX player_mail_recipient ON player_mail(recipient_id,created_at DESC);
CREATE INDEX player_mail_sender ON player_mail(sender_id,created_at DESC);
CREATE TABLE global_chat_messages (
 sequence bigserial PRIMARY KEY, sender_id text NOT NULL REFERENCES players(id), body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 1000),
 created_at timestamptz NOT NULL, command_id text NOT NULL, UNIQUE(sender_id,command_id)
);
CREATE TABLE global_chat_reads (player_id text PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE, sequence bigint NOT NULL DEFAULT 0 CHECK(sequence>=0));
CREATE TABLE alliance_planet_marks (
 alliance_id text NOT NULL REFERENCES alliances(id) ON DELETE CASCADE, planet_id text NOT NULL REFERENCES planets(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('attack','defend')), creator_id text NOT NULL REFERENCES players(id), created_at timestamptz NOT NULL,
 PRIMARY KEY(alliance_id,planet_id)
);
