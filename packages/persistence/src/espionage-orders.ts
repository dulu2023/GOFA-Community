import { randomUUID } from "node:crypto";
import { originHasActiveShield } from "./dispatch-shield.js";
import { currentEspionageRules } from "@gofa/content/espionage-rules";
import {
  EspionageOrderSchema,
  EspionageSourceSnapshotSchema,
  type EspionageOrder,
  type EspionageOrderRequest,
  type EspionageSourceSnapshot
} from "@gofa/contracts";
import {
  calculateEspionageArrayEfficiencyPpm,
  calculateEspionageDistanceEfficiency,
  isMothershipShieldEffectiveAt
} from "@gofa/domain";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import {
  dueJobs,
  espionageOrders,
  motherships,
  planetGarrisons,
  planetStructures,
  planets,
  processedCommands,
  systems
} from "./schema.js";
import {
  endRecoveryProtectionForHostileCommand,
  isRecoveryProtectedTarget,
  lockMothershipsForHostileCommand
} from "./mothership-recovery.js";

export class EspionageCommandError extends Error {
  public constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "EspionageCommandError";
  }
}

function shieldIsEffectiveAt(
  mothership: typeof motherships.$inferSelect | null | undefined,
  now: Date
): boolean {
  return mothership != null && isMothershipShieldEffectiveAt({
    state: mothership.shieldState as "inactive" | "preparing" | "active",
    activatesAtMs: mothership.shieldActivatesAt?.getTime() ?? null,
    endsAtMs: mothership.shieldEndsAt?.getTime() ?? null
  }, now.getTime());
}

function effectiveDistance(
  source: { systemId: string; x: number; y: number },
  target: { systemId: string; x: number; y: number }
): number {
  if (source.systemId === target.systemId) return 0;
  return Math.round(Math.hypot(target.x - source.x, target.y - source.y));
}

export async function listEspionageSources(
  database: Database,
  actorId: string,
  targetPlanetId: string
): Promise<EspionageSourceSnapshot> {
  const [target] = await database.orm
    .select({
      systemId: planets.systemId,
      x: systems.x,
      y: systems.y
    })
    .from(planets)
    .innerJoin(systems, eq(systems.id, planets.systemId))
    .where(eq(planets.id, targetPlanetId));
  if (!target) throw new EspionageCommandError(404, "TARGET_NOT_FOUND", "Target not found");

  const rows = await database.orm
    .select({
      sourcePlanetId: planets.id,
      sourcePlanetName: planets.name,
      sourceSystemId: systems.id,
      sourceSystemName: systems.name,
      sourceSystemX: systems.x,
      sourceSystemY: systems.y,
      scanLevel: planetStructures.level,
      availableDrones: planetGarrisons.spyDrones
    })
    .from(planets)
    .innerJoin(systems, eq(systems.id, planets.systemId))
    .innerJoin(planetStructures, and(
      eq(planetStructures.planetId, planets.id),
      eq(planetStructures.type, "scanningArray")
    ))
    .innerJoin(planetGarrisons, eq(planetGarrisons.planetId, planets.id))
    .where(and(eq(planets.ownerId, actorId), gt(planetGarrisons.spyDrones, 0)));
  const scannerByPlanet = new Map<string, typeof rows[number]>();
  for (const row of rows) {
    const current = scannerByPlanet.get(row.sourcePlanetId);
    if (!current || row.scanLevel > current.scanLevel) scannerByPlanet.set(row.sourcePlanetId, row);
  }

  const sources = [...scannerByPlanet.values()].map((row) => {
    const distance = effectiveDistance({
      systemId: row.sourceSystemId,
      x: row.sourceSystemX,
      y: row.sourceSystemY
    }, target);
    return {
      sourcePlanetId: row.sourcePlanetId,
      sourcePlanetName: row.sourcePlanetName,
      sourceSystemId: row.sourceSystemId,
      sourceSystemName: row.sourceSystemName,
      scanLevel: row.scanLevel,
      availableDrones: row.availableDrones,
      effectiveDistance: distance,
      distanceEfficiencyPpm: calculateEspionageDistanceEfficiency(distance),
      maxDispatchDrones: row.availableDrones
    };
  }).sort((left, right) => {
    const strength = calculateEspionageArrayEfficiencyPpm(right)
      - calculateEspionageArrayEfficiencyPpm(left);
    if (strength !== 0) return strength;
    if (left.effectiveDistance !== right.effectiveDistance) {
      return left.effectiveDistance - right.effectiveDistance;
    }
    return left.sourcePlanetId.localeCompare(right.sourcePlanetId);
  });

  return EspionageSourceSnapshotSchema.parse({
    version: "espionage-source-1",
    sources,
    recommendedSourcePlanetId: sources[0]?.sourcePlanetId ?? null
  });
}

export async function createEspionageOrder(
  database: Database,
  input: {
    actorId: string;
    request: EspionageOrderRequest;
    submittedAt: Date;
    travelDurationMs: number;
  }
): Promise<{ order: EspionageOrder; replayed: boolean }> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.request.idempotencyKey}, 0))`);

    const [processed] = await tx
      .select()
      .from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.request.idempotencyKey));
    if (processed) {
      if (processed.actorId !== input.actorId) {
        throw new EspionageCommandError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "Idempotency key is already in use"
        );
      }
      const replay = EspionageOrderSchema.parse(processed.response);
      if (replay.targetPlanetId !== input.request.targetPlanetId
        || replay.sourcePlanetId !== input.request.sourcePlanetId
        || replay.droneCount !== input.request.droneCount) {
        throw new EspionageCommandError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "Idempotency key is already in use"
        );
      }
      return { order: replay, replayed: true };
    }

    const lockedMotherships = await lockMothershipsForHostileCommand(tx, {
      actorId: input.actorId,
      targetPlanetId: input.request.targetPlanetId
    });
    const actorMothership = lockedMotherships.actor;
    const targetMothership = lockedMotherships.target;
    const lockedPlanets = await tx.select().from(planets)
      .where(inArray(planets.id, [...new Set([
        input.request.sourcePlanetId,
        input.request.targetPlanetId
      ])]))
      .orderBy(asc(planets.systemId), asc(planets.id))
      .for("no key update");
    const target = lockedPlanets.find((planet) => planet.id === input.request.targetPlanetId);
    if (!target) throw new EspionageCommandError(404, "TARGET_NOT_FOUND", "Target not found");
    if (target.ownerId === input.actorId) {
      throw new EspionageCommandError(409, "TARGET_CHANGED", "Target ownership changed");
    }
    if (shieldIsEffectiveAt(targetMothership, input.submittedAt)) {
      throw new EspionageCommandError(409, "TARGET_SHIELDED", "Target is protected by an active shield");
    }
    if (await isRecoveryProtectedTarget(tx, target.id, input.submittedAt)) {
      throw new EspionageCommandError(409, "TARGET_PROTECTED", "Target is under recovery protection");
    }

    const source = lockedPlanets.find((planet) => planet.id === input.request.sourcePlanetId);
    if (!source) {
      throw new EspionageCommandError(404, "SOURCE_NOT_FOUND", "Espionage source not found");
    }
    if (source.ownerId !== input.actorId) {
      throw new EspionageCommandError(403, "SOURCE_NOT_OWNED", "Espionage source is not owned");
    }
    if (await originHasActiveShield(tx, source.id, input.submittedAt)) {
      throw new EspionageCommandError(409, "SHIELD_RESTRICTED", "出发星球的母舰护盾已开启，暂时无法派遣");
    }
    const scanners = await tx.select().from(planetStructures).where(and(
      eq(planetStructures.planetId, source.id),
      eq(planetStructures.type, "scanningArray")
    )).for("update");
    const scannerLevel = scanners.reduce((maximum, scanner) => Math.max(maximum, scanner.level), 0);
    if (scannerLevel === 0) {
      throw new EspionageCommandError(409, "SOURCE_SCANNER_REQUIRED", "Scanning array is required");
    }
    const [garrison] = await tx.select().from(planetGarrisons)
      .where(eq(planetGarrisons.planetId, source.id))
      .for("update");
    const maximumDispatch = garrison?.spyDrones ?? 0;
    if (input.request.droneCount > maximumDispatch) {
      throw new EspionageCommandError(
        409,
        "INSUFFICIENT_SPY_DRONES",
        "Selected source has insufficient spy drones"
      );
    }

    const [[sourceSystem], [targetSystem]] = await Promise.all([
      tx.select().from(systems).where(eq(systems.id, source.systemId)),
      tx.select().from(systems).where(eq(systems.id, target.systemId))
    ]);
    if (!sourceSystem || !targetSystem) {
      throw new Error("Espionage route system state is incomplete");
    }
    const distance = effectiveDistance({
      systemId: sourceSystem.id,
      x: sourceSystem.x,
      y: sourceSystem.y
    }, {
      systemId: targetSystem.id,
      x: targetSystem.x,
      y: targetSystem.y
    });
    const distanceEfficiencyPpm = calculateEspionageDistanceEfficiency(distance);

    const orderId = randomUUID();
    const dueAt = new Date(input.submittedAt.getTime() + input.travelDurationMs);
    const order = EspionageOrderSchema.parse({
      id: orderId,
      actorId: input.actorId,
      kind: "spy",
      sourcePlanetId: source.id,
      targetPlanetId: target.id,
      droneCount: input.request.droneCount,
      attackerScanLevel: scannerLevel,
      distanceEfficiencyPpm,
      submittedAt: input.submittedAt.toISOString(),
      dueAt: dueAt.toISOString(),
      status: "scheduled",
      idempotencyKey: input.request.idempotencyKey
    });

    await endRecoveryProtectionForHostileCommand(tx, {
      mothership: actorMothership,
      originPlanetId: source.id,
      actorId: input.actorId,
      now: input.submittedAt
    });

    await tx.update(planetGarrisons).set({
      spyDrones: sql`${planetGarrisons.spyDrones} - ${input.request.droneCount}`
    }).where(eq(planetGarrisons.planetId, source.id));

    await tx.insert(espionageOrders).values({
      ...order,
      submittedAt: input.submittedAt,
      dueAt,
      ruleVersion: currentEspionageRules.ruleVersion,
      seed: orderId
    });
    await tx.insert(dueJobs).values({
      id: randomUUID(),
      kind: "espionage",
      entityId: orderId,
      dueAt,
      status: "scheduled"
    });
    await tx.insert(processedCommands).values({
      idempotencyKey: input.request.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "espionage-order-1",
      response: order
    });
    return { order, replayed: false };
  });
}
