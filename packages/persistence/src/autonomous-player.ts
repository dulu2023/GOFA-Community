import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { carrierHangarCapacity } from "@gofa/domain";
import type { Database } from "./db.js";
import { ensurePlanetEconomy, initializeNewHeadquartersResources } from "./planet-economy.js";
import { allocateFleetNames } from "./fleet-names.js";
import {
  commanderSeasons,
  fleets,
  fleetShips,
  motherships,
  planets,
  planetGarrisons,
  planetStructures,
  playerSeasonStates,
  players,
  systems
} from "./schema.js";

export const AUTONOMOUS_PLAYER_ID = "ai-player-1";
export const AUTONOMOUS_PLAYER_NAME = "Elias Mercer";

/**
 * Creates one ordinary playtest account and starter base idempotently. The
 * account is deliberately absent from void_npc_players so all later actions
 * use the normal player rules and reward paths.
 */
export async function provisionAutonomousPlayer(
  database: Database,
  now = new Date(),
  input: { playerId?: string; name?: string; species?: string } = {}
): Promise<{ playerId: string; planetId: string | null; fleetId: string | null; created: boolean }> {
  const playerId = input.playerId ?? AUTONOMOUS_PLAYER_ID;
  const name = input.name ?? AUTONOMOUS_PLAYER_NAME;
  const species = input.species ?? "terran";
  return database.orm.transaction(async (tx) => {
    const [existing] = await tx.select({ id: players.id, name: players.name }).from(players).where(eq(players.id, playerId));
    if (existing) {
      if (existing.name !== name) {
        await tx.update(players).set({ name, nameKey: name.toLocaleLowerCase() }).where(eq(players.id, playerId));
      }
      const [planet] = await tx.select({ id: planets.id }).from(planets).where(eq(planets.ownerId, playerId)).orderBy(asc(planets.id)).limit(1);
      const [fleet] = await tx.select({ id: fleets.id }).from(fleets).where(eq(fleets.ownerId, playerId)).orderBy(asc(fleets.id)).limit(1);
      return { playerId, planetId: planet?.id ?? null, fleetId: fleet?.id ?? null, created: false };
    }
    const [season] = await tx.select({ id: commanderSeasons.id }).from(commanderSeasons)
      .where(eq(commanderSeasons.status, "active")).orderBy(asc(commanderSeasons.startsAt)).limit(1);
    if (!season) throw new Error("AUTONOMOUS_PLAYER_REQUIRES_ACTIVE_SEASON");
    const [player] = await tx.insert(players).values({
      id: playerId,
      name,
      nameKey: name.toLocaleLowerCase(),
      species,
      credits: 1_000,
      commanderSeasonId: season.id
    }).returning({ id: players.id });
    if (!player) throw new Error("AUTONOMOUS_PLAYER_CREATE_FAILED");
    const candidates = await tx.select({
      id: planets.id,
      systemId: planets.systemId,
      slots: planets.slots,
      planetType: planets.planetType,
      citadelType: planets.citadelType
    }).from(planets).innerJoin(systems, eq(systems.id, planets.systemId)).where(and(
      eq(systems.kind, "public"),
      isNull(planets.ownerId),
      isNull(planets.citadelType)
    )).orderBy(asc(planets.systemId), asc(planets.id)).for("update", { of: planets });
    const slot = candidates.find(candidate => candidate.slots >= 6 && candidate.planetType !== "citadel");
    if (!slot) throw new Error("AUTONOMOUS_PLAYER_NO_STARTER_PLANET");
    await tx.update(planets).set({ ownerId: playerId, ownerAcquiredAt: now }).where(eq(planets.id, slot.id));
    await tx.update(playerSeasonStates).set({ status: "active", assignedRegionId: slot.systemId, initialPlanetId: slot.id })
      .where(and(eq(playerSeasonStates.playerId, playerId), eq(playerSeasonStates.seasonId, season.id)));
    const structureId = randomUUID();
    await tx.insert(planetStructures).values({
      id: structureId,
      planetId: slot.id,
      slotIndex: 0,
      type: "headquarters",
      level: 1,
      ruleVersion: process.env.PLANET_BASE_RULE_VERSION ?? "slice-planet-base-5"
    });
    const [assignedPlanet] = await tx.select().from(planets).where(eq(planets.id, slot.id));
    if (!assignedPlanet) throw new Error("AUTONOMOUS_PLAYER_PLANET_CREATE_FAILED");
    await ensurePlanetEconomy(tx, { planet: assignedPlanet, ownerId: playerId, now });
    await initializeNewHeadquartersResources(tx, slot.id);
    await tx.insert(planetGarrisons).values({ planetId: slot.id, troops: 10, carriers: 0, spyDrones: 0, scanLevel: 1 });
    await tx.insert(motherships).values({ ownerId: playerId, anchoragePlanetId: slot.id, state: "anchored" });
    const fleetId = randomUUID();
    await tx.insert(fleets).values({
      id: fleetId,
      ownerId: playerId,
      name: allocateFleetNames([], 1)[0]!,
      carrierModel: "carrierMk1",
      carrierLevel: 0,
      capacity: carrierHangarCapacity("carrierMk1", 0),
      systemId: slot.systemId,
      stationedPlanetId: slot.id,
      status: "idle",
      troops: 0,
      cargoMetal: 0,
      cargoGas: 0,
      cargoCrystal: 0
    });
    await tx.insert(fleetShips).values({ fleetId, shipModel: "fighter", count: 10 });
    return { playerId, planetId: slot.id, fleetId, created: true };
  });
}
