CREATE TABLE IF NOT EXISTS "fleet_groups" (
  "id" text PRIMARY KEY NOT NULL,
  "owner_id" text NOT NULL REFERENCES "players"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "fleet_groups_name_check" CHECK (char_length(trim("name")) between 1 and 24)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fleet_groups_owner_idx" ON "fleet_groups" ("owner_id", "created_at", "id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fleet_group_members" (
  "group_id" text NOT NULL REFERENCES "fleet_groups"("id") ON DELETE CASCADE,
  "fleet_id" text NOT NULL REFERENCES "fleets"("id") ON DELETE CASCADE,
  "ordinal" integer NOT NULL,
  CONSTRAINT "fleet_group_members_pk" PRIMARY KEY ("group_id", "fleet_id"),
  CONSTRAINT "fleet_group_members_fleet_unique" UNIQUE ("fleet_id"),
  CONSTRAINT "fleet_group_members_ordinal_unique" UNIQUE ("group_id", "ordinal"),
  CONSTRAINT "fleet_group_members_ordinal_check" CHECK ("ordinal" >= 0)
);
