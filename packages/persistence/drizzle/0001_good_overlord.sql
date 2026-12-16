CREATE TABLE "sector_metadata" (
	"id" text PRIMARY KEY NOT NULL,
	"seed" text NOT NULL,
	"content_version" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "selector" text;--> statement-breakpoint
UPDATE "invites" SET "selector" = 'legacy-' || "id" WHERE "selector" IS NULL;--> statement-breakpoint
ALTER TABLE "invites" ALTER COLUMN "selector" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_selector_unique" UNIQUE("selector");
