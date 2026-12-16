import { createGameEventId } from "@gofa/persistence";
import { createHash, randomUUID } from "node:crypto";
import { seasonXpRules } from "@gofa/content/season-xp-rules";
import {
  DetectedSpyEventSchema,
  EspionageReportSchema,
  type EspionageReport,
  type IntelCategory,
  type MothershipSpyIntel
} from "@gofa/contracts";
import {
  mothershipCapacityForLevel,
  calculatePlanetStructureModifiers,
  isMothershipShieldEffectiveAt,
  projectMothershipForSpy,
  resolveEspionage as resolveDomainEspionage,
  type MothershipVisibilitySource
} from "@gofa/domain";
import {
  dueJobs,
  hasCurrentJobLease,
  awardCommanderExperience,
  commanderXpEvents,
  espionageOrders,
  fleets,
  fleetShips,
  motherships,
  outboxEvents,
  planetEconomies,
  planetGarrisons,
  planetGarrisonShips,
  planetStructures,
  planetTechnologies,
  planets,
  prelockCommanderExperience,
  reportParticipants,
  reports,
  voidNpcPlayers,
  type Database
} from "@gofa/persistence";
import { and, asc, eq, inArray } from "drizzle-orm";

type MothershipRow = typeof motherships.$inferSelect;
type Transaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];

function normalizedFingerprint(value: unknown): string {
  const normalize = (current: unknown): unknown => {
    if (current instanceof Date) return current.toISOString();
    if (Array.isArray(current)) return current.map(normalize);
    if (current && typeof current === "object") {
      return Object.fromEntries(Object.entries(current as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nested]) => [key, normalize(nested)]));
    }
    return current;
  };
  return createHash("sha256").update(JSON.stringify(normalize(value))).digest("hex");
}

function visibilityShield(row: MothershipRow, now: Date): MothershipVisibilitySource["shield"] {
  if (
    row.shieldState === "active"
    && row.shieldEndsAt
    && row.shieldEndsAt.getTime() > now.getTime()
  ) {
    return { kind: "active", endsAt: row.shieldEndsAt.toISOString() };
  }
  if (row.shieldState === "preparing" && row.shieldActivatesAt) {
    return { kind: "preparing", activatesAt: row.shieldActivatesAt.toISOString() };
  }
  return {
    kind: "inactive",
    cooldownEndsAt: row.shieldCooldownEndsAt?.toISOString() ?? null
  };
}

function shieldIsEffectiveAt(row: MothershipRow | undefined, now: Date): boolean {
  return row !== undefined && isMothershipShieldEffectiveAt({
    state: row.shieldState as "inactive" | "preparing" | "active",
    activatesAtMs: row.shieldActivatesAt?.getTime() ?? null,
    endsAtMs: row.shieldEndsAt?.getTime() ?? null
  }, now.getTime());
}

async function projectAnchoredMothershipForSpy(
  tx: Transaction,
  mothership: MothershipRow,
  now: Date,
  tier: 1 | 2 | 3 | 4 | 5,
  categoryCapacities: Record<IntelCategory, number>
): Promise<MothershipSpyIntel | undefined> {
  if (!mothership.anchoragePlanetId) return undefined;
  const docked = await tx
    .select()
    .from(fleets)
    .where(and(eq(fleets.harborOwnerId, mothership.ownerId), eq(fleets.status, "docked")))
    .orderBy(asc(fleets.id));
  const shipRows = docked.length === 0
    ? []
    : await tx
      .select()
      .from(fleetShips)
      .where(inArray(fleetShips.fleetId, docked.map((fleet) => fleet.id)))
      .orderBy(asc(fleetShips.fleetId), asc(fleetShips.shipModel));
  const shipsByFleet = Map.groupBy(shipRows, (ship) => ship.fleetId);
  const fleetSnapshot = docked.map((fleet) => ({
    id: fleet.id,
    carrierModel: fleet.carrierModel,
    berthCost: fleet.harborBerthCost ?? 0,
    ships: Object.fromEntries(
      (shipsByFleet.get(fleet.id) ?? []).map((ship) => [ship.shipModel, ship.count])
    ),
    troops: fleet.troops
  }));
  const totalTroops = fleetSnapshot.reduce((total, fleet) => total + fleet.troops, 0);
  const shipTotals: Record<string, number> = {};
  for (const fleet of fleetSnapshot) {
    for (const [model, count] of Object.entries(fleet.ships)) {
      shipTotals[model] = (shipTotals[model] ?? 0) + count;
    }
  }
  const exactHarborCovered = categoryCapacities.carriers >= fleetSnapshot.length
    && categoryCapacities.troops >= totalTroops
    && categoryCapacities.ships >= Object.keys(shipTotals).length
    && Object.values(shipTotals).every((count) => count <= categoryCapacities.ships);
  const projectedTier = tier === 5 && !exactHarborCovered ? 4 : tier;
  const visibilitySource: MothershipVisibilitySource = {
    stateVersion: mothership.stateVersion,
    serverNow: now.toISOString(),
    ownerId: mothership.ownerId,
    coreLevel: mothership.coreLevel,
    harborLevel: mothership.harborLevel,
    shieldLevel: mothership.shieldLevel,
    defenseSupportLevel: mothership.defenseSupportLevel,
    blueprintResearchLevel: mothership.blueprintResearchLevel,
    location: { kind: "anchored", anchoragePlanetId: mothership.anchoragePlanetId },
    jumpCooldownEndsAt: mothership.jumpCooldownEndsAt?.toISOString() ?? null,
    harbor: {
      posture: "sheltered",
      capacityBerthPoints: mothershipCapacityForLevel(mothership.harborLevel),
      pendingTransition: null,
      fleets: fleetSnapshot
    },
    shield: visibilityShield(mothership, now),
    recoveryProtectionEndsAt: mothership.recoveryProtectionEndsAt
      && mothership.recoveryProtectionEndsAt.getTime() > now.getTime()
      ? mothership.recoveryProtectionEndsAt.toISOString()
      : null
  };
  return projectMothershipForSpy(visibilitySource, projectedTier);
}

export async function resolveEspionage(input: {
  db: Database;
  jobId: string;
  expectedLeaseUntil: Date;
  orderId: string;
  now: Date;
  afterDomainResolve?: (resolution: ReturnType<typeof resolveDomainEspionage>) => void;
  afterExperiencePrelock?: () => Promise<void>;
}): Promise<EspionageReport | null> {
  return input.db.orm.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(dueJobs)
      .where(eq(dueJobs.id, input.jobId))
      .for("update");
    if (!hasCurrentJobLease(job, input.expectedLeaseUntil, input.now)) return null;

    const [order] = await tx
      .select()
      .from(espionageOrders)
      .where(eq(espionageOrders.id, input.orderId))
      .for("update");
    if (!order) throw new Error(`Espionage order not found: ${input.orderId}`);
    if (order.status === "resolved") {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null }).where(eq(dueJobs.id, job.id));
      return null;
    }

    const { season: activeSeason } = await prelockCommanderExperience(tx, order.actorId);
    await input.afterExperiencePrelock?.();

    const [targetMothership] = await tx.select().from(motherships)
      .where(eq(motherships.anchoragePlanetId, order.targetPlanetId))
      .for("update", { noWait: true });

    const [target] = await tx.select().from(planets)
      .where(eq(planets.id, order.targetPlanetId))
      .for("update", { noWait: true });
    if (!target) throw new Error("Espionage target state is incomplete");
    const [economy] = await tx.select().from(planetEconomies)
      .where(eq(planetEconomies.planetId, order.targetPlanetId))
      .for("update");
    const [garrison] = await tx.select().from(planetGarrisons)
      .where(eq(planetGarrisons.planetId, order.targetPlanetId))
      .for("update");
    if (shieldIsEffectiveAt(targetMothership, input.now)) {
      const blockedReport = EspionageReportSchema.parse({
        id: randomUUID(),
        orderId: order.id,
        actorId: order.actorId,
        targetPlanetId: target.id,
        targetPlanetName: target.name,
        ruleVersion: order.ruleVersion,
        seed: order.seed,
        createdAt: input.now.toISOString(),
        intelResult: {},
        outcome: "shield_blocked"
      });
      await tx.insert(reports).values({
        id: blockedReport.id,
        category: "espionage",
        orderId: order.id,
        ruleVersion: order.ruleVersion,
        payload: blockedReport,
        createdAt: input.now
      });
      await tx.insert(reportParticipants).values({
        reportId: blockedReport.id,
        playerId: order.actorId
      });
      await tx.insert(outboxEvents).values({
        id: createGameEventId(),
        type: "report.created",
        entityId: blockedReport.id,
        eventVersion: "report-created-1",
        payload: { reportId: blockedReport.id }
      });
      await tx.update(espionageOrders).set({ status: "failed" })
        .where(eq(espionageOrders.id, order.id));
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      return blockedReport;
    }
    const [shipRows, structureRows, technologyRows, stationedFleets] = await Promise.all([
      tx.select().from(planetGarrisonShips)
        .where(eq(planetGarrisonShips.planetId, target.id)),
      tx.select().from(planetStructures)
        .where(eq(planetStructures.planetId, target.id))
        .orderBy(asc(planetStructures.slotIndex)),
      tx.select().from(planetTechnologies)
        .where(eq(planetTechnologies.planetId, target.id)),
      tx.select({ id: fleets.id,carrierModel:fleets.carrierModel }).from(fleets).where(and(
        eq(fleets.stationedPlanetId, target.id),
        eq(fleets.status, "idle")
      ))
    ]);
    const stationedShipRows = stationedFleets.length === 0
      ? []
      : await tx.select().from(fleetShips)
        .where(inArray(fleetShips.fleetId, stationedFleets.map((fleet) => fleet.id)));
    const targetShips: Record<string, number> = {};
    for (const ship of [...shipRows, ...stationedShipRows]) {
      targetShips[ship.shipModel] = (targetShips[ship.shipModel] ?? 0) + ship.count;
    }
    const buildingLevels: Record<string, number> = {};
    for (const structure of structureRows) {
      const key = Object.hasOwn(buildingLevels, structure.type)
        ? `${structure.type}:${structure.slotIndex}`
        : structure.type;
      buildingLevels[key] = structure.level;
    }
    const technologyLevels = Object.fromEntries(
      technologyRows.map((technology) => [technology.type, technology.level])
    );
    const modifiers = calculatePlanetStructureModifiers({
      structures: structureRows.map((structure) => ({
        type: structure.type as Parameters<typeof calculatePlanetStructureModifiers>[0]["structures"][number]["type"],
        level: structure.level
      })),
      technologies: technologyLevels
    });
    const targetSnapshot = {
      resources: {
        metal: economy?.inventoryMetal ?? 0,
        gas: economy?.inventoryGas ?? 0,
        crystal: economy?.inventoryCrystal ?? 0
      },
      troops: garrison?.troops ?? 0,
      carriers: (garrison?.carriers ?? 0) + stationedFleets.length,
      ships: targetShips,
      buildings: buildingLevels
    };
    const defenderScanLevel = Math.max(1, modifiers.scanLevel);
    const resolution = resolveDomainEspionage({
      ruleVersion: order.ruleVersion,
      seed: order.seed,
      droneCount: order.droneCount,
      attackerScanLevel: order.attackerScanLevel,
      distanceEfficiencyPpm: order.distanceEfficiencyPpm,
      defenderScanLevel,
      target: targetSnapshot
    });
    input.afterDomainResolve?.(resolution);
    const intelTier = Math.min(
      seasonXpRules.freshIntelligence.maximumTier,
      resolution.intelTier
    );
    const mothershipIntelTier = resolution.intelTier;
    const mothershipIntel = targetMothership && mothershipIntelTier !== 0
      ? await projectAnchoredMothershipForSpy(
          tx,
          targetMothership,
          input.now,
          mothershipIntelTier,
          resolution.categoryCapacities
        )
      : undefined;
    if (target.ownerId && intelTier > 0) {
      const repeatKey = `fresh-intelligence:${target.ownerId}:${target.id}`;
      const intelVersion = normalizedFingerprint({
        target: { playerId: target.ownerId, planetId: target.id },
        intelTier,
        intelResult: resolution.intelResult,
        mothershipIntel: mothershipIntel ?? null
      });
      const eventId = `espionage:${target.ownerId}:${target.id}:${intelVersion}`;
      const [existing] = await tx.select({ eventId: commanderXpEvents.eventId })
        .from(commanderXpEvents).where(and(
          eq(commanderXpEvents.playerId, order.actorId),
          eq(commanderXpEvents.eventId, eventId)
        ));
      if (!existing) {
        const [priorFresh] = await tx.select({ eventId: commanderXpEvents.eventId })
          .from(commanderXpEvents).where(and(
            eq(commanderXpEvents.playerId, order.actorId),
            eq(commanderXpEvents.seasonId, activeSeason.id),
            eq(commanderXpEvents.eventKind, "fresh-intelligence"),
            eq(commanderXpEvents.repeatKey, repeatKey)
          )).limit(1);
        await awardCommanderExperience(tx, {
          playerId: order.actorId,
          eventId,
          eventKind: "fresh-intelligence",
          repeatKey,
          baseXp: seasonXpRules.freshIntelligence.baseXp
            + seasonXpRules.freshIntelligence.tierXp * intelTier,
          bandBaseXp: seasonXpRules.freshIntelligence.repeatBandBaseXp,
          eligibleForCatchUp: !priorFresh,
          occurredAt: input.now,
          xpRuleVersion: seasonXpRules.ruleVersion
        });
      }
    }
    const [voidOwner]=target.ownerId?await tx.select({id:voidNpcPlayers.playerId}).from(voidNpcPlayers).where(eq(voidNpcPlayers.playerId,target.ownerId)):[];
    // Only reveal carrier-model counts when this intelligence category was exact.
    const carrierModels=typeof resolution.intelResult.carriers==="number"&&(garrison?.carriers??0)===0
      ? Object.fromEntries([...Map.groupBy(stationedFleets,fleet=>fleet.carrierModel)].map(([model,rows])=>[model,rows.length])):undefined;
    const attackerReport = EspionageReportSchema.parse({
      id: randomUUID(),
      orderId: order.id,
      actorId: order.actorId,
      targetPlanetId: target.id,
      targetPlanetName: target.name,
      ...(voidOwner?{targetNpcFaction:"void"}:{}),
      ...(carrierModels?{carrierModels}:{}),
      ruleVersion: order.ruleVersion,
      seed: order.seed,
      createdAt: input.now.toISOString(),
      intelResult: resolution.intelResult,
      mothership: mothershipIntel
    });
    await tx.insert(reports).values({
      id: attackerReport.id,
      category: "espionage",
      orderId: order.id,
      ruleVersion: order.ruleVersion,
      payload: attackerReport,
      createdAt: input.now
    });
    await tx.insert(reportParticipants).values({
      reportId: attackerReport.id,
      playerId: order.actorId
    });

    const createdReportIds = [attackerReport.id];
    if (target.ownerId && resolution.exposure !== "none") {
      const defenderEvent = DetectedSpyEventSchema.parse({
        id: randomUUID(),
        orderId: order.id,
        targetPlanetId: target.id,
        targetPlanetName: target.name,
        defenderId: target.ownerId,
        createdAt: input.now.toISOString(),
        exposure: resolution.exposure,
        intruderCommanderId: resolution.exposure === "attributed" ? order.actorId : null,
        leakSummary: resolution.leakSummary
      });
      await tx.insert(reports).values({
        id: defenderEvent.id,
        category: "detected-spy",
        orderId: order.id,
        ruleVersion: order.ruleVersion,
        payload: defenderEvent,
        createdAt: input.now
      });
      await tx.insert(reportParticipants).values({
        reportId: defenderEvent.id,
        playerId: target.ownerId
      });
      createdReportIds.push(defenderEvent.id);
    }

    await tx.insert(outboxEvents).values(createdReportIds.map((reportId) => ({
      id: createGameEventId(),
      type: "report.created",
      entityId: reportId,
      eventVersion: "report-created-1",
      payload: { reportId }
    })));
    await tx
      .update(espionageOrders)
      .set({ status: "resolved" })
      .where(eq(espionageOrders.id, order.id));
    await tx
      .update(dueJobs)
      .set({ status: "resolved", leaseUntil: null })
      .where(eq(dueJobs.id, job.id));
    return attackerReport;
  });
}
