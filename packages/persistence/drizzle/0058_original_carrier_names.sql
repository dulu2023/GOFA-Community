-- Community vocabulary; see packages/content/src/carrier-names.ts.
-- Additive follow-up: 0057 has already run in some development databases.
-- Protect the read/allocate/update sequence from older concurrent writers.
LOCK TABLE "fleets" IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
DECLARE
  name_pool constant text[] := ARRAY['AzureWind','AzureStar','AzureTide','AzureSky','AzureBay','AzureRidge','AzureEcho','AzureLake','AzurePeak','AzureCloud','AzureGate','AzureHaven','AzureReef','AzureWake','AzureCross','AzureArc','NovaWind','NovaStar','NovaTide','NovaSky','NovaBay','NovaRidge','NovaEcho','NovaLake','NovaPeak','NovaCloud','NovaGate','NovaHaven','NovaReef','NovaWake','NovaCross','NovaArc','QuietWind','QuietStar','QuietTide','QuietSky','QuietBay','QuietRidge','QuietEcho','QuietLake','QuietPeak','QuietCloud','QuietGate','QuietHaven','QuietReef','QuietWake','QuietCross','QuietArc','PolarWind','PolarStar','PolarTide','PolarSky','PolarBay','PolarRidge','PolarEcho','PolarLake','PolarPeak','PolarCloud','PolarGate','PolarHaven','PolarReef','PolarWake','PolarCross','PolarArc','SolarWind','SolarStar','SolarTide','SolarSky','SolarBay','SolarRidge','SolarEcho','SolarLake','SolarPeak','SolarCloud','SolarGate','SolarHaven','SolarReef','SolarWake','SolarCross','SolarArc','LunarWind','LunarStar','LunarTide','LunarSky','LunarBay','LunarRidge','LunarEcho','LunarLake','LunarPeak','LunarCloud','LunarGate','LunarHaven','LunarReef','LunarWake','LunarCross','LunarArc','BrightWind','BrightStar','BrightTide','BrightSky','BrightBay','BrightRidge','BrightEcho','BrightLake','BrightPeak','BrightCloud','BrightGate','BrightHaven','BrightReef','BrightWake','BrightCross','BrightArc','DeepWind','DeepStar','DeepTide','DeepSky','DeepBay','DeepRidge','DeepEcho','DeepLake','DeepPeak','DeepCloud','DeepGate','DeepHaven','DeepReef','DeepWake','DeepCross','DeepArc','SilverWind','SilverStar','SilverTide','SilverSky','SilverBay','SilverRidge','SilverEcho','SilverLake','SilverPeak','SilverCloud','SilverGate','SilverHaven','SilverReef','SilverWake','SilverCross','SilverArc','EmberWind','EmberStar','EmberTide','EmberSky','EmberBay','EmberRidge','EmberEcho','EmberLake','EmberPeak','EmberCloud','EmberGate','EmberHaven','EmberReef','EmberWake','EmberCross','EmberArc','OuterWind','OuterStar','OuterTide','OuterSky','OuterBay','OuterRidge','OuterEcho','OuterLake','OuterPeak','OuterCloud','OuterGate','OuterHaven','OuterReef','OuterWake','OuterCross','OuterArc','DawnWind','DawnStar','DawnTide','DawnSky','DawnBay','DawnRidge','DawnEcho','DawnLake','DawnPeak','DawnCloud','DawnGate','DawnHaven','DawnReef','DawnWake','DawnCross','DawnArc','NorthWind','NorthStar','NorthTide','NorthSky','NorthBay','NorthRidge','NorthEcho','NorthLake','NorthPeak','NorthCloud','NorthGate','NorthHaven','NorthReef','NorthWake','NorthCross','NorthArc','NewWind','NewStar','NewTide','NewSky','NewBay','NewRidge','NewEcho','NewLake','NewPeak','NewCloud','NewGate','NewHaven','NewReef','NewWake','NewCross','NewArc','TwinWind','TwinStar','TwinTide','TwinSky','TwinBay','TwinRidge','TwinEcho','TwinLake','TwinPeak','TwinCloud','TwinGate','TwinHaven','TwinReef','TwinWake','TwinCross','TwinArc','FarWind','FarStar','FarTide','FarSky','FarBay','FarRidge','FarEcho','FarLake','FarPeak','FarCloud','FarGate','FarHaven','FarReef','FarWake','FarCross','FarArc'];
  owner_row record;
  target_row record;
  used_names text[];
  available_names text[];
  generation integer;
  assigned_name text;
BEGIN
  FOR owner_row IN SELECT DISTINCT "owner_id" FROM "fleets" ORDER BY "owner_id" LOOP
    SELECT coalesce(array_agg(lower(btrim("name"))), ARRAY[]::text[])
      INTO used_names FROM "fleets"
      WHERE "owner_id" = owner_row."owner_id" AND "name" IS NOT NULL;
    generation := 1;
    available_names := ARRAY[]::text[];

    FOR target_row IN
      SELECT "id" FROM "fleets"
      WHERE "owner_id" = owner_row."owner_id" AND (
        "name" IS NULL OR btrim("name") = '' OR "name" = '航母'
        OR "name" ~ '^航母-[0-9A-F]{8}$'
        OR "name" IN (
          '航母-' || upper(right("id", 6)),
          '航母 MK I-' || upper(right("id", 6)),
          '航母 MK II-' || upper(right("id", 6)),
          '航母 MK III-' || upper(right("id", 6)),
          'VOID 航母-' || upper(right("id", 6))
        )
      )
      ORDER BY "id"
    LOOP
      WHILE coalesce(cardinality(available_names), 0) = 0 LOOP
        SELECT array_agg(candidate ORDER BY ordinal) INTO available_names
        FROM (
          SELECT base_name || CASE WHEN generation = 1 THEN '' ELSE ' ' || generation::text END AS candidate,
            ordinal
          FROM unnest(name_pool) WITH ORDINALITY AS vocabulary(base_name, ordinal)
        ) candidates
        WHERE NOT (lower(candidate) = ANY(used_names));
        generation := generation + 1;
      END LOOP;
      assigned_name := available_names[1 + floor(random() * cardinality(available_names))::integer];
      UPDATE "fleets" SET "name" = assigned_name WHERE "id" = target_row."id";
      used_names := array_append(used_names, lower(assigned_name));
      available_names := array_remove(available_names, assigned_name);
    END LOOP;
  END LOOP;
END $$;
--> statement-breakpoint
-- Restore the final constraints even when the early, nullable 0057 was applied.
ALTER TABLE "fleets" ALTER COLUMN "name" SET DEFAULT '航母';
--> statement-breakpoint
ALTER TABLE "fleets" ALTER COLUMN "name" SET NOT NULL;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'fleets'::regclass AND conname = 'fleets_name_check'
  ) THEN
    ALTER TABLE "fleets" ADD CONSTRAINT "fleets_name_check"
      CHECK (char_length(trim("name")) between 1 and 24);
  END IF;
END $$;
