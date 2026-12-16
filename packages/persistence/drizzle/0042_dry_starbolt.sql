CREATE TABLE "redemption_code_claims" (
	"player_id" text NOT NULL,
	"code" text NOT NULL,
	"reward_credits" integer NOT NULL,
	"redeemed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "redemption_code_claims_player_code_pk" PRIMARY KEY("player_id","code"),
	CONSTRAINT "redemption_code_claims_code_check" CHECK (char_length("redemption_code_claims"."code") between 1 and 64),
	CONSTRAINT "redemption_code_claims_reward_check" CHECK ("redemption_code_claims"."reward_credits" > 0)
);
--> statement-breakpoint
ALTER TABLE "redemption_code_claims" ADD CONSTRAINT "redemption_code_claims_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;