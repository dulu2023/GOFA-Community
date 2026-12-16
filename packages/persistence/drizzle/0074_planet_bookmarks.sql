CREATE TABLE planet_bookmarks (
  player_id text NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  planet_id text NOT NULL REFERENCES planets(id) ON DELETE CASCADE,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (player_id, planet_id),
  CONSTRAINT planet_bookmarks_note_length CHECK (char_length(note) <= 120)
);
