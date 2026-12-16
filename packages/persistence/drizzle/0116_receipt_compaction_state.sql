CREATE TABLE IF NOT EXISTS receipt_compaction_state (
  id text PRIMARY KEY,
  after_key text,
  next_pass_at timestamptz NOT NULL DEFAULT now(),
  last_completed_at timestamptz,
  scanned bigint NOT NULL DEFAULT 0,
  compacted bigint NOT NULL DEFAULT 0,
  saved_bytes bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
