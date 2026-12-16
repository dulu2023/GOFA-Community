ALTER TABLE "espionage_orders" ADD COLUMN "rule_version" text;--> statement-breakpoint
ALTER TABLE "espionage_orders" ADD COLUMN "seed" text;--> statement-breakpoint
UPDATE "espionage_orders"
SET "rule_version" = 'slice-espionage-1', "seed" = "id"
WHERE "rule_version" IS NULL OR "seed" IS NULL;--> statement-breakpoint
ALTER TABLE "espionage_orders" ALTER COLUMN "rule_version" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "espionage_orders" ALTER COLUMN "seed" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "planet_garrisons" ADD COLUMN "carriers" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "planet_garrisons" ADD COLUMN "scan_level" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "scan_level" integer DEFAULT 1 NOT NULL;
