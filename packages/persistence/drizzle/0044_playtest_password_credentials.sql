CREATE TABLE "playtest_password_credentials" (
	"player_id" text PRIMARY KEY NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "playtest_password_credentials_password_hash_check" CHECK ("playtest_password_credentials"."password_hash" like '$argon2id$%' and char_length("playtest_password_credentials"."password_hash") between 64 and 255),
	CONSTRAINT "playtest_password_credentials_timestamps_check" CHECK ("playtest_password_credentials"."created_at" <= "playtest_password_credentials"."updated_at")
);
--> statement-breakpoint
ALTER TABLE "playtest_auth_handles" DROP CONSTRAINT "playtest_auth_handles_purpose_check";--> statement-breakpoint
ALTER TABLE "playtest_auth_handles" DROP CONSTRAINT "playtest_auth_handles_lifecycle_check";--> statement-breakpoint
ALTER TABLE "playtest_password_credentials" ADD CONSTRAINT "playtest_password_credentials_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playtest_auth_handles" ADD CONSTRAINT "playtest_auth_handles_purpose_check" CHECK ("playtest_auth_handles"."purpose" in ('enrollment', 'recovery', 'password'));--> statement-breakpoint
ALTER TABLE "playtest_auth_handles" ADD CONSTRAINT "playtest_auth_handles_lifecycle_check" CHECK ((
        "playtest_auth_handles"."state" = 'grant'
        and "playtest_auth_handles"."purpose" in ('enrollment', 'recovery')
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
          or ("playtest_auth_handles"."purpose" = 'recovery' and "playtest_auth_handles"."credential_id" is not null)
          or ("playtest_auth_handles"."purpose" = 'password' and "playtest_auth_handles"."credential_id" is null and "playtest_auth_handles"."request_fingerprint" is null))
        and "playtest_auth_handles"."authenticated_at" between "playtest_auth_handles"."created_at" and "playtest_auth_handles"."expires_at"
        and "playtest_auth_handles"."revoked_at" is null
      ) or (
        "playtest_auth_handles"."state" = 'revoked' and "playtest_auth_handles"."revoked_at" is not null
      ));