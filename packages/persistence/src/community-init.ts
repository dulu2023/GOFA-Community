import { eq } from "drizzle-orm";
import { voidNpcPlayers } from "./schema.js";
import { VOID_NPC_PLAYER_ID } from "./void-npc.js";
import { createDatabase, migrateDatabase } from "./db.js";
import { bootstrapPlaytestDatabase } from "./bootstrap-playtest.js";
import { expandLiveGalaxy } from "./expand-live-galaxy.js";
import { provisionVoidFaction, tickVoidProduction } from "./void-npc.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const db = createDatabase(url, { max: 1 });
try {
  // Only provision a new, dedicated database. Normal starts never run this script.
  const [row] = await db.client`
    SELECT EXISTS (SELECT FROM pg_catalog.pg_tables
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
      AND schemaname NOT LIKE 'pg_temp_%') AS populated,
      pg_try_advisory_lock(623847112) AS locked`;
  if (!row?.locked || row.populated) throw new Error("Use an empty database for db:init. For an existing world use pnpm start.");
  await migrateDatabase(db);
  await bootstrapPlaytestDatabase(db);
  const plan = await expandLiveGalaxy(db);
  if (!plan.planHash || plan.totalSystems !== 300) throw new Error("Unexpected initial world");
  const world = await expandLiveGalaxy(db, {apply:true, expectedPlanHash:plan.planHash});
  const now = new Date();
  await provisionVoidFaction(db, now);
  await db.orm.update(voidNpcPlayers).set({enabled:true}).where(eq(voidNpcPlayers.playerId,VOID_NPC_PLAYER_ID));
  await tickVoidProduction(db, now);
  console.log("Community world ready:", world.totalSystems, "systems,", world.totalPlanets, "planets");
} finally {
  await db.close();
}
