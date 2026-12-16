import {
  GalaxyMapSnapshotSchema,
  PlanetSchema,
  StarSystemSchema,
  type DiplomaticRelation,
  type Planet
} from "@gofa/contracts";
import { galaxyMapRules } from "@gofa/content/galaxy-map-rules";
import { projectGalaxyMap } from "@gofa/domain";
import { and, asc, eq, inArray, or,sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import {
  allianceMembers,
  allianceRelations,
  alliances,
  fleetOrders,
  planetEconomies,
  planetGarrisons,
  planetGarrisonShips,
  planets,
  systems,
  VOID_NPC_PLAYER_ID,
  type Database
} from "@gofa/persistence";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolvePlayerId, type AuthMode } from "../auth.js";

type RouteOptions = {
  db: Database;
  authMode: AuthMode;
  nodeEnv: string;
};

type PlanetRow = typeof planets.$inferSelect;

function mapPlanet(row: PlanetRow): Planet {
  return PlanetSchema.parse({
    id: row.id,
    systemId: row.systemId,
    name: row.name,
    ownerId: row.ownerId,
    planetType: row.planetType,
    speciesBonus: {
      species: row.speciesBonusSpecies,
      value: row.speciesBonusValue
    },
    slots: row.slots,
    efficiency: row.efficiency,
    abundance: {
      metal: row.abundanceMetal,
      gas: row.abundanceGas,
      crystal: row.abundanceCrystal
    },
    citadelType: row.citadelType
  });
}

async function requirePlayerId(
  request: FastifyRequest,
  reply: FastifyReply,
  options: RouteOptions
): Promise<string | null> {
  const playerId = await resolvePlayerId(request, options);
  if (!playerId) {
    void reply.code(401).send({ code: "AUTH_REQUIRED", message: "Authentication required" });
    return null;
  }
  return playerId;
}

function isStoredRelation(
  relation: string
): relation is Exclude<DiplomaticRelation, "own"> {
  return relation === "friendly" || relation === "neutral" || relation === "hostile";
}

export function registerGalaxyMapRoutes(app: FastifyInstance, options: RouteOptions): void {
  app.get("/api/galaxy-map", async (request, reply) => {
    const viewerId = await requirePlayerId(request, reply, options);
    if (!viewerId) return reply;

    return options.db.client.begin("isolation level repeatable read read only", async (client) => {
      // Drizzle accepts the reserved postgres.js transaction client at runtime,
      // but it expects parser options exposed only on the full pool client.
      const transactionClient = Object.assign(client, { options: options.db.client.options });
      const tx = drizzle(transactionClient as unknown as Database["client"]);
      const [
        systemRows,
        planetRows,
        allianceRows,
        membershipRows,
        relationRows
      ] = await Promise.all([
        tx.select().from(systems).orderBy(asc(systems.id)),
        tx.select().from(planets).orderBy(asc(planets.id)),
        tx.select().from(alliances).where(sql`not exists(select 1 from alliance_governance g where g.alliance_id=${alliances.id} and g.flag='dissolved')`).orderBy(asc(alliances.id)),
        tx.select().from(allianceMembers).orderBy(asc(allianceMembers.playerId)),
        tx.select().from(allianceRelations)
      ]);
      const ownPlanetIds = planetRows
        .filter((planet) => planet.ownerId === viewerId)
        .map((planet) => planet.id);
      const [economyRows, garrisonRows, garrisonShipRows, activeOrderRows] = await Promise.all([
        tx.select().from(planetEconomies).where(eq(planetEconomies.ownerId, viewerId)),
        tx.select().from(planetGarrisons).where(inArray(planetGarrisons.planetId, ownPlanetIds)),
        tx.select().from(planetGarrisonShips).where(inArray(planetGarrisonShips.planetId, ownPlanetIds)),
        tx
          .select()
          .from(fleetOrders)
          .where(and(
            inArray(fleetOrders.status, ["scheduled", "resolving"]),
            or(
              eq(fleetOrders.actorId, viewerId),
              inArray(fleetOrders.targetPlanetId, ownPlanetIds)
            )
          ))
      ]);

      const planetsBySystem = Map.groupBy(planetRows, (planet) => planet.systemId);
      const projectedSystems = systemRows.map((system) => StarSystemSchema.parse({
        ...system,
        planets: (planetsBySystem.get(system.id) ?? []).map(mapPlanet)
      }));
      const economyByPlanet = new Map(
        economyRows
          .filter((economy) => economy.ownerId === viewerId)
          .map((economy) => [economy.planetId, {
            metal: economy.inventoryMetal,
            gas: economy.inventoryGas,
            crystal: economy.inventoryCrystal
          }])
      );
      const garrisonByPlanet = new Map(
        garrisonRows.map((garrison) => [garrison.planetId, garrison])
      );
      const shipsByPlanet = new Map<string, number>();
      for (const ship of garrisonShipRows) {
        shipsByPlanet.set(ship.planetId, (shipsByPlanet.get(ship.planetId) ?? 0) + ship.count);
      }

      const assets = planetRows
        .filter((planet) => planet.ownerId === viewerId)
        .map((planet) => ({
          planetId: planet.id,
          ownerId: viewerId,
          inventory: economyByPlanet.get(planet.id) ?? { metal: 0, gas: 0, crystal: 0 },
          spyDrones: garrisonByPlanet.get(planet.id)?.spyDrones ?? 0,
          marines: garrisonByPlanet.get(planet.id)?.troops ?? 0,
          ships: shipsByPlanet.get(planet.id) ?? 0
        }));

      const planetById = new Map(planetRows.map((planet) => [planet.id, planet]));
      const markerBySystem = new Map<string, { attack: boolean; defend: boolean }>();
      for (const order of activeOrderRows) {
        const target = planetById.get(order.targetPlanetId);
        if (!target) continue;
        const attack = order.actorId === viewerId;
        const defend = order.actorId !== viewerId && target.ownerId === viewerId;
        if (!attack && !defend) continue;
        const marker = markerBySystem.get(target.systemId) ?? { attack: false, defend: false };
        marker.attack ||= attack;
        marker.defend ||= defend;
        markerBySystem.set(target.systemId, marker);
      }

      const snapshot = projectGalaxyMap({
        viewerId,
        memberships: membershipRows,
        alliances: allianceRows,
        relations: relationRows
          .filter((relation) => isStoredRelation(relation.relation))
          .map((relation) => ({ ...relation, relation: relation.relation as Exclude<DiplomaticRelation, "own"> })),
        systems: projectedSystems,
        assets,
        markers: [...markerBySystem].map(([systemId, marker]) => ({ systemId, ...marker })),
        voidPlayerIds: new Set([VOID_NPC_PLAYER_ID])
      }, galaxyMapRules);

      return GalaxyMapSnapshotSchema.parse(snapshot);
    });
  });
}
