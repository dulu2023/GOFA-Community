ALTER TABLE "fleet_orders" ADD COLUMN "travel_rule_version" text;--> statement-breakpoint
UPDATE "fleet_orders"
SET "travel_rule_version" = CASE
	WHEN EXISTS (
		SELECT 1
		FROM "fleet_order_legs"
		WHERE "fleet_order_legs"."order_id" = "fleet_orders"."id"
	) THEN 'slice-travel-1'
	ELSE 'legacy-fixed-10-minute-1'
END
WHERE "travel_rule_version" IS NULL;--> statement-breakpoint
ALTER TABLE "fleet_orders" ALTER COLUMN "travel_rule_version" SET NOT NULL;
