CREATE TABLE "commander_skill_allocation_receipts" (
	"player_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"input_fingerprint" text NOT NULL,
	"season_id" text NOT NULL,
	"skill_key" text NOT NULL,
	"target_level" integer NOT NULL,
	"cost" integer NOT NULL,
	"result_state_version" integer NOT NULL,
	"receipt" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commander_skill_allocation_receipts_player_key_pk" PRIMARY KEY("player_id","idempotency_key"),
	CONSTRAINT "commander_skill_allocation_receipts_fingerprint_check" CHECK (char_length("input_fingerprint") = 64),
	CONSTRAINT "commander_skill_allocation_receipts_idempotency_key_check" CHECK (char_length("idempotency_key") between 8 and 128),
	CONSTRAINT "commander_skill_allocation_receipts_skill_key_check" CHECK ("skill_key" in ('metalSpecialist', 'gasSpecialist', 'crystalSpecialist', 'bargaining', 'storageSpecialist', 'smuggler', 'planetaryConstruction', 'engineer')),
	CONSTRAINT "commander_skill_allocation_receipts_level_check" CHECK ("target_level" between 1 and 10),
	CONSTRAINT "commander_skill_allocation_receipts_cost_check" CHECK ("cost" between 1 and 5),
	CONSTRAINT "commander_skill_allocation_receipts_state_version_check" CHECK ("result_state_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "commander_skill_allocation_receipts" ADD CONSTRAINT "commander_skill_allocation_receipts_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "commander_skill_allocation_receipts" ADD CONSTRAINT "commander_skill_receipts_season_fk" FOREIGN KEY ("season_id") REFERENCES "public"."commander_seasons"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE FUNCTION reject_commander_skill_allocation_receipt_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'commander skill allocation receipts are immutable' USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER commander_skill_allocation_receipts_immutable
BEFORE UPDATE OR DELETE ON "commander_skill_allocation_receipts"
FOR EACH ROW EXECUTE FUNCTION reject_commander_skill_allocation_receipt_mutation();
