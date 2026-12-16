import { createDatabase } from "./db.js";
import { migratePlanetEconomiesToRuleVersion } from "./planet-economy.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");

const requestedTarget = process.env.ECONOMY_MIGRATION_TARGET ?? "slice-economy-3";
if (requestedTarget !== "slice-economy-2" && requestedTarget !== "slice-economy-3") {
  throw new Error("ECONOMY_MIGRATION_TARGET must be slice-economy-2 or slice-economy-3");
}

const database = createDatabase(databaseUrl);
try {
  await migratePlanetEconomiesToRuleVersion(database, {
    targetVersion: requestedTarget
  });
  console.log(`planet economies migrated to ${requestedTarget}`);
} finally {
  await database.close();
}
