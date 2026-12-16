CREATE TABLE alliance_conversations (
 id text PRIMARY KEY, alliance_id text NOT NULL REFERENCES alliances(id) ON DELETE CASCADE,
 title text NOT NULL, creator_id text NOT NULL REFERENCES players(id), created_at timestamptz NOT NULL,
 updated_at timestamptz NOT NULL, last_sequence integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE alliance_conversation_participants (
 conversation_id text NOT NULL REFERENCES alliance_conversations(id) ON DELETE CASCADE,
 player_id text NOT NULL REFERENCES players(id) ON DELETE CASCADE,
 membership_since timestamptz NOT NULL, read_sequence integer NOT NULL DEFAULT 0,
 PRIMARY KEY(conversation_id,player_id)
);
--> statement-breakpoint
CREATE TABLE alliance_conversation_messages (
 id text PRIMARY KEY, conversation_id text NOT NULL REFERENCES alliance_conversations(id) ON DELETE CASCADE,
 sender_id text NOT NULL REFERENCES players(id), body text NOT NULL, created_at timestamptz NOT NULL,
 sequence integer NOT NULL, command_id text NOT NULL, fingerprint text NOT NULL,
 UNIQUE(sender_id,command_id), UNIQUE(conversation_id,sequence)
);
--> statement-breakpoint
CREATE INDEX alliance_conversation_member_idx ON alliance_conversation_participants(player_id,conversation_id);
