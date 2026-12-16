CREATE TABLE "allied_tech_event_config" (
  "id" text PRIMARY KEY CONSTRAINT "allied_tech_event_config_id_check" CHECK ("id" = 'allied-tech'),
  "enabled" boolean NOT NULL DEFAULT false,
  "starts_at" timestamptz NOT NULL,
  "ends_at" timestamptz NOT NULL,
  "revision" integer NOT NULL DEFAULT 1 CONSTRAINT "allied_tech_event_config_revision_check" CHECK ("revision" > 0),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "allied_tech_event_config_window_check" CHECK ("ends_at" > "starts_at")
);
--> statement-breakpoint
INSERT INTO "allied_tech_event_config" ("id", "enabled", "starts_at", "ends_at")
VALUES ('allied-tech', false, '2026-10-05T16:00:00Z', '2026-10-07T16:00:00Z');
