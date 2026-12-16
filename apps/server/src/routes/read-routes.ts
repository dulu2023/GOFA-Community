import {
  AllianceOverviewSchema,
  CommanderSkillSnapshotSchema,
  PlanetSchema,
  PlanetViewSchema,
  PlanetOverviewSchema,
  PlayerPublicProfileSchema,
  SectorDynamicStateSchema,
  SectorSnapshotSchema,
  StaticPlanetSchema,
  StaticSectorSnapshotSchema,
  StarSystemSchema,
  SystemViewSnapshotSchema,
  stableJson,
  type DiplomaticRelation,
  type Planet,
  type StaticSectorSnapshot
} from "@gofa/contracts";
import { createHash } from "node:crypto";
import { projectPlanetView, projectSystemView } from "@gofa/domain";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import {
  allianceMembers,
  allianceGovernance,
  allianceRelations,
  alliances,
  getCommanderSkillSnapshot,
  planetEconomies,
  planetGarrisons,
  planetGarrisonShips,
  planetStructures,
  fleets,
  listPlanetOverview,
  motherships,
  planets,
  players,
  projectPlanetEconomyAt,
  sectorMetadata,
  systems,
  type Database
} from "@gofa/persistence";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolvePlayerId, type AuthMode } from "../auth.js";
import {readPublicPlayerActivity,recordPlayerActivity} from "../player-activity.js";
import type { ReadRequestCoalescer } from "../read-request-coalescer.js";

type RouteOptions = {
  db: Database;
  authMode: AuthMode;
  nodeEnv: string;
  now(): Date;
  readRequestCoalescer: ReadRequestCoalescer;
};

type PlanetRow = typeof planets.$inferSelect;
type MothershipRow = typeof motherships.$inferSelect;
type PublicProtection = {
  activeShieldEndsAt: string | null;
  recoveryProtectionEndsAt: string | null;
};

function activeProtectionByPlanet(
  rows: readonly MothershipRow[],
  now: Date
): ReadonlyMap<string, PublicProtection> {
  const result = new Map<string, PublicProtection>();
  for (const row of rows) {
    if (!row.anchoragePlanetId) continue;
    const activeShieldEndsAt = row.shieldState === "active"
      && row.shieldEndsAt !== null
      && row.shieldEndsAt.getTime() > now.getTime()
      ? row.shieldEndsAt.toISOString()
      : null;
    const recoveryProtectionEndsAt = row.recoveryProtectionEndsAt !== null
      && row.recoveryProtectionEndsAt.getTime() > now.getTime()
      ? row.recoveryProtectionEndsAt.toISOString()
      : null;
    result.set(row.anchoragePlanetId, { activeShieldEndsAt, recoveryProtectionEndsAt });
  }
  return result;
}

const NO_ACTIVE_PROTECTION = {
  activeShieldEndsAt: null,
  recoveryProtectionEndsAt: null
} as const;

function mapPlanet(
  row: PlanetRow,
  protectionByPlanet: ReadonlyMap<string, PublicProtection> = new Map()
): Planet {
  return PlanetSchema.parse({
    ...mapStaticPlanetFields(row),
    ownerId: row.ownerId,
    protection: protectionByPlanet.get(row.id) ?? NO_ACTIVE_PROTECTION
  });
}

function mapStaticPlanetFields(row: PlanetRow) {
  return {
    id: row.id,
    systemId: row.systemId,
    name: row.name,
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
    citadelType: row.citadelType,
  };
}

function mapStaticPlanet(row: PlanetRow) {
  return StaticPlanetSchema.parse(mapStaticPlanetFields(row));
}

type SectorRead = {
  metadata: typeof sectorMetadata.$inferSelect;
  systemRows: Array<typeof systems.$inferSelect>;
  planetRows: Array<PlanetRow>;
  mothershipRows: Array<MothershipRow>;
};

const staticSectorCaches = new WeakMap<Database, Map<string, StaticSectorSnapshot>>();

function staticSectorCacheFor(database: Database): Map<string, StaticSectorSnapshot> {
  const existing = staticSectorCaches.get(database);
  if (existing) return existing;
  const created = new Map<string, StaticSectorSnapshot>();
  staticSectorCaches.set(database, created);
  return created;
}

async function readSector(options: RouteOptions): Promise<SectorRead | null> {
  const [systemRows, planetRows, mothershipRows, [metadata]] = await Promise.all([
    options.db.orm.select().from(systems).orderBy(asc(systems.id)),
    options.db.orm.select().from(planets).orderBy(asc(planets.id)),
    options.db.orm.select().from(motherships),
    options.db.orm.select().from(sectorMetadata).where(eq(sectorMetadata.id, "active"))
  ]);
  return metadata ? { metadata, systemRows, planetRows, mothershipRows } : null;
}

async function readStaticSector(options: RouteOptions): Promise<StaticSectorSnapshot | null> {
  return options.db.orm.transaction(async (tx) => {
    const [metadata] = await tx.select().from(sectorMetadata).where(eq(sectorMetadata.id, "active"));
    if (!metadata) return null;
    const cacheKey = JSON.stringify([metadata.seed, metadata.contentVersion]);
    const cache = staticSectorCacheFor(options.db);
    const cached = cache.get(cacheKey);
    if (cached) return cached;

    // Read version and topology from one snapshot, including during content publication.
    const [systemRows, planetRows] = await Promise.all([
      tx.select().from(systems).orderBy(asc(systems.id)),
      tx.select().from(planets).orderBy(asc(planets.id))
    ]);
    const planetsBySystem = Map.groupBy(planetRows, (planet) => planet.systemId);
    const payload = StaticSectorSnapshotSchema.parse({
      seed: metadata.seed,
      contentVersion: metadata.contentVersion,
      systems: systemRows.map((system) => ({
        ...system,
        planets: (planetsBySystem.get(system.id) ?? []).map(mapStaticPlanet)
      }))
    });
    const snapshot = StaticSectorSnapshotSchema.parse({
      ...payload,
      contentHash: createHash("sha256").update(stableJson(payload)).digest("hex")
    });
    cache.set(cacheKey, snapshot);
    if (cache.size > 2) cache.delete(cache.keys().next().value!);
    return snapshot;
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

async function readDynamicSector(options: RouteOptions): Promise<Pick<SectorRead, "metadata" | "planetRows" | "mothershipRows"> | null> {
  return options.db.orm.transaction(async (tx) => {
    const [[metadata], planetRows, mothershipRows] = await Promise.all([
      tx.select().from(sectorMetadata).where(eq(sectorMetadata.id, "active")),
      tx.select().from(planets).orderBy(asc(planets.id)),
      tx.select().from(motherships)
    ]);
    return metadata ? { metadata, planetRows, mothershipRows } : null;
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

function sectorUnavailable(reply: FastifyReply) {
  return reply.code(503).send({
    code: "SECTOR_NOT_READY",
    message: "Sector metadata is unavailable"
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

export function registerReadRoutes(app: FastifyInstance, options: RouteOptions): void {
  app.post("/api/player-activity",async(request,reply)=>{
    const playerId=await requirePlayerId(request,reply,options);
    if(!playerId)return reply;
    await recordPlayerActivity(options.db,playerId,options.now());
    reply.header("Cache-Control","no-store");
    return {ok:true};
  });
  app.get("/api/commander/skills", async (request, reply) => {
    const playerId = await requirePlayerId(request, reply, options);
    if (!playerId) return reply;
    return CommanderSkillSnapshotSchema.parse(
      await getCommanderSkillSnapshot(options.db.orm, playerId)
    );
  });

  app.get<{ Params: { playerId: string } }>("/api/players/:playerId/profile", async (request, reply) => {
    const viewerId = await requirePlayerId(request, reply, options);
    if (!viewerId) return reply;

    const [player] = await options.db.orm.select().from(players)
      .where(eq(players.id, request.params.playerId));
    if (!player) {
      return reply.code(404).send({ code: "PLAYER_NOT_FOUND", message: "Player not found" });
    }

    const [membership] = await options.db.orm.select().from(allianceMembers)
      .where(eq(allianceMembers.playerId, player.id));
    const [alliance] = membership
      ? await options.db.orm.select().from(alliances)
          .where(eq(alliances.id, membership.allianceId))
      : [];

    return PlayerPublicProfileSchema.parse({
      version: "player-profile-1",
      player: {
        id: player.id,
        commanderName: player.name,
        commanderLevel: player.commanderLevel,
        ...(await readPublicPlayerActivity(options.db,[player.id],options.now())).get(player.id)
      },
      alliance: alliance ?? null
    });
  });

  app.get<{ Params: { allianceId: string } }>("/api/alliances/:allianceId", async (request, reply) => {
    const viewerId = await requirePlayerId(request, reply, options);
    if (!viewerId) return reply;

    const snapshot = await options.db.orm.transaction(async (tx) => {
      const [alliance] = await tx.select().from(alliances)
        .where(eq(alliances.id, request.params.allianceId));
      if (!alliance) return null;
      const [governance]=await tx.select().from(allianceGovernance).where(eq(allianceGovernance.allianceId,alliance.id));
      if(governance?.flag==='dissolved')return null;

      const memberRows = await tx.select({
        playerId: players.id,
        commanderName: players.name
      }).from(allianceMembers)
        .innerJoin(players, eq(players.id, allianceMembers.playerId))
        .where(eq(allianceMembers.allianceId, alliance.id))
        .orderBy(asc(players.name));
      const memberIds = memberRows.map((member) => member.playerId);
      const [relationRows, allianceRows] = await Promise.all([
        tx.select().from(allianceRelations)
          .where(eq(allianceRelations.fromAllianceId, alliance.id)),
        tx.select().from(alliances)
      ]);
      const allianceById = new Map(allianceRows.map((entry) => [entry.id, entry]));
      const relations = relationRows.flatMap((relation) => {
        const target = allianceById.get(relation.toAllianceId);
        if (!target || !["friendly", "neutral", "hostile"].includes(relation.relation)) return [];
        return [{ alliance: target, relation: relation.relation }];
      }).sort((left, right) => left.alliance.name.localeCompare(right.alliance.name));

      return AllianceOverviewSchema.parse({
        version: "alliance-overview-1",
        alliance,
        viewer: { member: memberIds.includes(viewerId) },
        members: memberRows,
        relations
      });
    }, { isolationLevel: "repeatable read", accessMode: "read only" });

    if (!snapshot) {
      return reply.code(404).send({ code: "ALLIANCE_NOT_FOUND", message: "Alliance not found" });
    }
    return snapshot;
  });

  app.get<{ Querystring: { includeForces?: string; includeWork?: string } }>("/api/planet-overview", async (request, reply) => {
    const viewerId = await requirePlayerId(request, reply, options);
    if (!viewerId) return reply;
    const includeForces = request.query.includeForces === "1";
    const includeWork = request.query.includeWork === "1";
    return options.readRequestCoalescer.run(
      JSON.stringify(["planet-overview", viewerId, includeForces, includeWork]),
      async () => PlanetOverviewSchema.parse(
        await listPlanetOverview(options.db, viewerId, options.now(), includeForces, includeWork)
      )
    );
  });

  app.get("/api/sector/static", async (request, reply) => {
    if (!await requirePlayerId(request, reply, options)) return reply;

    const snapshot = await readStaticSector(options);
    if (!snapshot) return sectorUnavailable(reply);
    const etag = `\"${snapshot.contentHash}\"`;
    reply.header("cache-control", "private, max-age=60, stale-while-revalidate=300").header("etag", etag);
    return snapshot;
  });

  app.get("/api/sector/dynamic", async (request, reply) => {
    if (!await requirePlayerId(request, reply, options)) return reply;

    const sector = await readDynamicSector(options);
    if (!sector) return sectorUnavailable(reply);

    const protectionByPlanet = activeProtectionByPlanet(sector.mothershipRows, options.now());
    return SectorDynamicStateSchema.parse({
      seed: sector.metadata.seed,
      contentVersion: sector.metadata.contentVersion,
      planets: sector.planetRows.map((planet) => {
        const protection = protectionByPlanet.get(planet.id);
        return {
          planetId: planet.id,
          ownerId: planet.ownerId,
          ...(protection ? { protection } : {})
        };
      })
    });
  });

  app.get("/api/sector", async (request, reply) => {
    if (!await requirePlayerId(request, reply, options)) return reply;

    const sector = await readSector(options);
    if (!sector) return sectorUnavailable(reply);

    const planetsBySystem = Map.groupBy(sector.planetRows, (planet) => planet.systemId);
    const protectionByPlanet = activeProtectionByPlanet(sector.mothershipRows, options.now());

    return SectorSnapshotSchema.parse({
      seed: sector.metadata.seed,
      contentVersion: sector.metadata.contentVersion,
      systems: sector.systemRows.map((system) => ({
        ...system,
        planets: (planetsBySystem.get(system.id) ?? []).map((planet) =>
          mapPlanet(planet, protectionByPlanet)
        )
      }))
    });
  });

  app.get<{ Params: { systemId: string } }>("/api/systems/:systemId", async (request, reply) => {
    const viewerId = await requirePlayerId(request, reply, options);
    if (!viewerId) return reply;

    const snapshot = await options.db.client.begin(
      "isolation level repeatable read read only",
      async (client) => {
        const transactionClient = Object.assign(client, { options: options.db.client.options });
        const tx = drizzle(transactionClient as unknown as Database["client"]);
        const [system] = await tx
          .select()
          .from(systems)
          .where(eq(systems.id, request.params.systemId));
        if (!system) return null;

        const [planetRows, mothershipRows] = await Promise.all([
          tx.select().from(planets).where(eq(planets.systemId, system.id)).orderBy(asc(planets.id)),
          tx.select().from(motherships)
        ]);
        const protectionByPlanet = activeProtectionByPlanet(mothershipRows, options.now());
        const projectedSystem = StarSystemSchema.parse({
          ...system,
          planets: planetRows.map((planet) => mapPlanet(planet, protectionByPlanet))
        });
        const identityPlayerIds = [...new Set([
          viewerId,
          ...planetRows.flatMap((planet) => planet.ownerId ? [planet.ownerId] : [])
        ])];
        const [playerRows, membershipRows, allianceRows, relationRows] = await Promise.all([
          tx.select().from(players).where(inArray(players.id, identityPlayerIds)),
          tx
            .select()
            .from(allianceMembers)
            .where(inArray(allianceMembers.playerId, identityPlayerIds)),
          tx.select().from(alliances),
          tx.select().from(allianceRelations)
        ]);

        const activity=await readPublicPlayerActivity(options.db,identityPlayerIds,options.now());
        return SystemViewSnapshotSchema.parse(projectSystemView({
          viewerId,
          system: projectedSystem,
          players: playerRows.map((player) => ({
            id: player.id,
            commanderName: player.name,
            ...activity.get(player.id)
          })),
          memberships: membershipRows,
          alliances: allianceRows,
          relations: relationRows
            .filter((relation) => isStoredRelation(relation.relation))
            .map((relation) => ({
              ...relation,
              relation: relation.relation as Exclude<DiplomaticRelation, "own">
            }))
        }));
      }
    );

    if (!snapshot) {
      return reply.code(404).send({ code: "SYSTEM_NOT_FOUND", message: "System not found" });
    }
    return snapshot;
  });

  app.get<{ Params: { planetId: string } }>("/api/planets/:planetId", async (request, reply) => {
    const viewerId = await requirePlayerId(request, reply, options);
    if (!viewerId) return reply;

    const [planetRow] = await options.db.orm
      .select()
      .from(planets)
      .where(eq(planets.id, request.params.planetId));
    if (!planetRow) return reply.code(404).send({ code: "PLANET_NOT_FOUND", message: "Planet not found" });

    const readAt = options.now();
    const isOwner = planetRow.ownerId === viewerId;
    const [[storedEconomyRow], mothershipRows, [garrisonRow], garrisonShipRows] = await Promise.all([
      options.db.orm.select().from(planetEconomies)
        .where(eq(planetEconomies.planetId, planetRow.id)),
      options.db.orm.select().from(motherships)
        .where(eq(motherships.anchoragePlanetId, planetRow.id)),
      isOwner
        ? options.db.orm.select().from(planetGarrisons)
            .where(eq(planetGarrisons.planetId, planetRow.id))
        : Promise.resolve([]),
      isOwner
        ? options.db.orm.select().from(planetGarrisonShips)
            .where(eq(planetGarrisonShips.planetId, planetRow.id))
            .orderBy(asc(planetGarrisonShips.shipModel))
        : Promise.resolve([])
    ]);
    const economyRow = isOwner && storedEconomyRow?.ownerId === viewerId
      ? projectPlanetEconomyAt(storedEconomyRow, readAt)
      : null;
    const economy = economyRow
      ? {
          settledAt: readAt.toISOString(),
          perHour: {
            metal: economyRow.perHourMetal,
            gas: economyRow.perHourGas,
            crystal: economyRow.perHourCrystal
          },
          inventory: {
            metal: economyRow.inventoryMetal,
            gas: economyRow.inventoryGas,
            crystal: economyRow.inventoryCrystal
          },
          capacity: {
            metal: economyRow.capacityMetal,
            gas: economyRow.capacityGas,
            crystal: economyRow.capacityCrystal
          }
        }
      : null;

    const projected = projectPlanetView({
      planet: mapPlanet(planetRow, activeProtectionByPlanet(mothershipRows, readAt)),
      viewerId,
      economy,
      latestIntel: null
    });
    const statistics = await options.db.orm.transaction(async (tx) => {
      const [currentPlanet] = await tx.select({ ownerId: planets.ownerId }).from(planets).where(eq(planets.id, planetRow.id));
      const canReadFleets = currentPlanet?.ownerId === viewerId;
      const [headquartersRows, anchored] = await Promise.all([
      tx.select({ level: planetStructures.level }).from(planetStructures)
        .where(and(eq(planetStructures.planetId, planetRow.id), eq(planetStructures.type, "headquarters"))),
      canReadFleets ? tx.select({ ownerId: motherships.ownerId }).from(motherships)
        .where(and(eq(motherships.anchoragePlanetId, planetRow.id), eq(motherships.ownerId, viewerId))) : Promise.resolve([])
      ]);
      const stationed = canReadFleets ? await tx.select({ ownerId: fleets.ownerId }).from(fleets).where(or(
        and(eq(fleets.stationedPlanetId, planetRow.id), eq(fleets.status, "idle")),
        ...anchored.map((ship) => and(
          eq(fleets.harborOwnerId, ship.ownerId), eq(fleets.status, "docked")
        ))
      )) : [];
      const memberships = canReadFleets ? await tx.select({ playerId: allianceMembers.playerId, allianceId: allianceMembers.allianceId })
        .from(allianceMembers).where(inArray(allianceMembers.playerId, [...new Set([viewerId, ...stationed.map((fleet) => fleet.ownerId)])])) : [];
      const viewerAlliance = memberships.find((member) => member.playerId === viewerId)?.allianceId;
      const allies = new Set(memberships.filter((member) => viewerAlliance && member.allianceId === viewerAlliance)
        .map((member) => member.playerId));
      return {
        headquartersLevel: Math.max(0, ...headquartersRows.map((row) => row.level)),
        ownFleets: canReadFleets ? stationed.filter((fleet) => fleet.ownerId === viewerId).length : null,
        alliedFleets: canReadFleets ? stationed.filter((fleet) => fleet.ownerId !== viewerId && allies.has(fleet.ownerId)).length : null
      };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
    return PlanetViewSchema.parse({
      ...projected,
      statistics,
      garrison: isOwner && garrisonRow ? {
        troops: garrisonRow.troops,
        carriers: garrisonRow.carriers,
        spyDrones: garrisonRow.spyDrones,
        scanLevel: garrisonRow.scanLevel,
        ships: Object.fromEntries(garrisonShipRows.map((ship) => [ship.shipModel, ship.count]))
      } : null
    });
  });
}
