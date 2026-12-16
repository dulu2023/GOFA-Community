ALTER TABLE "fleet_orders" ADD COLUMN "rule_version" text;--> statement-breakpoint
ALTER TABLE "fleet_orders" ADD COLUMN "seed" text;--> statement-breakpoint
UPDATE "fleet_orders"
SET "rule_version" = 'slice-battle-1', "seed" = "id"
WHERE "rule_version" IS NULL OR "seed" IS NULL;--> statement-breakpoint
ALTER TABLE "fleet_orders" ALTER COLUMN "rule_version" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "fleet_orders" ALTER COLUMN "seed" SET NOT NULL;
