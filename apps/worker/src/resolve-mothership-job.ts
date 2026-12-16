import { createGameEventId } from "@gofa/persistence";
import { randomUUID } from "node:crypto";
import { usesCombatOnlyCasualties } from "@gofa/content/battle-rules";
import { settleCarrierDestruction } from "./settle-carrier-destruction.js";
import { CARRIER_MODELS } from "@gofa/content/carrier-rules";
import { mothershipRules } from "@gofa/content/mothership-rules";
import { travelRules } from "@gofa/content/travel-rules";
import { BattleReportSchema, TravelPlanSchema, type BattlePhase, type TravelPlan } from "@gofa/contracts";
import { buildReturnTravelPlan } from "@gofa/domain";
import {
  battleEngagementPhases,
  battleEngagements,
  battleEngagementParticipants,
  coordinatedAttackEntries,
  coordinatedAttacks,
  completeHarborPostureTransition,
  dueJobs,
  originHasActiveShield,
  enqueueShieldVisitors,
  expireMothershipRecoveryProtection,
  fleetOrderLegs,
  fleetOrders,
  fleetOrderUnits,
  fleets,
  planetGarrisons,
  planetGarrisonShips,
  hasCurrentJobLease,
  motherships,
  outboxEvents,
  planets,
  reportParticipants,
  reports,
  retryMothershipEvacuation,
  type Database,
  type DatabaseTransaction,
  type DueJob
} from "@gofa/persistence";
import { and, asc, eq, inArray, sql } from "drizzle-orm";

const mothershipJobKinds = [
  "mothership_harbor_posture",
  "mothership_shield_activation",
  "mothership_shield_end",
  "mothership_evacuation_retry",
  "mothership_recovery_protection_end"
] as const;

export type MothershipJobKind = typeof mothershipJobKinds[number];

export function isMothershipJobKind(kind: string): kind is MothershipJobKind {
  return (mothershipJobKinds as readonly string[]).includes(kind);
}

async function resolveClaimedJobRecord(
  database: Database,
  claimedJob: DueJob,
  expectedLeaseUntil: Date,
  now: Date
): Promise<boolean> {
  return database.orm.transaction(async (tx) => {
    const [job] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, claimedJob.id))
      .for("update");
    if (!job
      || job.kind !== claimedJob.kind
      || job.entityId !== claimedJob.entityId
      || !hasCurrentJobLease(job, expectedLeaseUntil, now)) return false;
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(eq(dueJobs.id, job.id));
    return true;
  }, { isolationLevel: "read committed" });
}

function persistedTravelPlan(rows: Array<typeof fleetOrderLegs.$inferSelect>): TravelPlan {
  const legs = rows.map((leg) => ({
    mode: leg.mode,
    fromSystemId: leg.fromSystemId,
    toSystemId: leg.toSystemId,
    viaPlanetId: leg.viaPlanetId,
    durationMs: leg.durationMs,
    startProgress: leg.startProgressPpm / 1_000_000,
    endProgress: leg.endProgressPpm / 1_000_000
  }));
  return TravelPlanSchema.parse({
    strategy: legs.every((leg) => leg.mode === "local")
      ? "local"
      : legs.some((leg) => leg.mode === "cruise")
        ? "jump-then-cruise"
        : "alliance-jump",
    legs,
    totalDurationMs: legs.reduce((total, leg) => total + leg.durationMs, 0)
  });
}

export async function forceReturnAttack(
  tx: DatabaseTransaction,
  order: typeof fleetOrders.$inferSelect,
  now: Date
): Promise<string | null> {
  if (order.status === "recalled" || order.status === "resolved" || order.status === "failed") {
    return null;
  }
  const [existing] = await tx.select().from(fleetOrders)
    .where(eq(fleetOrders.idempotencyKey, `shield-forced-return:${order.id}`));
  if (existing) return existing.id;
  const [fleet, origin, legRows, unitRows] = await Promise.all([
    tx.select().from(fleets).where(eq(fleets.id, order.fleetId)).for("update")
      .then((rows) => rows[0]),
    order.originPlanetId
      ? tx.select().from(planets).where(eq(planets.id, order.originPlanetId)).for("update")
        .then((rows) => rows[0])
      : Promise.resolve(undefined),
    tx.select().from(fleetOrderLegs).where(eq(fleetOrderLegs.orderId, order.id))
      .orderBy(asc(fleetOrderLegs.sequence)),
    tx.select().from(fleetOrderUnits).where(eq(fleetOrderUnits.orderId, order.id))
  ]);
  if (!fleet) throw new Error(`Shielded attack fleet is missing: ${order.fleetId}`);
  if (fleet.status === "destroyed") return null;
  if (!origin) throw new Error(`Shielded attack has no return origin: ${order.id}`);
  const outboundPlan = persistedTravelPlan(legRows);
  const elapsedMs = Math.min(
    outboundPlan.totalDurationMs,
    Math.max(0, now.getTime() - order.submittedAt.getTime())
  );
  let returnPlan = buildReturnTravelPlan(
    outboundPlan,
    elapsedMs,
    travelRules.jumpSpeedMultiplier,
    mothershipRules.forcedReturnSpeedMultiplier
  );
  if(!returnPlan && await originHasActiveShield(tx,origin.id,now)){
    returnPlan=TravelPlanSchema.parse({strategy:"local",legs:[{mode:"local",fromSystemId:origin.systemId,toSystemId:origin.systemId,viaPlanetId:null,durationMs:1000,startProgress:0,endProgress:1}],totalDurationMs:1000});
  }
  const returnId = randomUUID();
  const dueAt = new Date(now.getTime() + (returnPlan?.totalDurationMs ?? 0));
  await tx.update(fleetOrders).set({ status: "recalled" })
    .where(eq(fleetOrders.id, order.id));
  await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
    .where(eq(dueJobs.entityId, order.id));
  await tx.insert(fleetOrders).values({
    id: returnId,
    fleetId: order.fleetId,
    actorId: order.actorId,
    kind: "return",
    originPlanetId: order.targetPlanetId,
    targetPlanetId: origin.id,
    submittedAt: now,
    dueAt,
    status: returnPlan ? "scheduled" : "resolved",
    idempotencyKey: `shield-forced-return:${order.id}`,
    battleRuleVersion: order.battleRuleVersion,
    travelRuleVersion: order.travelRuleVersion,
    seed: returnId
  });
  if (returnPlan) {
    await tx.insert(fleetOrderLegs).values(returnPlan.legs.map((leg, sequence) => ({
      orderId: returnId,
      sequence,
      mode: leg.mode,
      fromSystemId: leg.fromSystemId,
      toSystemId: leg.toSystemId,
      viaPlanetId: leg.viaPlanetId,
      durationMs: leg.durationMs,
      startProgressPpm: Math.round(leg.startProgress * 1_000_000),
      endProgressPpm: Math.round(leg.endProgress * 1_000_000)
    })));
  }
  if (unitRows.length > 0) {
    await tx.insert(fleetOrderUnits).values(unitRows.map((unit) => ({
      orderId: returnId,
      unitType: unit.unitType,
      count: unit.count
    })));
  }
  await tx.insert(dueJobs).values({
    id: randomUUID(),
    kind: "return",
    entityId: returnId,
    dueAt,
    status: returnPlan ? "scheduled" : "resolved"
  });
  await tx.update(fleets).set(returnPlan
    ? {
        status: "traveling",
        stationedPlanetId: null,
        currentTargetId: origin.id,
        dueAt
      }
    : {
        status: "idle",
        systemId: origin.systemId,
        stationedPlanetId: origin.id,
        currentTargetId: null,
        dueAt: null
      })
    .where(eq(fleets.id, fleet.id));
  await tx.insert(outboxEvents).values({
    id: createGameEventId(),
    type: "fleet.changed",
    entityId: fleet.id,
    eventVersion: "fleet-changed-1",
    payload: { fleetId: fleet.id }
  });
  return returnId;
}

function addLosses(
  after: Record<string, number>,
  phases: readonly BattlePhase[],
  side: "attackerLosses" | "defenderLosses"
): Record<string, number> {
  const before = { ...after };
  for (const phase of phases) {
    for (const [unit, count] of Object.entries(phase[side])) {
      if (unit !== "troops") before[unit] = (before[unit] ?? 0) + count;
    }
  }
  return before;
}

function troopLosses(phases: readonly BattlePhase[], side: "attackerLosses" | "defenderLosses") {
  return phases.reduce((total, phase) => total + (phase[side].troops ?? 0), 0);
}

export async function interruptEngagement(
  tx: DatabaseTransaction,
  engagement: typeof battleEngagements.$inferSelect,
  target: typeof planets.$inferSelect,
  now: Date
): Promise<void> {
  const phaseRows = await tx.select().from(battleEngagementPhases)
    .where(eq(battleEngagementPhases.engagementId, engagement.id))
    .orderBy(asc(battleEngagementPhases.sequence));
  const phases = phaseRows.map((row) => ({
    phase: row.phase,
    attackerLosses: row.attackerLosses,
    defenderLosses: row.defenderLosses,
    outcome: row.outcome
  }) as BattlePhase);
  const [existingReport] = await tx.select().from(reports)
    .where(and(eq(reports.category, "battle"), eq(reports.orderId, engagement.orderId)))
    .for("update");
  if (!existingReport) {
    const engagementParticipants = await tx.select().from(battleEngagementParticipants)
      .where(eq(battleEngagementParticipants.engagementId, engagement.id))
      .orderBy(asc(battleEngagementParticipants.participantId));
    const participantFleetRows = engagementParticipants.length === 0
      ? []
      : await tx.select({ id: fleets.id, carrierModel: fleets.carrierModel }).from(fleets)
          .where(inArray(fleets.id, engagementParticipants.map((participant) => participant.fleetId)));
    const carrierModelByFleetId = new Map(participantFleetRows.flatMap((fleet) => {
      const model = CARRIER_MODELS.find((candidate) => candidate === fleet.carrierModel);
      return model ? [[fleet.id, model] as const] : [];
    }));
    const aggregateAfter = (side: string) => {
      const ships: Record<string, number> = {};
      for (const participant of engagementParticipants.filter(p => p.side === side)) {
        for (const [model, count] of Object.entries(participant.shipsAfter)) ships[model] = (ships[model] ?? 0) + count;
      }
      return ships;
    };
    const combatOnly = usesCombatOnlyCasualties(engagement.ruleVersion);
    const attackerAfter = combatOnly ? aggregateAfter("attacker") : engagement.attackerShips;
    const defenderAfter = combatOnly ? aggregateAfter("defender") : engagement.defenderShips;
    const [garrison] = combatOnly ? await tx.select().from(planetGarrisons).where(eq(planetGarrisons.planetId, target.id)) : [];
    if (combatOnly) {
      for (const ship of await tx.select().from(planetGarrisonShips).where(eq(planetGarrisonShips.planetId, target.id))) {
        if (!ship.shipModel.startsWith("freighter")) defenderAfter[ship.shipModel] = (defenderAfter[ship.shipModel] ?? 0) + ship.count;
      }
    }
    const report = BattleReportSchema.parse({
      id: randomUUID(),
      orderId: engagement.orderId,
      attackerId: engagement.attackerId,
      defenderId: engagement.defenderId,
      targetPlanetId: target.id,
      targetPlanetName: target.name,
      ruleVersion: engagement.ruleVersion,
      seed: engagement.seed,
      createdAt: now.toISOString(),
      attackerBefore: addLosses(engagement.attackerShips, phases, "attackerLosses"),
      attackerAfter,
      defenderBefore: addLosses(engagement.defenderShips, phases, "defenderLosses"),
      defenderAfter,
      groundAttackBefore: engagement.groundAttack + troopLosses(phases, "attackerLosses"),
      groundAttackAfter: combatOnly ? engagementParticipants.filter(p => p.side === "attacker").reduce((n, p) => n + p.troopsAfter, 0) : engagement.groundAttack,
      groundDefenseBefore: engagement.groundDefense + troopLosses(phases, "defenderLosses"),
      groundDefenseAfter: combatOnly ? (garrison?.troops ?? 0) + engagementParticipants.filter(p => p.side === "defender").reduce((n, p) => n + p.troopsAfter, 0) : engagement.groundDefense,
      spaceWinner: phases.find((phase) => phase.phase === "ship")?.outcome ?? null,
      phases,
      participants: engagementParticipants.map((participant) => ({
        fleetId: participant.fleetId,
        playerId: participant.playerId,
        side: participant.side as "attacker" | "defender",
        shipsBefore: participant.shipsBefore,
        shipsAfter: participant.shipsAfter,
        troopsBefore: participant.troopsBefore,
        troopsAfter: participant.troopsAfter,
        effectiveOutput: participant.effectiveOutput,
        ...(carrierModelByFleetId.has(participant.fleetId)
          ? { carrierModel: carrierModelByFleetId.get(participant.fleetId) }
          : {}),
        carrierDestroyed: participant.terminalAction === "destroyed",
        terminalAction: participant.terminalAction as "stationed" | "returning" | "destroyed" | "spent" | "rejected" | null
      })),
      occupied: false,
      termination: "shield_interrupted"
    });
    await tx.insert(reports).values({
      id: report.id,
      category: "battle",
      orderId: engagement.orderId,
      ruleVersion: engagement.ruleVersion,
      payload: report,
      createdAt: now
    });
    const participants = [...new Set([
      engagement.attackerId,
      engagement.defenderId,
      ...engagementParticipants.map((participant) => participant.playerId)
    ].filter((id): id is string => id !== null))];
    await tx.insert(reportParticipants).values(
      participants.map((playerId) => ({ reportId: report.id, playerId }))
    );
    await tx.insert(outboxEvents).values({
      id: createGameEventId(),
      type: "report.created",
      entityId: report.id,
      eventVersion: "report-created-1",
      payload: { reportId: report.id }
    });
  }
  const participantOrderIds = (await tx.select({ orderId: battleEngagementParticipants.orderId })
    .from(battleEngagementParticipants)
    .where(and(
      eq(battleEngagementParticipants.engagementId, engagement.id),
      sql`${battleEngagementParticipants.orderId} is not null`
    )))
    .map((participant) => participant.orderId)
    .filter((orderId): orderId is string => orderId !== null);
  const coordinatedEntries = participantOrderIds.length === 0
    ? []
    : await tx.select().from(coordinatedAttackEntries)
      .where(inArray(coordinatedAttackEntries.orderId, participantOrderIds));
  for (const entry of coordinatedEntries) {
    await tx.update(coordinatedAttackEntries).set({
      status: "completed",
      version: sql`${coordinatedAttackEntries.version} + 1`
    }).where(eq(coordinatedAttackEntries.id, entry.id));
    const remaining = await tx.select({ id: coordinatedAttackEntries.id })
      .from(coordinatedAttackEntries)
      .where(and(
        eq(coordinatedAttackEntries.attackId, entry.attackId),
        inArray(coordinatedAttackEntries.status, ["joined", "locked", "resolving"])
      ));
    if (remaining.length === 0) {
      await tx.update(coordinatedAttacks).set({
        status: "completed",
        version: sql`${coordinatedAttacks.version} + 1`
      }).where(and(
        eq(coordinatedAttacks.id, entry.attackId),
        inArray(coordinatedAttacks.status, ["scheduled", "locked", "resolving"])
      ));
    }
  }
  await tx.update(battleEngagements).set({
    status: "interrupted",
    nextPhaseAt: null,
    resolvedAt: now,
    version: sql`${battleEngagements.version} + 1`
  }).where(eq(battleEngagements.id, engagement.id));
  await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
    .where(and(eq(dueJobs.kind, "battle_phase"), eq(dueJobs.entityId, engagement.id)));
}

async function resolveShieldJob(input: {
  db: Database;
  jobId: string;
  ownerId: string;
  now: Date;
  expectedLeaseUntil: Date;
  kind: "mothership_shield_activation" | "mothership_shield_end";
}): Promise<boolean> {
  return input.db.orm.transaction(async (tx) => {
    const [job] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.jobId))
      .for("update");
    if (!job
      || job.kind !== input.kind
      || job.entityId !== input.ownerId
      || !hasCurrentJobLease(job, input.expectedLeaseUntil, input.now)) return false;
    const [mothership] = await tx.select().from(motherships)
      .where(eq(motherships.ownerId, input.ownerId))
      .for("update");
    if (!mothership) {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      return false;
    }

    if (input.kind === "mothership_shield_activation") {
      const activationIsCurrent = mothership.shieldState === "preparing"
        && mothership.shieldActivatesAt !== null
        && mothership.shieldActivatesAt.getTime() <= input.now.getTime()
        && mothership.state === "anchored"
        && mothership.anchoragePlanetId !== null;
      if (!activationIsCurrent) {
        await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
          .where(eq(dueJobs.id, job.id));
        return false;
      }
      const [anchorage] = await tx.select().from(planets)
        .where(eq(planets.id, mothership.anchoragePlanetId!))
        .for("update");
      if (anchorage?.ownerId !== mothership.ownerId) {
        await tx.update(motherships).set({
          shieldState: "inactive",
          shieldActivatesAt: null,
          shieldEndsAt: null,
          shieldCooldownEndsAt: null,
          stateVersion: sql`${motherships.stateVersion} + 1`
        }).where(eq(motherships.ownerId, mothership.ownerId));
        await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
          .where(eq(dueJobs.id, job.id));
        return true;
      }

      const activationAt = mothership.shieldActivatesAt!;
      const endsAt = new Date(activationAt.getTime() + mothershipRules.shieldMaximumActiveMs);
      const existingJobs = await tx.select().from(dueJobs)
        .where(and(
          eq(dueJobs.entityId, mothership.ownerId),
          inArray(dueJobs.kind, ["mothership_shield_activation", "mothership_shield_end"])
        ))
        .for("update");
      if (endsAt.getTime() <= input.now.getTime()) {
        const cooldownEndsAt = new Date(endsAt.getTime() + mothershipRules.shieldCooldownMs);
        await tx.update(motherships).set({
          shieldState: "inactive",
          shieldActivatesAt: null,
          shieldEndsAt: null,
          shieldCooldownEndsAt: cooldownEndsAt,
          stateVersion: sql`${motherships.stateVersion} + 1`
        }).where(eq(motherships.ownerId, mothership.ownerId));
        await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
          .where(inArray(dueJobs.id, existingJobs.map((candidate) => candidate.id)));
        await tx.insert(outboxEvents).values({
          id: createGameEventId(),
          type: "mothership.changed",
          entityId: mothership.ownerId,
          eventVersion: "mothership-changed-1",
          payload: { ownerId: mothership.ownerId }
        });
        return true;
      }

      const activeEngagements = await tx.select().from(battleEngagements)
        .where(and(
          eq(battleEngagements.targetPlanetId, anchorage.id),
          eq(battleEngagements.status, "active")
        ))
        .orderBy(asc(battleEngagements.createdAt), asc(battleEngagements.id))
        .for("update");
      const hostileOrders = await tx.select().from(fleetOrders)
        .where(and(
          eq(fleetOrders.kind, "attack"),
          eq(fleetOrders.targetPlanetId, anchorage.id),
          inArray(fleetOrders.status, ["scheduled", "resolving"])
        ))
        .orderBy(asc(fleetOrders.submittedAt), asc(fleetOrders.id))
        .for("update");
      for (const engagement of activeEngagements) {
        if (usesCombatOnlyCasualties(engagement.ruleVersion)) {
          const [shipPhase] = await tx.select().from(battleEngagementPhases).where(and(
            eq(battleEngagementPhases.engagementId, engagement.id), eq(battleEngagementPhases.phase, "ship")
          ));
          await settleCarrierDestruction(tx, {
            engagementId: engagement.id, seed: engagement.seed, ruleVersion: engagement.ruleVersion,
            spaceWinner: shipPhase?.outcome === "attacker" || shipPhase?.outcome === "defender" ? shipPhase.outcome : null
          });
        }
        const participants = await tx.select().from(battleEngagementParticipants)
          .where(and(
            eq(battleEngagementParticipants.engagementId, engagement.id),
            eq(battleEngagementParticipants.side, "attacker"),
            sql`${battleEngagementParticipants.terminalAction} is null`
          ))
          .for("update");
        for (const participant of participants) {
          if (!participant.orderId) continue;
          const [order] = await tx.select().from(fleetOrders)
            .where(eq(fleetOrders.id, participant.orderId))
            .for("update");
          if (order) await forceReturnAttack(tx, order, input.now);
          await tx.update(battleEngagementParticipants).set({ terminalAction: "returning" })
            .where(eq(battleEngagementParticipants.participantId, participant.participantId));
        }
        await interruptEngagement(tx, engagement, anchorage, input.now);
      }
      for (const hostileOrder of hostileOrders) {
        await forceReturnAttack(tx, hostileOrder, input.now);
      }

      // Persist eviction without waiting for fleet locks while holding planet.
      // The retreat sweep retains this intent across combat and worker restarts.
      await enqueueShieldVisitors(tx,anchorage.id,mothership.ownerId,input.now);

      await tx.update(motherships).set({
        shieldState: "active",
        shieldActivatesAt: null,
        shieldEndsAt: endsAt,
        shieldCooldownEndsAt: null,
        stateVersion: sql`${motherships.stateVersion} + 1`
      }).where(eq(motherships.ownerId, mothership.ownerId));
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      const existingEnd = existingJobs.find((candidate) => candidate.kind === "mothership_shield_end");
      if (existingEnd) {
        await tx.update(dueJobs).set({
          status: "scheduled",
          dueAt: endsAt,
          retryAfter: null,
          attempts: 0,
          leaseUntil: null
        }).where(eq(dueJobs.id, existingEnd.id));
      } else {
        await tx.insert(dueJobs).values({
          id: randomUUID(),
          kind: "mothership_shield_end",
          entityId: mothership.ownerId,
          dueAt: endsAt,
          status: "scheduled"
        });
      }
      await tx.insert(outboxEvents).values({
        id: createGameEventId(),
        type: "mothership.changed",
        entityId: mothership.ownerId,
        eventVersion: "mothership-changed-1",
        payload: { ownerId: mothership.ownerId }
      });
      return true;
    }

    const endingIsCurrent = mothership.shieldState === "active"
      && mothership.shieldEndsAt !== null
      && mothership.shieldEndsAt.getTime() <= input.now.getTime();
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(eq(dueJobs.id, job.id));
    if (!endingIsCurrent) return false;
    const cooldownEndsAt = new Date(
      mothership.shieldEndsAt!.getTime() + mothershipRules.shieldCooldownMs
    );
    await tx.update(motherships).set({
      shieldState: "inactive",
      shieldEndsAt: null,
      shieldCooldownEndsAt: cooldownEndsAt,
      stateVersion: sql`${motherships.stateVersion} + 1`
    }).where(eq(motherships.ownerId, mothership.ownerId));
    await tx.insert(outboxEvents).values({
      id: createGameEventId(),
      type: "mothership.changed",
      entityId: mothership.ownerId,
      eventVersion: "mothership-changed-1",
      payload: { ownerId: mothership.ownerId }
    });
    return true;
  }, { isolationLevel: "read committed" });
}

export async function resolveMothershipJob(input: {
  db: Database;
  job: DueJob;
  now: Date;
}): Promise<boolean> {
  if (!isMothershipJobKind(input.job.kind)) {
    throw new Error(`Not a mothership due job: ${input.job.kind}`);
  }
  const expectedLeaseUntil = input.job.leaseUntil;
  if (!expectedLeaseUntil) return false;
  if (input.job.kind === "mothership_harbor_posture") {
    return (await completeHarborPostureTransition(input.db, {
      ownerId: input.job.entityId,
      dueJobId: input.job.id,
      expectedLeaseUntil,
      now: input.now
    })) !== null;
  }
  if (input.job.kind === "mothership_shield_activation"
    || input.job.kind === "mothership_shield_end") {
    return resolveShieldJob({
      db: input.db,
      jobId: input.job.id,
      ownerId: input.job.entityId,
      expectedLeaseUntil,
      now: input.now,
      kind: input.job.kind
    });
  }
  if (input.job.kind === "mothership_recovery_protection_end") {
    const changed = await expireMothershipRecoveryProtection(input.db, {
      ownerId: input.job.entityId,
      dueJobId: input.job.id,
      expectedLeaseUntil,
      now: input.now
    });
    return changed;
  }

  const [mothership] = await input.db.orm.select().from(motherships)
    .where(eq(motherships.ownerId, input.job.entityId));
  if (!mothership?.evacuationEventId
    || (mothership.state !== "evacuation_wait" && mothership.state !== "evacuating")) {
    await resolveClaimedJobRecord(input.db, input.job, expectedLeaseUntil, input.now);
    return false;
  }
  const result = await retryMothershipEvacuation(input.db, {
    ownerId: mothership.ownerId,
    eventId: mothership.evacuationEventId,
    dueJobId: input.job.id,
    expectedLeaseUntil,
    now: input.now,
    seed: `${mothership.evacuationEventId}:retry:${input.job.attempts}`
  });
  return result !== null && !result.replayed;
}
