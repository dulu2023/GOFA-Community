CREATE TABLE IF NOT EXISTS void_identity_reconciliations (
  entity_kind text NOT NULL,
  entity_id text NOT NULL,
  reserved_value text NOT NULL,
  original_value text NOT NULL,
  original_key text,
  replacement_value text NOT NULL,
  replacement_key text,
  reconciled_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT void_identity_reconciliations_pk
    PRIMARY KEY (entity_kind, entity_id, reserved_value),
  CONSTRAINT void_identity_reconciliations_kind_check
    CHECK (entity_kind IN ('player-name', 'alliance-name', 'alliance-tag'))
);
--> statement-breakpoint
DO $$
DECLARE
  conflict record;
  candidate text;
  candidate_key text;
  attempt integer;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM players npc
    JOIN void_npc_players marker ON marker.player_id = npc.id
    WHERE npc.id = 'void-npc-faction'
  ) THEN
    SELECT id, name, name_key
    INTO conflict
    FROM players
    WHERE id <> 'void-npc-faction'
      AND name_key = 'void #1309'
    ORDER BY id
    LIMIT 1;

    IF FOUND THEN
      attempt := 0;
      LOOP
        candidate := 'VOID legacy ' || substr(md5(conflict.id || ':' || attempt), 1, 12);
        candidate_key := normalize_player_name_key(candidate);
        EXIT WHEN NOT EXISTS (
          SELECT 1 FROM players
          WHERE id <> conflict.id AND name_key = candidate_key
        );
        attempt := attempt + 1;
      END LOOP;

      INSERT INTO void_identity_reconciliations (
        entity_kind, entity_id, reserved_value,
        original_value, original_key, replacement_value, replacement_key
      ) VALUES (
        'player-name', conflict.id, 'VOID #1309',
        conflict.name, conflict.name_key, candidate, candidate_key
      ) ON CONFLICT (entity_kind, entity_id, reserved_value) DO NOTHING;

      UPDATE players
      SET name = candidate, name_key = candidate_key
      WHERE id = conflict.id;
    END IF;
  END IF;
END $$;
--> statement-breakpoint
UPDATE players SET name = 'VOID #1309', name_key = 'void #1309'
WHERE id = 'void-npc-faction'
  AND EXISTS (SELECT 1 FROM void_npc_players WHERE player_id = players.id);
--> statement-breakpoint
DO $$
DECLARE
  conflict record;
  candidate text;
  candidate_key text;
  attempt integer;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM alliances void_alliance
    JOIN alliance_members member ON member.alliance_id = void_alliance.id
    JOIN void_npc_players marker ON marker.player_id = member.player_id
    WHERE void_alliance.id = 'alliance-void'
      AND member.player_id = 'void-npc-faction'
  ) THEN
    FOR conflict IN
      SELECT id, name
      FROM alliances
      WHERE id <> 'alliance-void'
        AND lower(normalize(btrim(name), NFKC) COLLATE "und-x-icu") =
          lower(normalize('~The Voids~', NFKC) COLLATE "und-x-icu")
      ORDER BY id
    LOOP
      attempt := 0;
      LOOP
        candidate := '~The Voids~ (L:' || substr(md5(conflict.id || ':' || attempt), 1, 12) || ')';
        candidate_key := lower(normalize(btrim(candidate), NFKC) COLLATE "und-x-icu");
        EXIT WHEN NOT EXISTS (
          SELECT 1 FROM alliances
          WHERE id <> conflict.id
            AND lower(normalize(btrim(name), NFKC) COLLATE "und-x-icu") = candidate_key
        );
        attempt := attempt + 1;
      END LOOP;

      INSERT INTO void_identity_reconciliations (
        entity_kind, entity_id, reserved_value,
        original_value, original_key, replacement_value, replacement_key
      ) VALUES (
        'alliance-name', conflict.id, '~The Voids~',
        conflict.name,
        lower(normalize(btrim(conflict.name), NFKC) COLLATE "und-x-icu"),
        candidate, candidate_key
      ) ON CONFLICT (entity_kind, entity_id, reserved_value) DO NOTHING;

      UPDATE alliances SET name = candidate WHERE id = conflict.id;
    END LOOP;

    FOR conflict IN
      SELECT id, tag
      FROM alliances
      WHERE id <> 'alliance-void'
        AND lower(normalize(btrim(tag), NFKC) COLLATE "und-x-icu") =
          lower(normalize('~V~', NFKC) COLLATE "und-x-icu")
      ORDER BY id
    LOOP
      attempt := 0;
      LOOP
        candidate := upper(substr(md5(conflict.id || ':' || attempt), 1, 3));
        candidate_key := lower(normalize(btrim(candidate), NFKC) COLLATE "und-x-icu");
        EXIT WHEN NOT EXISTS (
          SELECT 1 FROM alliances
          WHERE id <> conflict.id
            AND lower(normalize(btrim(tag), NFKC) COLLATE "und-x-icu") = candidate_key
        );
        attempt := attempt + 1;
      END LOOP;

      INSERT INTO void_identity_reconciliations (
        entity_kind, entity_id, reserved_value,
        original_value, original_key, replacement_value, replacement_key
      ) VALUES (
        'alliance-tag', conflict.id, '~V~',
        conflict.tag,
        lower(normalize(btrim(conflict.tag), NFKC) COLLATE "und-x-icu"),
        candidate, candidate_key
      ) ON CONFLICT (entity_kind, entity_id, reserved_value) DO NOTHING;

      UPDATE alliances SET tag = candidate WHERE id = conflict.id;
    END LOOP;
  END IF;
END $$;
--> statement-breakpoint
UPDATE alliances SET name = '~The Voids~', tag = '~V~', color = '#ae0692'
WHERE id = 'alliance-void'
  AND EXISTS (
    SELECT 1 FROM alliance_members m JOIN void_npc_players n ON n.player_id = m.player_id
    WHERE m.alliance_id = alliances.id AND m.player_id = 'void-npc-faction'
  );
