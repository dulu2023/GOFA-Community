ALTER TABLE "fleets" ADD COLUMN "name" text;
--> statement-breakpoint
UPDATE "fleets"
SET "name" = CASE "carrier_model"
  WHEN 'carrierMk1' THEN '航母 MK I-' || upper(right("id", 6))
  WHEN 'carrierMk2' THEN '航母 MK II-' || upper(right("id", 6))
  WHEN 'carrierMk3' THEN '航母 MK III-' || upper(right("id", 6))
  WHEN 'carrierVoid' THEN 'VOID 航母-' || upper(right("id", 6))
  ELSE '航母-' || upper(right("id", 6))
END
WHERE "name" IS NULL;
--> statement-breakpoint
ALTER TABLE "fleets" ALTER COLUMN "name" SET DEFAULT '航母';
--> statement-breakpoint
ALTER TABLE "fleets" ALTER COLUMN "name" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_name_check" CHECK (char_length(trim("name")) between 1 and 24);
