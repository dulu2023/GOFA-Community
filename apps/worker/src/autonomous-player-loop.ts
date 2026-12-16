import { createHash } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, ne, or } from "drizzle-orm";
import {
  claimPlanetStructureJob,
  claimStructureFunctionJob,
  claimScanMission,
  createDatabase,
  createEspionageOrder,
  createFleetOrder,
  applyFleetLoadoutBatch,
  createPlanetStructure,
  createStructureFunctionJob,
  acceleratePlanetStructureUpgrade,
  accelerateStructureFunctionJob,
  accelerateMothershipBlueprintResearch,
  allocateCommanderSkill,
  getCommanderSkillSnapshot,
  getPlanetCapacity,
  getSeasonEconomy,
  listMissionFleetCandidates,
  listScanMissions,
  quoteExpansionLicense,
  purchaseExpansionLicense,
  startScanMission,
  listEspionageSources,
  readPlanetBase,
  upgradePlanetStructure,
  fleetOrders,
  fleetShips,
  fleets,
  planetEconomies,
  planetGarrisons,
  planetGarrisonShips,
  planetStructures,
  planets,
  provisionAutonomousPlayer,
  reports,
  espionageOrders,
  structureFunctionJobs,
  structureJobs,
  systems,
  mothershipBlueprintJobs,
  motherships,
  players,
  type Database
} from "@gofa/persistence";
import { fleetTonnageCapacity, quoteCreditAcceleration } from "@gofa/domain";
import { decideAutonomousAction, type AutonomousActionCandidate } from "./autonomous-player-ai.js";

const DEFAULT_PLAYER_ID = "ai-player-1";
const VOID_PLAYER_ID = "void-npc-faction";
const CYCLE_MS = 60_000;
const DEVELOPMENT_BUILD_ORDER = [
  "headquarters", "metalExtractor", "gasExtractor", "crystalExtractor", "scanningArray", "barracks",
  "laboratory", "storageTradeCenter", "planetaryDefense", "shipyard"
] as const;
const DEVELOPMENT_FUNCTION_ORDER = [
  "carrierMk3", "carrierMk2", "carrierMk1", "fighterMk3", "bomberMk3", "interceptorMk3",
  "fighterMk2", "bomberMk2", "interceptorMk2", "freighterMk2", "freighterMk1",
  "fighter", "bomber", "interceptor", "groundForces", "spyDrone", "deepScan", "quickScan",
  "metalExtraction", "gasExtraction", "crystalExtraction", "planetaryStorage", "shipDefense",
  "fighterMk2Blueprint", "bomberMk2Blueprint", "interceptorMk2Blueprint", "freighterMk2Blueprint",
  "carrierMk2Blueprint", "fighterMk3Blueprint", "bomberMk3Blueprint", "interceptorMk3Blueprint", "carrierMk3Blueprint"
] as const;
const COMMANDER_SKILL_ORDER = [
  "engineer", "metalSpecialist", "gasSpecialist", "crystalSpecialist", "storageSpecialist",
  "cartography", "planetaryConstruction", "governance", "supremeCommand", "aquadron", "sharpShooter"
] as const;

type Action = AutonomousActionCandidate & {
  execute: () => Promise<void>;
};

function key(prefix: string, ...parts: string[]): string {
  return `autonomous:${prefix}:${parts.join(":")}`.slice(0, 128);
}

async function buildActions(database: Database, playerId: string, now: Date): Promise<{ actions: Action[]; summary: Record<string, number> }> {
  const ownedPlanets = await database.orm.select().from(planets).where(eq(planets.ownerId, playerId)).orderBy(asc(planets.id));
  const planetIds = ownedPlanets.map(planet => planet.id);
  const structures = planetIds.length
    ? await database.orm.select().from(planetStructures).where(inArray(planetStructures.planetId, planetIds)).orderBy(asc(planetStructures.id))
    : [];
  const economies = planetIds.length
    ? await database.orm.select({ planetId: planetEconomies.planetId, stateVersion: planetEconomies.stateVersion })
      .from(planetEconomies).where(inArray(planetEconomies.planetId, planetIds))
    : [];
  const economyByPlanetId = new Map(economies.map(economy => [economy.planetId, economy]));
  const constructionJobs = planetIds.length
    ? await database.orm.select().from(structureJobs).where(and(inArray(structureJobs.planetId, planetIds), inArray(structureJobs.status, ["scheduled", "resolving", "readyToClaim"])))
    : [];
  const functionJobs = await database.orm.select().from(structureFunctionJobs).where(and(
    eq(structureFunctionJobs.actorId, playerId),
    inArray(structureFunctionJobs.status, ["scheduled", "resolving", "readyToClaim"])
  )).orderBy(asc(structureFunctionJobs.submittedAt));
  const completedFunctionJobs = await database.orm.select({ structureId: structureFunctionJobs.structureId, itemKey: structureFunctionJobs.itemKey })
    .from(structureFunctionJobs).where(and(
      eq(structureFunctionJobs.actorId, playerId),
      inArray(structureFunctionJobs.status, ["claimed", "cancelled", "invalidated"])
    ));
  const idleFleets = await database.orm.select().from(fleets).where(and(
    eq(fleets.ownerId, playerId), eq(fleets.status, "idle"), isNull(fleets.currentTargetId), ne(fleets.status, "destroyed")
  )).orderBy(asc(fleets.id));
  const ships = idleFleets.length
    ? await database.orm.select().from(fleetShips).where(inArray(fleetShips.fleetId, idleFleets.map(fleet => fleet.id)))
    : [];
  const hangarShips = planetIds.length
    ? await database.orm.select().from(planetGarrisonShips).where(inArray(planetGarrisonShips.planetId, planetIds))
    : [];
  const fleetShipsByFleetId = new Map<string, Record<string, number>>();
  for (const ship of ships) {
    const fleet = fleetShipsByFleetId.get(ship.fleetId) ?? {};
    fleet[ship.shipModel] = (fleet[ship.shipModel] ?? 0) + ship.count;
    fleetShipsByFleetId.set(ship.fleetId, fleet);
  }
  const hangarShipsByPlanetId = new Map<string, Record<string, number>>();
  for (const ship of hangarShips) {
    const hangar = hangarShipsByPlanetId.get(ship.planetId) ?? {};
    hangar[ship.shipModel] = (hangar[ship.shipModel] ?? 0) + ship.count;
    hangarShipsByPlanetId.set(ship.planetId, hangar);
  }
  const hasTransportCapacity = idleFleets.some(fleet =>
    fleetTonnageCapacity(fleetShipsByFleetId.get(fleet.id) ?? {}) > 0
  );
  const garrisons = planetIds.length
    ? await database.orm.select().from(planetGarrisons).where(inArray(planetGarrisons.planetId, planetIds))
    : [];
  const voidTargets = await database.orm.select({ id: planets.id, systemId: planets.systemId }).from(planets)
    .where(eq(planets.ownerId, VOID_PLAYER_ID)).orderBy(asc(planets.id)).limit(8);
  const neutralTargets = await database.orm.select({ id: planets.id, systemId: planets.systemId }).from(planets)
    .innerJoin(systems, eq(systems.id, planets.systemId))
    .where(and(isNull(planets.ownerId), eq(systems.mapRegion, "main")))
    .orderBy(asc(planets.id)).limit(8);
  const baseSnapshots = await Promise.all(ownedPlanets.map(planet =>
    readPlanetBase(database, playerId, planet.id, now, true)
  ));
  const [playerRow] = await database.orm.select({ credits: players.credits })
    .from(players).where(eq(players.id, playerId));
  const seasonEconomy = await getSeasonEconomy(database.orm, playerId);
  const capacity = await getPlanetCapacity(database.orm, playerId);
  const commanderSkills = await getCommanderSkillSnapshot(database.orm, playerId);
  const scanMissions = await listScanMissions(database, { actorId: playerId, now });
  const mothershipBlueprintActive = await database.orm.select().from(mothershipBlueprintJobs).where(and(
    eq(mothershipBlueprintJobs.ownerId, playerId),
    inArray(mothershipBlueprintJobs.status, ["scheduled", "resolving", "readyToClaim"])
  )).orderBy(asc(mothershipBlueprintJobs.completesAt));
  const [mothership] = await database.orm.select({ stateVersion: motherships.stateVersion })
    .from(motherships).where(eq(motherships.ownerId, playerId));
  const activeEspionage = await database.orm.select({ targetPlanetId: espionageOrders.targetPlanetId })
    .from(espionageOrders)
    .where(and(eq(espionageOrders.actorId, playerId), inArray(espionageOrders.status, ["scheduled", "resolving"])));
  const recentIntelRows = await database.orm.select({ targetPlanetId: reports.payload, createdAt: reports.createdAt })
    .from(reports)
    .innerJoin(espionageOrders, eq(espionageOrders.id, reports.orderId))
    .where(and(eq(reports.category, "espionage"), eq(espionageOrders.actorId, playerId), gt(reports.createdAt, new Date(now.getTime() - 6 * 60 * 60_000))))
    .orderBy(desc(reports.createdAt));
  const actions: Action[] = [];
  const readyConstruction = constructionJobs.find(job => job.status === "readyToClaim");
  if (readyConstruction) actions.push({
    id: `claim:construction:${readyConstruction.id}`, kind: "claim", numeric: { priority: 100 },
    execute: async () => { await claimPlanetStructureJob(database, { actorId: playerId, jobId: readyConstruction.id, claimedAt: now, idempotencyKey: key("claim-structure", readyConstruction.id) }); }
  });
  const readyFunction = functionJobs.find(job => job.status === "readyToClaim");
  if (readyFunction) actions.push({
    id: `claim:function:${readyFunction.id}`, kind: "claim", numeric: { priority: 95 },
    execute: async () => { await claimStructureFunctionJob(database, { actorId: playerId, jobId: readyFunction.id, claimedAt: now, idempotencyKey: key("claim-function", readyFunction.id) }); }
  });
  const readyMission = scanMissions.find(mission => mission.status === "completed");
  if (readyMission) actions.push({
    id: `claim:scan:${readyMission.id}`, kind: "claim", numeric: { priority: 99 },
    execute: async () => {
      await claimScanMission(database, {
        actorId: playerId,
        missionId: readyMission.id,
        claimedAt: now,
        idempotencyKey: key("claim-scan", readyMission.id)
      });
    }
  });

  const discoveredMission = scanMissions.find(mission => mission.status === "discovered");
  if (discoveredMission) {
    const missionFleet = (await listMissionFleetCandidates(database, {
      actorId: playerId,
      missionId: discoveredMission.id,
      now
    }))[0];
    if (missionFleet) actions.push({
      id: `scan:${discoveredMission.id}:${missionFleet.fleetId}`, kind: "scan",
      numeric: { priority: 94, durationMs: missionFleet.totalDurationMs },
      execute: async () => {
        await startScanMission(database, {
          actorId: playerId,
          missionId: discoveredMission.id,
          fleetId: missionFleet.fleetId,
          submittedAt: now,
          idempotencyKey: key("start-scan", discoveredMission.id, missionFleet.fleetId)
        });
      }
    });
  }

  const skillChoice = COMMANDER_SKILL_ORDER.find(skillKey => {
    const skill = commanderSkills.skills[skillKey];
    return skill?.available !== false && skill?.nextLevelCost !== null
      && skill?.nextLevelCost !== undefined && skill.nextLevelCost <= commanderSkills.unspentCommanderPoints;
  });
  if (skillChoice) {
    const skill = commanderSkills.skills[skillChoice]!;
    actions.push({
      id: `skill:${skillChoice}:${commanderSkills.stateVersion}`, kind: "skill",
      numeric: { priority: 73, cost: skill.nextLevelCost ?? 0, points: commanderSkills.unspentCommanderPoints },
      execute: async () => {
        await allocateCommanderSkill(database, {
          playerId,
          skillKey: skillChoice,
          expectedSeasonId: commanderSkills.seasonId,
          expectedStateVersion: commanderSkills.stateVersion,
          expectedCost: skill.nextLevelCost ?? undefined,
          idempotencyKey: key("skill", skillChoice, String(commanderSkills.stateVersion))
        });
      }
    });
  }

  if (capacity.ownedPlanets >= capacity.total) {
    const permanentQuote = quoteExpansionLicense("permanent", 0);
    const seasonalQuote = quoteExpansionLicense("seasonal", 60);
    const seasonalSalesOpen = seasonEconomy.capacity.seasonEndsAt.getTime() - now.getTime() > 14 * 24 * 60 * 60_000;
    const expansionKind = seasonEconomy.credits >= permanentQuote.creditsDue
      ? "permanent" as const
      : seasonalSalesOpen && seasonEconomy.credentials >= seasonalQuote.credentialsDue && seasonEconomy.credits >= seasonalQuote.creditsDue
        ? "seasonal" as const
        : "permanent" as const;
    const credentialsToUse = expansionKind === "seasonal" ? 60 : 0;
    const quote = quoteExpansionLicense(expansionKind, credentialsToUse);
    if (seasonEconomy.credentials >= quote.credentialsDue && seasonEconomy.credits >= quote.creditsDue) {
      actions.push({
        id: `expand:${expansionKind}:${capacity.ownedPermanent}:${capacity.ownedSeasonal}`, kind: "expand",
        numeric: { priority: 68, credits: quote.creditsDue, credentials: quote.credentialsDue },
        execute: async () => {
          await purchaseExpansionLicense(database, {
            playerId,
            kind: expansionKind,
            credentialsToUse,
            quoteVersion: quote.quoteVersion,
            quoteFingerprint: quote.quoteFingerprint,
            maxCreditsToSpend: quote.creditsDue,
            idempotencyKey: key("expansion", expansionKind, String(capacity.ownedPermanent), String(capacity.ownedSeasonal)),
            now
          });
        }
      });
    }
  }

  const credits = playerRow?.credits ?? seasonEconomy.credits;
  const accelerationLimit = Math.max(1, Math.floor(credits * 0.35));
  const scheduledStructure = constructionJobs.filter(job => job.status === "scheduled")
    .sort((left, right) => left.completesAt.getTime() - right.completesAt.getTime())[0];
  const scheduledFunction = functionJobs.filter(job => job.status === "scheduled")
    .sort((left, right) => left.completesAt.getTime() - right.completesAt.getTime())[0];
  const accelerationCandidates = [
    scheduledStructure && { kind: "structure" as const, job: scheduledStructure },
    scheduledFunction && { kind: "function" as const, job: scheduledFunction }
  ].filter((candidate): candidate is NonNullable<typeof candidate> => Boolean(candidate))
    .sort((left, right) => left.job.completesAt.getTime() - right.job.completesAt.getTime());
  const acceleration = accelerationCandidates[0];
  if (acceleration) {
    const remainingMs = acceleration.job.completesAt.getTime() - now.getTime();
    const cost = quoteCreditAcceleration(remainingMs);
    if (remainingMs > 5_000 && cost > 0 && cost <= accelerationLimit) actions.push({
      id: `accelerate:${acceleration.kind}:${acceleration.job.id}`, kind: "accelerate",
      numeric: { priority: 61, credits: cost, remainingMs },
      execute: async () => {
        if (acceleration.kind === "structure") {
          await acceleratePlanetStructureUpgrade(database, {
            actorId: playerId,
            jobId: acceleration.job.id,
            acceleratedAt: now,
            idempotencyKey: key("accelerate-structure", acceleration.job.id)
          });
        } else {
          await accelerateStructureFunctionJob(database, {
            actorId: playerId,
            planetId: acceleration.job.planetId ?? undefined,
            jobId: acceleration.job.id,
            acceleratedAt: now,
            idempotencyKey: key("accelerate-function", acceleration.job.id)
          });
        }
      }
    });
  }
  const blueprintAcceleration = mothershipBlueprintActive.find(job => job.status === "scheduled");
  if (blueprintAcceleration && mothership) {
    const remainingMs = blueprintAcceleration.completesAt.getTime() - now.getTime();
    const cost = quoteCreditAcceleration(remainingMs);
    if (remainingMs > 5_000 && cost > 0 && cost <= accelerationLimit) actions.push({
      id: `accelerate:mothership-blueprint:${blueprintAcceleration.id}`, kind: "accelerate",
      numeric: { priority: 60, credits: cost, remainingMs },
      execute: async () => {
        await accelerateMothershipBlueprintResearch(database, {
          actorId: playerId,
          jobId: blueprintAcceleration.id,
          expectedVersion: mothership.stateVersion,
          acceleratedAt: now,
          idempotencyKey: key("accelerate-mothership-blueprint", blueprintAcceleration.id)
        });
      }
    });
  }
  for (const snapshot of baseSnapshots) {
    if (snapshot.jobs.length === 0) {
      const structureCount = new Map<string, number>();
      for (const structure of snapshot.structures) structureCount.set(structure.type, (structureCount.get(structure.type) ?? 0) + 1);
      const buildOption = DEVELOPMENT_BUILD_ORDER
        .map((type, order) => ({ option: snapshot.buildOptions.find(candidate => candidate.type === type && candidate.available), order, count: structureCount.get(type) ?? 0 }))
        .filter((candidate): candidate is { option: NonNullable<typeof candidate.option>; order: number; count: number } => Boolean(candidate.option))
        .sort((left, right) => left.count - right.count || left.order - right.order)[0]?.option;
      if (buildOption) {
        // A new layout permits another building of the same type. Retrying the
        // same layout keeps one receipt, even if the previous response was lost.
        const layoutKey = createHash("sha256").update(JSON.stringify([
          snapshot.planet.id, buildOption.type, snapshot.structures.map(structure => structure.id).sort()
        ])).digest("hex");
        actions.push({
          id: `build:${buildOption.type}:${snapshot.planet.id}`, kind: "build",
          numeric: { priority: 95, existingBuildings: structureCount.get(buildOption.type) ?? 0 },
          execute: async () => { await createPlanetStructure(database, { actorId: playerId, planetId: snapshot.planet.id, submittedAt: now, request: { type: buildOption.type, idempotencyKey: key("build-layout-v2", layoutKey) } }); }
        });
      }
      const upgrade = (snapshot.upgradeQuotes ?? []).find(candidate => {
        const structure = snapshot.structures.find(item => item.id === candidate.structureId);
        const headquartersLevel = snapshot.structures.find(item => item.type === "headquarters")?.level ?? 1;
        return structure
          && DEVELOPMENT_BUILD_ORDER.includes(structure.type as typeof DEVELOPMENT_BUILD_ORDER[number])
          && (structure.type === "headquarters" || candidate.targetLevel <= headquartersLevel)
          && !snapshot.functionJobs.some(job => job.structureId === candidate.structureId);
      });
      if (upgrade) actions.push({
        id: `upgrade:${upgrade.structureId}:${upgrade.targetLevel}`, kind: "build",
        numeric: {
          priority: !hasTransportCapacity && snapshot.structures.some(structure => structure.id === upgrade.structureId
            && (structure.type === "headquarters" || structure.type === "shipyard") && structure.level < 2) ? 99 : 88,
          targetLevel: upgrade.targetLevel
        },
        execute: async () => { await upgradePlanetStructure(database, { actorId: playerId, planetId: snapshot.planet.id, structureId: upgrade.structureId, submittedAt: now, idempotencyKey: key("upgrade", upgrade.structureId, String(upgrade.targetLevel)) }); }
      });
    }
    const activeStructureIds = new Set(snapshot.functionJobs
      .filter(job => ["scheduled", "resolving", "readyToClaim"].includes(job.status))
      .map(job => job.structureId)
      .filter((id): id is string => Boolean(id)));
    const functionOptions = snapshot.functionOptions
      .filter(option => option.available && option.maximumQuantity > 0
        && !activeStructureIds.has(option.structureId)
        && !(option.itemKey === "spyDrone" && snapshot.forces.spyDrones > 0)
        && !(["quickScan", "deepScan"].includes(option.itemKey)
          && scanMissions.some(mission => ["discovered", "outbound", "executing", "returning"].includes(mission.status))))
      .sort((left, right) => {
        const leftNeedsTransport = !hasTransportCapacity && left.itemKey.startsWith("freighter");
        const rightNeedsTransport = !hasTransportCapacity && right.itemKey.startsWith("freighter");
        if (leftNeedsTransport !== rightNeedsTransport) return leftNeedsTransport ? -1 : 1;
        const leftOrder = DEVELOPMENT_FUNCTION_ORDER.indexOf(left.itemKey as typeof DEVELOPMENT_FUNCTION_ORDER[number]);
        const rightOrder = DEVELOPMENT_FUNCTION_ORDER.indexOf(right.itemKey as typeof DEVELOPMENT_FUNCTION_ORDER[number]);
        return (leftOrder < 0 ? DEVELOPMENT_FUNCTION_ORDER.length : leftOrder)
          - (rightOrder < 0 ? DEVELOPMENT_FUNCTION_ORDER.length : rightOrder);
      })
      .slice(0, 8);
    for (const functionOption of functionOptions) {
      const completedCount = completedFunctionJobs.filter(job => job.structureId === functionOption.structureId && job.itemKey === functionOption.itemKey).length;
      const scan = functionOption.itemKey === "quickScan" || functionOption.itemKey === "deepScan";
      const research = functionOption.kind === "researchTechnology" || functionOption.kind === "researchBlueprint";
      const advanced = /Mk[23]|carrier/.test(functionOption.itemKey);
      const scanDronesReady = snapshot.forces.spyDrones >= (functionOption.itemKey === "deepScan" ? 5 : 1);
      actions.push({
        id: `function:${functionOption.itemKey}:${functionOption.structureId}:${completedCount}`, kind: scan ? "spy" : research ? "build" : "produce",
        numeric: {
          priority: scan && scanDronesReady ? 92 : functionOption.itemKey.startsWith("freighter") && !hasTransportCapacity ? 97 : functionOption.itemKey === "spyDrone" ? 84 : advanced ? 82 : research ? 80 : 78,
          metal: functionOption.unitCost.metal,
          gas: functionOption.unitCost.gas,
          crystal: functionOption.unitCost.crystal,
          durationMs: functionOption.unitDurationMs,
          minimumLevel: functionOption.productionRequirements?.minimumLevel ?? 0
        },
        execute: async () => {
          await createStructureFunctionJob(database, {
            actorId: playerId,
            planetId: snapshot.planet.id,
            structureId: functionOption.structureId,
            submittedAt: now,
            request: { kind: functionOption.kind, itemKey: functionOption.itemKey, quantity: 1, idempotencyKey: key("function", functionOption.structureId, functionOption.itemKey, String(completedCount)) }
          });
        }
      });
    }
  }
  const hasFreshVoidIntel = (targetId: string) => recentIntelRows.some(row => {
    const payload = row.targetPlanetId as Record<string, unknown>;
    return payload.targetPlanetId === targetId && payload.targetNpcFaction === "void";
  });
  const spyTarget = voidTargets.find(target =>
    !activeEspionage.some(order => order.targetPlanetId === target.id) && !hasFreshVoidIntel(target.id)
  );
  const spySource = spyTarget ? (await listEspionageSources(database, playerId, spyTarget.id)).sources[0] : undefined;
  if (spyTarget && spySource && spySource.availableDrones > 0) {
    const intelWindow = Math.floor(now.getTime() / (6 * 60 * 60_000));
    const intelCount = recentIntelRows.filter(row => {
      const payload = row.targetPlanetId as Record<string, unknown>;
      return payload.targetPlanetId === spyTarget.id && payload.targetNpcFaction === "void";
    }).length;
    actions.push({
      id: `spy:void:${spyTarget.id}:${spySource.sourcePlanetId}:${intelCount}:${intelWindow}`, kind: "spy", numeric: { priority: 99, drones: Math.min(spySource.availableDrones, 10) },
      execute: async () => { await createEspionageOrder(database, { actorId: playerId, submittedAt: now, travelDurationMs: Number(process.env.ESPIONAGE_TRAVEL_DURATION_MS ?? "5000"), request: { targetPlanetId: spyTarget.id, sourcePlanetId: spySource.sourcePlanetId, droneCount: Math.min(spySource.availableDrones, 10), idempotencyKey: key("spy", spyTarget.id, spySource.sourcePlanetId, String(intelCount), String(intelWindow)) } }); }
    });
  }

  // Load transport ships and troops into an idle fleet before attempting a
  // conquest. This is the same loadout operation available to a human player.
  for (const candidate of idleFleets) {
    if (!candidate.stationedPlanetId || !economyByPlanetId.has(candidate.stationedPlanetId)) continue;
    const currentShips = fleetShipsByFleetId.get(candidate.id) ?? {};
    const hangar = hangarShipsByPlanetId.get(candidate.stationedPlanetId) ?? {};
    const currentShipCount = Object.values(currentShips).reduce((sum, count) => sum + count, 0);
    const availableHangarSlots = Math.max(0, candidate.capacity - currentShipCount);
    const addMk2 = Math.min(hangar.freighterMk2 ?? 0, availableHangarSlots);
    const addMk1 = Math.min(hangar.freighterMk1 ?? 0, Math.max(0, availableHangarSlots - addMk2));
    const desiredShips = {
      ...currentShips,
      ...(addMk2 > 0 ? { freighterMk2: (currentShips.freighterMk2 ?? 0) + addMk2 } : {}),
      ...(addMk1 > 0 ? { freighterMk1: (currentShips.freighterMk1 ?? 0) + addMk1 } : {})
    };
    const desiredTonnage = fleetTonnageCapacity(desiredShips);
    const garrison = garrisons.find(row => row.planetId === candidate.stationedPlanetId);
    const desiredTroops = Math.min(candidate.troops + (garrison?.troops ?? 0), desiredTonnage);
    if (desiredTonnage > fleetTonnageCapacity(currentShips) || desiredTroops > candidate.troops) {
      const economy = economyByPlanetId.get(candidate.stationedPlanetId)!;
      actions.push({
        id: `loadout:${candidate.id}:${economy.stateVersion}:${desiredTonnage}:${desiredTroops}`, kind: "transfer",
        numeric: { priority: 98, tonnage: desiredTonnage, troops: desiredTroops },
        execute: async () => {
          await applyFleetLoadoutBatch(database, {
            actorId: playerId,
            fleetId: candidate.id,
            submittedAt: now,
            request: {
              shipCounts: desiredShips,
              troops: desiredTroops,
              expectedStateVersion: economy.stateVersion,
              idempotencyKey: key("loadout", candidate.id, String(economy.stateVersion), String(desiredTonnage), String(desiredTroops))
            }
          });
        }
      });
    }
  }

  const fleet = idleFleets.find(candidate => ships.some(ship => ship.fleetId === candidate.id && ship.count > 0)
    && candidate.stationedPlanetId && economyByPlanetId.has(candidate.stationedPlanetId));
  const target = neutralTargets[0] ?? voidTargets[0];
  const targetIsNeutral = Boolean(target && neutralTargets.some(candidate => candidate.id === target.id));
  const intelForTarget = target && !targetIsNeutral ? recentIntelRows.find(row => {
    const payload = row.targetPlanetId as Record<string, unknown>;
    return payload.targetPlanetId === target.id && payload.targetNpcFaction === "void";
  }) : undefined;
  const reportedShips = intelForTarget
    ? Object.values(((intelForTarget.targetPlanetId as Record<string, unknown>).intelResult as Record<string, unknown> | undefined)?.ships ?? {}).reduce((total, value) => total + (typeof value === "number" ? value : 0), 0)
    : 0;
  const capacityAvailable = capacity.ownedPlanets < capacity.total;
  const originGarrison = fleet?.stationedPlanetId
    ? garrisons.find(garrison => garrison.planetId === fleet.stationedPlanetId)
    : undefined;
  const availableTroops = (fleet?.troops ?? 0) + (originGarrison?.troops ?? 0);
  const fleetComposition = fleet ? fleetShipsByFleetId.get(fleet.id) ?? {} : {};
  const fleetCargoCapacity = fleetTonnageCapacity(fleetComposition);
  if (fleet && target && capacityAvailable && availableTroops > 0
    && fleetCargoCapacity >= availableTroops
    && (targetIsNeutral || (intelForTarget && reportedShips > 0))) {
    const composition = fleetComposition;
    actions.push({
      id: `attack:${targetIsNeutral ? "neutral" : "void"}:${fleet.id}:${target.id}`, kind: "attack", numeric: { priority: targetIsNeutral ? 96 : 35, shipCount: Object.values(composition).reduce((sum, count) => sum + count, 0), reportedShips, troops: availableTroops },
        execute: async () => {
          const originPlanetId = fleet.stationedPlanetId!;
          const economy = economyByPlanetId.get(originPlanetId);
          if (!economy) throw new Error("AUTONOMOUS_PLAYER_ORIGIN_ECONOMY_MISSING");
          await createFleetOrder(database, {
            actorId: playerId,
            submittedAt: now,
            request: {
              kind: "attack",
              fleetId: fleet.id,
              originPlanetId,
              targetPlanetId: target.id,
              composition: { ships: composition, troops: availableTroops, cargo: { metal: 0, gas: 0, crystal: 0 } },
              expectedLoadoutStateVersion: economy.stateVersion,
              idempotencyKey: key(targetIsNeutral ? "attack-neutral" : "attack-void", fleet.id, target.id)
            }
          });
        }
    });
  }
  actions.push({ id: "wait", kind: "wait", numeric: { priority: 0 }, execute: async () => undefined });
  const waitAction = actions.at(-1)!;
  const strategicActions = actions
    .filter(action => action !== waitAction && ["claim", "scan", "skill", "expand", "accelerate", "transfer", "attack"].includes(action.kind))
    .sort((left, right) => (right.numeric?.priority ?? 0) - (left.numeric?.priority ?? 0))
    .slice(0, 24);
  const developmentActions = actions
    .filter(action => action !== waitAction && !strategicActions.includes(action))
    .slice(0, Math.max(0, 31 - strategicActions.length));
  const boundedActions = [...strategicActions, ...developmentActions, waitAction];
  return {
    actions: boundedActions,
    summary: {
      ownedPlanets: ownedPlanets.length,
      planetCapacity: capacity.total,
      capacityAvailable: capacityAvailable ? 1 : 0,
      idleFleets: idleFleets.length,
      shipyards: structures.filter(structure => structure.type === "shipyard").length,
      activeJobs: constructionJobs.length + functionJobs.length,
      voidTargets: voidTargets.length,
      neutralTargets: neutralTargets.length,
      spyDrones: baseSnapshots.reduce((sum, snapshot) => sum + snapshot.forces.spyDrones, 0),
      credits: playerRow?.credits ?? seasonEconomy.credits,
      credentials: seasonEconomy.credentials,
      commanderPoints: commanderSkills.unspentCommanderPoints,
      scanDiscovered: scanMissions.filter(mission => mission.status === "discovered").length,
      scanActive: scanMissions.filter(mission => ["outbound", "executing", "returning"].includes(mission.status)).length,
      scanReady: scanMissions.filter(mission => mission.status === "completed").length,
      developmentOptions: actions.filter(action => ["build", "produce", "spy", "scan", "skill", "expand", "accelerate"].includes(action.kind)).length,
      attackReady: actions.some(action => action.kind === "attack") ? 1 : 0
    }
  };
}

export async function runAutonomousPlayerCycle(database: Database, now = new Date(), signal?: AbortSignal, log: (event: Record<string, unknown>) => void = () => undefined): Promise<void> {
  if (process.env.AUTONOMOUS_PLAYER_ENABLED !== "true" || signal?.aborted) return;
  const playerId = process.env.AUTONOMOUS_PLAYER_ID ?? DEFAULT_PLAYER_ID;
  await provisionAutonomousPlayer(database, now, { playerId, name: process.env.AUTONOMOUS_PLAYER_NAME ?? "Elias Mercer" });
  const { actions, summary } = await buildActions(database, playerId, now);
  const decisionId = `${playerId}:${now.getTime()}`;
  const fallbackActionId = actions
    .filter(action => action.kind !== "wait")
    .sort((left, right) => (right.numeric?.priority ?? 0) - (left.numeric?.priority ?? 0))[0]?.id ?? "wait";
  const selection = await decideAutonomousAction({
    decisionId,
    summary,
    candidates: actions.map(({ id, kind, numeric }) => ({ id, kind, numeric })),
    fallbackActionId
  }, { signal });
  if (signal?.aborted) return;
  const selected = actions.find(action => action.id === selection.actionId) ?? actions.find(action => action.id === "wait")!;
  try {
    await selected.execute();
    log({ type: "autonomous-player.cycle", playerId, decisionId, actionId: selected.id, actionKind: selected.kind, source: selection.source, reason: selection.reasonCode, summary });
  } catch (error) {
    log({
      type: "autonomous-player.action_error",
      playerId,
      decisionId,
      actionId: selected.id,
      actionKind: selected.kind,
      source: selection.source,
      reason: error instanceof Error ? error.name : "unknown",
      code: typeof error === "object" && error && "code" in error ? String(error.code) : undefined
    });
  }
}

export function startAutonomousPlayerLoop(database: Database, log: (event: Record<string, unknown>) => void): () => Promise<void> {
  const controller = new AbortController();
  let active: Promise<void> | undefined;
  const run = () => {
    if (active || controller.signal.aborted || process.env.AUTONOMOUS_PLAYER_ENABLED !== "true") return;
    active = runAutonomousPlayerCycle(database, new Date(), controller.signal, log).catch(error => log({ type: "autonomous-player.cycle_error", result: error instanceof Error ? error.name : "unknown", code: typeof error === "object" && error && "code" in error ? String(error.code) : "unknown", detail: error instanceof Error ? error.message.slice(0, 160) : "unknown" })).finally(() => { active = undefined; });
  };
  const timer = setInterval(run, CYCLE_MS);
  timer.unref();
  run();
  return async () => { clearInterval(timer); controller.abort(); await active; };
}
