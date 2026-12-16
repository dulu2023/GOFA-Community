CREATE TABLE "playtest_auth_handles" (
	"id" text PRIMARY KEY NOT NULL,
	"selector" text NOT NULL,
	"secret_digest" text NOT NULL,
	"purpose" text NOT NULL,
	"state" text DEFAULT 'grant' NOT NULL,
	"request_fingerprint" text,
	"player_id" text,
	"credential_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"authenticated_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "playtest_auth_handles_purpose_check" CHECK ("playtest_auth_handles"."purpose" in ('enrollment', 'recovery')),
	CONSTRAINT "playtest_auth_handles_state_check" CHECK ("playtest_auth_handles"."state" in ('grant', 'recovery_verified', 'authenticated', 'revoked')),
	CONSTRAINT "playtest_auth_handles_expiry_check" CHECK ("playtest_auth_handles"."created_at" < "playtest_auth_handles"."expires_at"),
	CONSTRAINT "playtest_auth_handles_digest_check" CHECK (char_length("playtest_auth_handles"."secret_digest") = 64
        and ("playtest_auth_handles"."request_fingerprint" is null or char_length("playtest_auth_handles"."request_fingerprint") = 64)),
	CONSTRAINT "playtest_auth_handles_lifecycle_check" CHECK ((
        "playtest_auth_handles"."state" = 'grant'
        and "playtest_auth_handles"."player_id" is null and "playtest_auth_handles"."credential_id" is null
        and "playtest_auth_handles"."authenticated_at" is null and "playtest_auth_handles"."revoked_at" is null
      ) or (
        "playtest_auth_handles"."state" = 'recovery_verified'
        and "playtest_auth_handles"."purpose" = 'recovery'
        and "playtest_auth_handles"."player_id" is not null and "playtest_auth_handles"."credential_id" is not null
        and "playtest_auth_handles"."authenticated_at" is null and "playtest_auth_handles"."revoked_at" is null
      ) or (
        "playtest_auth_handles"."state" = 'authenticated'
        and "playtest_auth_handles"."player_id" is not null
		and (("playtest_auth_handles"."purpose" = 'enrollment' and "playtest_auth_handles"."credential_id" is null and "playtest_auth_handles"."request_fingerprint" is not null)
          or ("playtest_auth_handles"."purpose" = 'recovery' and "playtest_auth_handles"."credential_id" is not null))
		and "playtest_auth_handles"."authenticated_at" between "playtest_auth_handles"."created_at" and "playtest_auth_handles"."expires_at"
		and "playtest_auth_handles"."revoked_at" is null
      ) or (
        "playtest_auth_handles"."state" = 'revoked' and "playtest_auth_handles"."revoked_at" is not null
      ))
);
--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" DROP CONSTRAINT "playtest_recovery_credentials_lifecycle_check";--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" DROP CONSTRAINT "playtest_recovery_credentials_replacement_id_playtest_recovery_credentials_id_fk";
--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "recovery_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "recovery_acknowledged_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" ADD COLUMN "rotated_from_credential_id" text;--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" ADD COLUMN "version" integer;--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" ADD COLUMN "consumed_by_handle_id" text;--> statement-breakpoint
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY player_id ORDER BY issued_at, id)::integer AS version
  FROM playtest_recovery_credentials
)
UPDATE playtest_recovery_credentials AS credential
SET version = ranked.version,
    expires_at = credential.issued_at + interval '365 days'
FROM ranked WHERE ranked.id = credential.id;--> statement-breakpoint
UPDATE playtest_recovery_credentials AS replacement
SET rotated_from_credential_id = original.id
FROM playtest_recovery_credentials AS original
WHERE original.replacement_id = replacement.id;--> statement-breakpoint
WITH latest AS (
  SELECT player_id, max(version)::integer AS version
  FROM playtest_recovery_credentials
  GROUP BY player_id
)
UPDATE players AS player
SET recovery_version = latest.version,
    recovery_acknowledged_version = 0
FROM latest
WHERE player.id = latest.player_id;--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" ALTER COLUMN "version" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" ALTER COLUMN "expires_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" DROP COLUMN "replacement_id";--> statement-breakpoint
ALTER TABLE "playtest_auth_handles" ADD CONSTRAINT "playtest_auth_handles_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playtest_auth_handles" ADD CONSTRAINT "playtest_auth_handles_credential_id_playtest_recovery_credentials_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."playtest_recovery_credentials"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "playtest_auth_handles_selector_unique" ON "playtest_auth_handles" USING btree ("selector");--> statement-breakpoint
CREATE INDEX "playtest_auth_handles_player_state_idx" ON "playtest_auth_handles" USING btree ("player_id","state");--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" ADD CONSTRAINT "playtest_recovery_credentials_rotated_from_credential_id_playtest_recovery_credentials_id_fk" FOREIGN KEY ("rotated_from_credential_id") REFERENCES "public"."playtest_recovery_credentials"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" ADD CONSTRAINT "playtest_recovery_credentials_consumed_by_handle_id_playtest_auth_handles_id_fk" FOREIGN KEY ("consumed_by_handle_id") REFERENCES "public"."playtest_auth_handles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "playtest_recovery_credentials_player_version_unique" ON "playtest_recovery_credentials" USING btree ("player_id","version");--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_recovery_version_check" CHECK ("players"."recovery_version" >= 0
        and "players"."recovery_acknowledged_version" >= 0
        and "players"."recovery_acknowledged_version" <= "players"."recovery_version");--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" ADD CONSTRAINT "playtest_recovery_credentials_version_check" CHECK ("playtest_recovery_credentials"."version" > 0);--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" ADD CONSTRAINT "playtest_recovery_credentials_expiry_check" CHECK ("playtest_recovery_credentials"."issued_at" < "playtest_recovery_credentials"."expires_at");--> statement-breakpoint
ALTER TABLE "playtest_recovery_credentials" ADD CONSTRAINT "playtest_recovery_credentials_lifecycle_check" CHECK (("playtest_recovery_credentials"."status" = 'active' and "playtest_recovery_credentials"."consumed_at" is null and "playtest_recovery_credentials"."consumed_by_handle_id" is null)
        or ("playtest_recovery_credentials"."status" = 'consumed' and "playtest_recovery_credentials"."consumed_at" is not null));
