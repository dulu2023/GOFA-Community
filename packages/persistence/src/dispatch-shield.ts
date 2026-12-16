import { isMothershipShieldEffectiveAt } from "@gofa/domain";
import { eq, sql } from "drizzle-orm";
import type { DatabaseTransaction } from "./fleet-travel.js";
import { motherships } from "./schema.js";

// Caller holds the planet lock. Persist intent without acquiring visitor locks;
// the retreat worker waits for any active battle before moving the fleet.
export async function enqueueShieldVisitors(tx: DatabaseTransaction, planetId: string, ownerId: string, now: Date) {
  await tx.execute(sql`insert into abandoned_planet_retreats(fleet_id,planet_id,created_at)
    select id,${planetId},${now.toISOString()}::timestamptz from fleets
    where stationed_planet_id=${planetId} and owner_id<>${ownerId}
    and status not in ('destroyed','docked') on conflict(fleet_id) do nothing`);
}

export async function activeShieldPlanetIds(tx: DatabaseTransaction, now: Date): Promise<Set<string>> {
  const rows = await tx.select().from(motherships);
  return new Set(rows.filter(row=>row.anchoragePlanetId && isMothershipShieldEffectiveAt({
    state:row.shieldState as "inactive"|"preparing"|"active",
    activatesAtMs:row.shieldActivatesAt?.getTime()??null,
    endsAtMs:row.shieldEndsAt?.getTime()??null,
  },now.getTime())).map(row=>row.anchoragePlanetId!));
}

// Caller holds the origin planet lock, which serializes shield transitions.
// Never acquire a mothership row lock after planet/fleet locks here.
export async function originHasActiveShield(tx: DatabaseTransaction, originPlanetId: string | null, now: Date): Promise<boolean> {
  if (!originPlanetId) return false;
  const rows = await tx.select().from(motherships).where(eq(motherships.anchoragePlanetId, originPlanetId));
  return rows.some(row => isMothershipShieldEffectiveAt({
    state: row.shieldState as "inactive" | "preparing" | "active",
    activatesAtMs: row.shieldActivatesAt?.getTime() ?? null,
    endsAtMs: row.shieldEndsAt?.getTime() ?? null,
  }, now.getTime()));
}
