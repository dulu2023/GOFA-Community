import {
  PlanetOverviewSchema,
  PlanetSchema,
  type PlanetOverview
} from "@gofa/contracts";
import { accruePlanetEconomy } from "@gofa/domain";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { planetEconomies, planetGarrisons, planetGarrisonShips, planets, structureJobs, structureFunctionJobs, planetStructures, dueJobs, processedCommands } from "./schema.js";

export async function listPlanetOverview(
  database: Database,
  actorId: string,
  now = new Date(),
  includeForces = false,
  includeWork = false
): Promise<PlanetOverview> {
  const rows = await database.orm
    .select({ planet: planets, economy: planetEconomies, garrison: planetGarrisons })
    .from(planets)
    .leftJoin(planetEconomies, eq(planetEconomies.planetId, planets.id))
    .leftJoin(planetGarrisons, eq(planetGarrisons.planetId, planets.id))
    .where(eq(planets.ownerId, actorId))
    .orderBy(sql`${planets.ownerAcquiredAt} asc nulls first`, asc(planets.id));

  const workByPlanet = new Map<string, "inProgress" | "readyToClaim">();
  const shipsByPlanet = new Map<string, number>();
  if (includeForces && rows.length) {
    const ownedIds = rows.map(row => row.planet.id);
    const shipRows = await database.orm.select({
      planetId: planetGarrisonShips.planetId,
      ships: sql<number>`coalesce(sum(${planetGarrisonShips.count}), 0)::integer`
    }).from(planetGarrisonShips)
      .where(inArray(planetGarrisonShips.planetId, ownedIds))
      .groupBy(planetGarrisonShips.planetId);
    for (const row of shipRows) shipsByPlanet.set(row.planetId, row.ships);
  }
  if (includeWork && rows.length) {
    const ownedIds = rows.map(row => row.planet.id);
    const activeStates = ["scheduled", "resolving", "readyToClaim"];
    // Fixed-count batch queries, not one base request per planet. Only
    // authoritative readyToClaim lights the control, never a client countdown.
    const [construction, functions, relics] = await Promise.all([
      database.orm.select({planetId: structureJobs.planetId, status: structureJobs.status})
        .from(structureJobs).innerJoin(processedCommands, eq(processedCommands.idempotencyKey, structureJobs.idempotencyKey))
        .where(and(inArray(structureJobs.planetId, ownedIds), eq(processedCommands.actorId, actorId), inArray(structureJobs.status, activeStates))),
      database.orm.select({planetId: structureFunctionJobs.planetId, status: structureFunctionJobs.status})
        .from(structureFunctionJobs).where(and(inArray(structureFunctionJobs.planetId, ownedIds), eq(structureFunctionJobs.actorId, actorId), inArray(structureFunctionJobs.status, activeStates))),
      database.orm.select({planetId: planetStructures.planetId, status: dueJobs.status})
        .from(dueJobs).innerJoin(planetStructures, eq(planetStructures.id, dueJobs.entityId))
        .where(and(inArray(planetStructures.planetId, ownedIds), eq(dueJobs.actorId, actorId), eq(dueJobs.kind, "relic_production"), inArray(dueJobs.status, activeStates)))
    ]);
    for (const job of [...construction, ...functions, ...relics]) {
      if (job.planetId && workByPlanet.get(job.planetId) !== "readyToClaim") {
        workByPlanet.set(job.planetId, job.status === "readyToClaim" ? "readyToClaim" : "inProgress");
      }
    }
  }
  return PlanetOverviewSchema.parse({
    version: "planet-overview-1",
    planets: rows.map(({ planet, economy, garrison }) => {
      const projected = economy?.ownerId === actorId
        ? accruePlanetEconomy({
            inventory: {
              metal: economy.inventoryMetal,
              gas: economy.inventoryGas,
              crystal: economy.inventoryCrystal
            },
            remainderMilli: {
              metal: economy.remainderMetalMilli,
              gas: economy.remainderGasMilli,
              crystal: economy.remainderCrystalMilli
            },
            perHour: {
              metal: economy.perHourMetal,
              gas: economy.perHourGas,
              crystal: economy.perHourCrystal
            },
            capacity: {
              metal: Math.max(economy.capacityMetal, economy.inventoryMetal),
              gas: Math.max(economy.capacityGas, economy.inventoryGas),
              crystal: Math.max(economy.capacityCrystal, economy.inventoryCrystal)
            },
            elapsedMs: Math.max(0, now.getTime() - economy.lastAccruedAt.getTime())
          })
        : null;
      return {
        planet: PlanetSchema.parse({
        id: planet.id,
        systemId: planet.systemId,
        name: planet.name,
        ownerId: planet.ownerId,
        planetType: planet.planetType,
        speciesBonus: {
          species: planet.speciesBonusSpecies,
          value: planet.speciesBonusValue
        },
        slots: planet.slots,
        efficiency: planet.efficiency,
        abundance: {
          metal: planet.abundanceMetal,
          gas: planet.abundanceGas,
          crystal: planet.abundanceCrystal
        },
        citadelType: planet.citadelType
      }),
      spyDrones: garrison?.spyDrones ?? 0,
      ...(includeForces ? { troops: garrison?.troops ?? 0, ships: shipsByPlanet.get(planet.id) ?? 0 } : {}),
      ...(includeWork ? { workStatus: workByPlanet.get(planet.id) ?? "idle" } : {}),
      economy: economy?.ownerId === actorId && projected ? {
        settledAt: now.toISOString(),
        perHour: {
          metal: economy.perHourMetal,
          gas: economy.perHourGas,
          crystal: economy.perHourCrystal
        },
        inventory: {
          metal: projected.inventory.metal,
          gas: projected.inventory.gas,
          crystal: projected.inventory.crystal
        },
        capacity: {
          metal: economy.capacityMetal,
          gas: economy.capacityGas,
          crystal: economy.capacityCrystal
        }
      } : null
      };
    })
  });
}
