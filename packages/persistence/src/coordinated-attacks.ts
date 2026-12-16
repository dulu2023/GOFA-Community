import { randomUUID } from "node:crypto";
import { originHasActiveShield } from "./dispatch-shield.js";
import {assertAttackWindowOpen} from './battle-windows.js';
import {lockAllianceGovernanceShared} from './alliance-lock.js';
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { CoordinatedAttack } from "@gofa/contracts";
import { currentBattleRules } from "@gofa/content/battle-rules";
import { travelRules } from "@gofa/content/travel-rules";
import { isFreighterModel, isMothershipShieldEffectiveAt } from "@gofa/domain";
import type { Database } from "./db.js";
import { hasCurrentJobLease } from "./due-jobs.js";
import { FleetCommandError } from "./fleet-command-error.js";
import { assertFleetOrderTargetAllowed, isSameAllianceOwner, lockFleetCommand, lockFleetDispatchAuthorization, planFleetTravelInTransaction } from "./fleet-travel.js";
import { scheduleAutomaticFleetReturn } from "./fleet-auto-return.js";
import { isRecoveryProtectedTarget } from "./mothership-recovery.js";
import { coordinatedAttackEntries, coordinatedAttackInvites, coordinatedAttacks, dueJobs, fleetOrderLegs, fleetOrderUnits, fleetOrders, fleetShips, fleets, motherships, planets } from "./schema.js";

export const coordinatedAttackStatus = ["scheduled", "locked", "resolving", "completed", "cancelled"] as const;
export const COORDINATED_ATTACK_RULE_VERSION = "coordinated-attack-1";
const MIN_LEAD_MS = 10 * 60 * 1000;

export function assertCoordinatedCombatTime(combatAt: Date, now: Date): void {
  if (combatAt.getTime() < now.getTime() + MIN_LEAD_MS) {
    throw new FleetCommandError(409, "COORDINATED_ATTACK_TOO_EARLY", "Combat time must be at least 10 minutes in the future", {
      combatAt: combatAt.toISOString(), minimumCombatAt: new Date(now.getTime() + MIN_LEAD_MS).toISOString()
    });
  }
}

type Tx = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];
type AttackRow = typeof coordinatedAttacks.$inferSelect;

async function readAttack(tx: Tx, id: string): Promise<AttackRow> {
  const [attack] = await tx.select().from(coordinatedAttacks).where(eq(coordinatedAttacks.id, id));
  if (!attack) throw new FleetCommandError(404, "COORDINATED_ATTACK_NOT_FOUND", "Coordinated attack not found");
  return attack;
}

async function snapshot(tx: Tx, attack: AttackRow): Promise<CoordinatedAttack> {
  const entries = await tx.select().from(coordinatedAttackEntries)
    .where(eq(coordinatedAttackEntries.attackId, attack.id)).orderBy(asc(coordinatedAttackEntries.createdAt), asc(coordinatedAttackEntries.id));
  return {
    id: attack.id, creatorId: attack.creatorId, targetPlanetId: attack.targetPlanetId,
    combatAt: attack.combatAt.toISOString(), status: attack.status as CoordinatedAttack["status"], version: attack.version,
    entries: entries.map((entry) => ({
      id: entry.id, attackId: entry.attackId, playerId: entry.playerId, fleetId: entry.fleetId, orderId: entry.orderId,
      shortestEtaAt: entry.shortestEtaAt.toISOString(), synchronizedEtaAt: entry.synchronizedEtaAt.toISOString(), status: entry.status as CoordinatedAttack["entries"][number]["status"]
    }))
  };
}

export async function listCoordinatedAttack(database: Database, input: { actorId: string; attackId: string }): Promise<CoordinatedAttack> {
  return database.orm.transaction(async (tx) => {
    const attack = await readAttack(tx, input.attackId);
    const invited = attack.creatorId === input.actorId || (await tx.select().from(coordinatedAttackInvites)
      .where(and(eq(coordinatedAttackInvites.attackId, attack.id), eq(coordinatedAttackInvites.inviteePlayerId, input.actorId), inArray(coordinatedAttackInvites.status, ["pending", "accepted"]))))[0];
    const entry = (await tx.select().from(coordinatedAttackEntries).where(and(eq(coordinatedAttackEntries.attackId, attack.id), eq(coordinatedAttackEntries.playerId, input.actorId))))[0];
    if (!invited && !entry) throw new FleetCommandError(403, "COORDINATED_ATTACK_NOT_ALLOWED", "Player is not part of this coordinated attack");
    return snapshot(tx, attack);
  });
}

export async function createCoordinatedAttack(database: Database, input: { actorId: string; targetPlanetId: string; combatAt: Date; idempotencyKey: string; now: Date }): Promise<{ attack: CoordinatedAttack; replayed: boolean }> {
  assertCoordinatedCombatTime(input.combatAt, input.now);
  return database.orm.transaction(async (tx) => {
    const existing = (await tx.select().from(coordinatedAttacks).where(eq(coordinatedAttacks.idempotencyKey, input.idempotencyKey)))[0];
    if (existing) return { attack: await snapshot(tx, existing), replayed: true };
    const [target] = await tx.select().from(planets).where(eq(planets.id, input.targetPlanetId)).for("update");
    if (!target) throw new FleetCommandError(404, "TARGET_NOT_FOUND", "Target not found");
    const id = randomUUID();
    const [attack] = await tx.insert(coordinatedAttacks).values({
      id, creatorId: input.actorId, targetPlanetId: input.targetPlanetId, combatAt: input.combatAt,
      status: "scheduled", version: 0, idempotencyKey: input.idempotencyKey, ruleVersion: COORDINATED_ATTACK_RULE_VERSION
    }).returning();
    await tx.insert(dueJobs).values({ id: randomUUID(), kind: "coordinated_attack", entityId: id, actorId: input.actorId, dueAt: input.combatAt, status: "scheduled" });
    return { attack: await snapshot(tx, attack!), replayed: false };
  });
}

export async function inviteCoordinatedAttack(database: Database, input: { actorId: string; attackId: string; playerId: string; idempotencyKey: string }): Promise<CoordinatedAttack> {
  return database.orm.transaction(async (tx) => {
    const attack = await readAttack(tx, input.attackId);
    if (attack.creatorId !== input.actorId) throw new FleetCommandError(403, "COORDINATED_ATTACK_NOT_ALLOWED", "Only the creator may invite players");
    if (attack.status !== "scheduled") throw new FleetCommandError(409, "COORDINATED_ATTACK_LOCKED", "Coordinated attack is no longer open");
    const existing = (await tx.select().from(coordinatedAttackInvites).where(eq(coordinatedAttackInvites.idempotencyKey, input.idempotencyKey)))[0];
    if (!existing) await tx.insert(coordinatedAttackInvites).values({ id: randomUUID(), attackId: attack.id, inviteePlayerId: input.playerId, invitedByPlayerId: input.actorId, status: "pending", idempotencyKey: input.idempotencyKey });
    return snapshot(tx, attack);
  });
}

export async function joinCoordinatedAttack(database: Database, input: { actorId: string; attackId: string; fleetId: string; idempotencyKey: string; now: Date }): Promise<CoordinatedAttack> {
  return database.orm.transaction(async (tx) => {
    await lockAllianceGovernanceShared(tx);
    const attack = await readAttack(tx, input.attackId);
    if (attack.status !== "scheduled") throw new FleetCommandError(409, "COORDINATED_ATTACK_LOCKED", "Coordinated attack is no longer open");
    const [invite] = await tx.select().from(coordinatedAttackInvites).where(and(eq(coordinatedAttackInvites.attackId, attack.id), eq(coordinatedAttackInvites.inviteePlayerId, input.actorId), inArray(coordinatedAttackInvites.status, ["pending", "accepted"])));
    if (attack.creatorId !== input.actorId && !invite) throw new FleetCommandError(403, "COORDINATED_ATTACK_NOT_INVITED", "Player was not invited");
    const existingEntry = (await tx.select().from(coordinatedAttackEntries).where(and(
      eq(coordinatedAttackEntries.attackId, attack.id),
      eq(coordinatedAttackEntries.fleetId, input.fleetId)
    )))[0];
    if (existingEntry) return snapshot(tx, attack);
    await lockFleetCommand(tx, input.fleetId);
    const [fleet] = await tx.select().from(fleets).where(eq(fleets.id, input.fleetId));
    if (!fleet || fleet.ownerId !== input.actorId) throw new FleetCommandError(403, "FLEET_NOT_OWNED", "Fleet is not owned by actor");
    if (fleet.avoidCombat) throw new FleetCommandError(409, "FLEET_AVOIDING_COMBAT", "避战状态的航母不能参与战斗");
    if (fleet.status !== "idle") throw new FleetCommandError(409, "FLEET_ALREADY_COMMITTED", "Fleet is already committed");
    if (!fleet.stationedPlanetId) throw new FleetCommandError(409, "ORIGIN_CHANGED", "Attack fleet is not stationed");
    const [origin] = await tx.select().from(planets).where(eq(planets.id, fleet.stationedPlanetId));
    if (!origin || origin.systemId !== fleet.systemId
      || (origin.ownerId !== input.actorId && !(await isSameAllianceOwner(tx, input.actorId, origin.ownerId)))) {
      throw new FleetCommandError(409, "ORIGIN_CHANGED", "Attack origin is no longer available");
    }
    const authorization = await lockFleetDispatchAuthorization(tx, {
      actorId: input.actorId,
      targetPlanetId: attack.targetPlanetId,
      originPlanetId: origin.id
    });
    assertFleetOrderTargetAllowed({
      kind: "attack",
      relation: authorization.targetRelation,
      originPlanetId: origin.id,
      targetPlanetId: attack.targetPlanetId
    });
    if (await originHasActiveShield(tx, origin.id, input.now)) {
      throw new FleetCommandError(409, "SHIELD_RESTRICTED", "出发星球的母舰护盾已开启，暂时无法派遣");
    }
    const [targetMothership] = await tx.select().from(motherships)
      .where(eq(motherships.anchoragePlanetId, attack.targetPlanetId));
    if (targetMothership && isMothershipShieldEffectiveAt({
      state: targetMothership.shieldState as "inactive" | "preparing" | "active",
      activatesAtMs: targetMothership.shieldActivatesAt?.getTime() ?? null,
      endsAtMs: targetMothership.shieldEndsAt?.getTime() ?? null
    }, input.now.getTime())) {
      throw new FleetCommandError(409, "TARGET_SHIELDED", "Target is protected by an active shield");
    }
    if (await isRecoveryProtectedTarget(tx, attack.targetPlanetId, input.now)) {
      throw new FleetCommandError(409, "TARGET_PROTECTED", "Target is under recovery protection");
    }
    const plan = await planFleetTravelInTransaction(tx, {
      now: input.now,
      actorId: input.actorId,
      fleetId: fleet.id,
      targetPlanetId: attack.targetPlanetId,
      relayPlanetIds: authorization.relayPlanetIds
    });
    const shortestEtaAt = new Date(input.now.getTime() + plan.totalDurationMs);
    if (shortestEtaAt > attack.combatAt) throw new FleetCommandError(409, "COORDINATED_ATTACK_NOT_ALLOWED", "Fleet arrives after the scheduled combat time", { shortestEtaAt: shortestEtaAt.toISOString(), combatAt: attack.combatAt.toISOString() });
    const shipRows = await tx.select().from(fleetShips).where(eq(fleetShips.fleetId, fleet.id));
    const combatShipCount = shipRows
      .filter((ship) => !isFreighterModel(ship.shipModel))
      .reduce((total, ship) => total + ship.count, 0);
    if (combatShipCount <= 0 && fleet.troops <= 0) {
      throw new FleetCommandError(409, "COMPOSITION_UNAVAILABLE", "Fleet has no combat units");
    }
    const orderId = randomUUID();
    await tx.insert(fleetOrders).values({
      id: orderId,
      fleetId: fleet.id,
      actorId: input.actorId,
      kind: "attack",
      originPlanetId: origin?.id ?? null,
      targetPlanetId: attack.targetPlanetId,
      submittedAt: input.now,
      dueAt: attack.combatAt,
      status: "scheduled",
      idempotencyKey: `coordinated-attack:${attack.id}:${fleet.id}`,
      battleRuleVersion: currentBattleRules.ruleVersion,
      travelRuleVersion: travelRules.ruleVersion,
      seed: orderId
    });
    await tx.insert(fleetOrderLegs).values(plan.legs.map((leg, sequence) => ({
      orderId, sequence, mode: leg.mode, fromSystemId: leg.fromSystemId, toSystemId: leg.toSystemId,
      viaPlanetId: leg.viaPlanetId, durationMs: leg.durationMs,
      startProgressPpm: Math.round(leg.startProgress * 1_000_000),
      endProgressPpm: Math.round(leg.endProgress * 1_000_000)
    })));
    const units = shipRows.filter((ship) => ship.count > 0)
      .map((ship) => ({ orderId, unitType: `ship:${ship.shipModel}`, count: ship.count }));
    if (fleet.troops > 0) units.push({ orderId, unitType: "troops", count: fleet.troops });
    if (units.length > 0) await tx.insert(fleetOrderUnits).values(units);
    await assertAttackWindowOpen(tx,attack.targetPlanetId,attack.combatAt);
    await tx.insert(dueJobs).values({ id: randomUUID(), kind: "attack", entityId: orderId, dueAt: attack.combatAt, status: "scheduled" });
    await tx.insert(coordinatedAttackEntries).values({ id: randomUUID(), attackId: attack.id, playerId: input.actorId, fleetId: fleet.id, orderId, shortestEtaAt, synchronizedEtaAt: attack.combatAt, routeSnapshot: plan as unknown as Record<string, unknown>, status: "joined", version: 0 });
    if (invite) await tx.update(coordinatedAttackInvites).set({ status: "accepted" }).where(eq(coordinatedAttackInvites.id, invite.id));
    await tx.update(fleets).set({ status: "traveling", stationedPlanetId: null, currentTargetId: attack.targetPlanetId, dueAt: attack.combatAt }).where(eq(fleets.id, fleet.id));
    return snapshot(tx, attack);
  });
}

export async function leaveCoordinatedAttack(database: Database, input: { actorId: string; attackId: string; fleetId: string; now: Date }): Promise<CoordinatedAttack> {
  return database.orm.transaction(async (tx) => {
    const attack = await readAttack(tx, input.attackId);
    if (attack.status !== "scheduled") throw new FleetCommandError(409, "COORDINATED_ATTACK_LOCKED", "Coordinated attack is no longer open");
    const [entry] = await tx.update(coordinatedAttackEntries).set({ status: "left", version: sql`${coordinatedAttackEntries.version} + 1` }).where(and(eq(coordinatedAttackEntries.attackId, attack.id), eq(coordinatedAttackEntries.playerId, input.actorId), eq(coordinatedAttackEntries.fleetId, input.fleetId), eq(coordinatedAttackEntries.status, "joined"))).returning();
    if (entry?.orderId) {
      await tx.update(fleetOrders).set({ status: "recalled" }).where(eq(fleetOrders.id, entry.orderId));
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null }).where(and(eq(dueJobs.kind, "attack"), eq(dueJobs.entityId, entry.orderId)));
      await scheduleAutomaticFleetReturn(tx, { outboundOrderId: entry.orderId, now: input.now });
    }
    return snapshot(tx, attack);
  });
}

export async function cancelCoordinatedAttack(database: Database, input: { actorId: string; attackId: string; now: Date }): Promise<CoordinatedAttack> {
  return database.orm.transaction(async (tx) => {
    const attack = await readAttack(tx, input.attackId);
    if (attack.creatorId !== input.actorId) throw new FleetCommandError(403, "COORDINATED_ATTACK_NOT_ALLOWED", "Only the creator may cancel");
    if (attack.status === "cancelled") return snapshot(tx, attack);
    if (attack.status !== "scheduled") throw new FleetCommandError(409, "COORDINATED_ATTACK_LOCKED", "Coordinated attack is no longer cancellable");
    const [updated] = await tx.update(coordinatedAttacks).set({ status: "cancelled", version: sql`${coordinatedAttacks.version} + 1` }).where(and(eq(coordinatedAttacks.id, attack.id), eq(coordinatedAttacks.status, "scheduled"))).returning();
    const entries = await tx.update(coordinatedAttackEntries).set({ status: "left", version: sql`${coordinatedAttackEntries.version} + 1` }).where(and(eq(coordinatedAttackEntries.attackId, attack.id), eq(coordinatedAttackEntries.status, "joined"))).returning();
    for (const entry of entries) if (entry.orderId) {
      await tx.update(fleetOrders).set({ status: "recalled" }).where(eq(fleetOrders.id, entry.orderId));
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null }).where(and(eq(dueJobs.kind, "attack"), eq(dueJobs.entityId, entry.orderId)));
      await scheduleAutomaticFleetReturn(tx, { outboundOrderId: entry.orderId, now: input.now });
    }
    await tx.delete(dueJobs).where(and(eq(dueJobs.kind, "coordinated_attack"), eq(dueJobs.entityId, attack.id), eq(dueJobs.status, "scheduled")));
    return snapshot(tx, updated ?? attack);
  });
}

export async function resolveCoordinatedAttackJob(database: Database, input: {
  jobId: string; attackId: string; expectedLeaseUntil: Date; now: Date;
}): Promise<boolean> {
  return database.orm.transaction(async (tx) => {
    const [job] = await tx.select().from(dueJobs).where(eq(dueJobs.id, input.jobId)).for("update");
    if (!hasCurrentJobLease(job, input.expectedLeaseUntil, input.now)) return false;
    const [attack] = await tx.select().from(coordinatedAttacks).where(eq(coordinatedAttacks.id, input.attackId)).for("update");
    if (attack?.status === "scheduled") {
      await tx.update(coordinatedAttacks).set({ status: "resolving", version: sql`${coordinatedAttacks.version} + 1` }).where(eq(coordinatedAttacks.id, input.attackId));
      await tx.update(coordinatedAttackEntries).set({ status: "resolving", version: sql`${coordinatedAttackEntries.version} + 1` }).where(and(eq(coordinatedAttackEntries.attackId, input.attackId), eq(coordinatedAttackEntries.status, "joined")));
    }
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null }).where(eq(dueJobs.id, input.jobId));
    return attack !== undefined;
  });
}
