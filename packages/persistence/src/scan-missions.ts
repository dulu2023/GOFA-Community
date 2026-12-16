import { createGameEventId } from "./game-events.js";
import { createHash, randomUUID } from "node:crypto";
import { originHasActiveShield, activeShieldPlanetIds } from "./dispatch-shield.js";
import {lockAllianceGovernanceShared} from './alliance-lock.js';
import {
  ScanMissionClaimEnvelopeSchema,
  ScanMissionSchema,
  MissionReportSchema,
  ScanMissionLiveItemSchema,
  type ScanFleetComposition,
  type ScanMission,
  type ScanMissionClaimEnvelope,
  type ScanMissionsLiveResponse,
  type ScanMissionsPageResponse,
  type TravelPlan
} from "@gofa/contracts";
import { seasonXpRules } from "@gofa/content/season-xp-rules";
import { currentBattleRules } from "@gofa/content/battle-rules";
import { mothershipRules } from "@gofa/content/mothership-rules";
import { sliceStructureFunctionRules } from "@gofa/content/structure-function-rules";
import { travelRules } from "@gofa/content/travel-rules";
import {
  calculatePlanetStructureModifiers,
  resolveForcedReturnDestination,
  fleetTonnageLoad,
  SCAN_MISSION_RETENTION_MS,
  scanMissionDeadline,
  canFinishScanMission,
  travelPlanAtSpeed,
  loseScanMissionResources
} from "@gofa/domain";
import { and, asc, desc, eq, getTableColumns, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import type { Database } from "./db.js";
import { awardCommanderExperience, prelockCommanderExperience } from "./commander-experience.js";
import { buildCommanderReturnTravelPlan, readCommanderTravelSpeedMultiplier } from "./commander-travel.js";
import {
  dueJobs,
  allianceMembers,
  fleetOrderLegs,
  fleetOrderUnits,
  fleetOrders,
  fleetShips,
  fleets,
  planetGarrisons,
  planetStructures,
  planets,
  processedCommands,
  reports,
  scanMissions,
  systems
} from "./schema.js";
import {
  assertKnownFleetShipModels,
  reconcileFleetLoadout
} from "./fleet-orders.js";
import { cargoTonnageMultiplierPpm, mapFleet } from "./fleet-snapshots.js";
import { lockFleetCommand, planFleetTravelInTransaction } from "./fleet-travel.js";
import { scheduleAutomaticFleetReturn } from "./fleet-auto-return.js";
import { appendGameEvent, toGameEventEnvelope } from "./game-events.js";
import { updateMissionReport } from "./reports.js";

type Transaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];
type MissionRow = typeof scanMissions.$inferSelect;

export async function appendScanMissionChangedEvent(
  tx: Transaction,
  missionId: string,
  changedAt: Date = new Date()
): Promise<void> {
  await appendGameEvent(tx, toGameEventEnvelope({
    id: createGameEventId(),
    type: "scan.changed",
    entityId: missionId,
    eventVersion: "scan-changed-1",
    payload: { missionId },
    createdAt: changedAt
  }));
}

function canDispatchMission(row: MissionRow): boolean {
  return row.status === "discovered" || (row.status === "failed"
    && row.rewardOutcome === null && row.completedAt === null && row.acknowledgedAt === null);
}

function missionRequiresCombat(row: Pick<MissionRow, "missionType" | "catalog">): boolean {
  return row.missionType === "pirate"
    || (row.catalog?.skullCount ?? 0) > 0
    || (row.catalog?.enemyMk1 ?? 0) > 0
    || (row.catalog?.enemyMk2 ?? 0) > 0;
}

export class ScanMissionCommandError extends Error {
  public constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message = code
  ) {
    super(message);
    this.name = "ScanMissionCommandError";
  }
}

export class ScanMissionReadError extends Error {
  public constructor(
    public readonly statusCode: number,
    public readonly code: "INVALID_CURSOR" | "INVALID_LIMIT",
    message = code
  ) {
    super(message);
    this.name = "ScanMissionReadError";
  }
}

export async function failActiveScanMissionsForDestroyedFleets(
  tx: Transaction,
  input: { fleetIds: readonly string[]; failedAt: Date }
): Promise<string[]> {
  const fleetIds = [...new Set(input.fleetIds)].sort();
  if (fleetIds.length === 0) return [];

  const explorationOrders = await tx.select({ id: fleetOrders.id }).from(fleetOrders)
    .where(and(
      inArray(fleetOrders.fleetId, fleetIds),
      eq(fleetOrders.kind, "exploration")
    ))
    .orderBy(asc(fleetOrders.id));
  const explorationOrderIds = explorationOrders.map((order) => order.id);
  const jobs = explorationOrderIds.length === 0
    ? []
    : await tx.select({ id: dueJobs.id }).from(dueJobs).where(and(
        eq(dueJobs.kind, "scan_mission"),
        inArray(dueJobs.entityId, explorationOrderIds),
        inArray(dueJobs.status, ["scheduled", "resolving"])
      )).orderBy(asc(dueJobs.id)).for("update");
  const missions = await tx.select().from(scanMissions).where(and(
    inArray(scanMissions.fleetId, fleetIds),
    inArray(scanMissions.status, ["outbound", "executing", "returning"])
  )).orderBy(asc(scanMissions.id)).for("update");

  for (const mission of missions) {
    const rewardOutcome = loseScanMissionResources(mission.rewardOutcome);
    await tx.update(scanMissions).set({
      status: "failed",
      terminalAt: input.failedAt,
      reservationStatus: "invalidated",
      rewardOutcome
    }).where(eq(scanMissions.id, mission.id));
    await updateMissionReport(tx, {
      missionId: mission.id,
      status: "failed",
      updatedAt: input.failedAt,
      rewardOutcome,
      catalog: mission.catalog
    });
    await appendScanMissionChangedEvent(tx, mission.id, input.failedAt);
  }
  if (jobs.length > 0) {
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(inArray(dueJobs.id, jobs.map((job) => job.id)));
  }
  return missions.map((mission) => mission.id);
}

function missionError(code: string, statusCode = 409): never {
  throw new ScanMissionCommandError(statusCode, code);
}

/** Pending tasks and unrewarded failures expire at the original deadline. */
export async function expireScanMissions(database: Database, now: Date): Promise<number> {
  return database.orm.transaction(async tx => {
    const expired = await tx.select().from(scanMissions).where(and(
      // Keep the predicate provably aligned with scan_missions_expiration_idx,
      // including when PostgreSQL uses a generic prepared-statement plan.
      sql`(${scanMissions.status} = 'discovered' or (${scanMissions.status} = 'failed'
        and ${scanMissions.rewardOutcome} is null and ${scanMissions.completedAt} is null
        and ${scanMissions.acknowledgedAt} is null))`,
      sql`${scanMissions.discoveredAt} <= ${new Date(now.getTime() - SCAN_MISSION_RETENTION_MS).toISOString()}`
    )).orderBy(asc(scanMissions.discoveredAt), asc(scanMissions.id)).limit(200).for("update", { skipLocked: true });
    for (const mission of expired) {
      const terminalAt = new Date(scanMissionDeadline(mission.discoveredAt));
      await tx.update(scanMissions).set({status: "withdrawn", terminalAt, reservationStatus: "released"})
        .where(eq(scanMissions.id, mission.id));
      // Legacy saves may have no report. Expiration must not block unrelated jobs.
      const catalog = MissionReportSchema.shape.catalog.safeParse(mission.catalog ?? undefined);
      const payload = MissionReportSchema.parse({missionId: mission.id, status: "withdrawn", updatedAt: terminalAt.toISOString(), rewardOutcome: null, ...(catalog.success && catalog.data ? {catalog: catalog.data} : {})});
      await tx.update(reports).set({payload})
        .where(and(eq(reports.missionId, mission.id), eq(reports.category, "mission")));
      await appendScanMissionChangedEvent(tx, mission.id, terminalAt);
    }
    return expired.length;
  });
}

function fingerprint(values: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

function mapMission(row: MissionRow): ScanMission {
  const legacyCatalog = {
    catalogKey: `legacy-${row.missionType}`,
    displayName: "旧版扫描任务",
    level: 1,
    skullCount: row.missionType === "resource" ? 0 as const : 1 as const,
    canonicalDurationMs: sliceStructureFunctionRules.scanMissionDurationMs[
      row.missionType as keyof typeof sliceStructureFunctionRules.scanMissionDurationMs
    ] ?? 60_000,
    runtimeDurationMs: sliceStructureFunctionRules.scanMissionDurationMs[
      row.missionType as keyof typeof sliceStructureFunctionRules.scanMissionDurationMs
    ] ?? 60_000,
    combatXp: 0,
    missionXp: 0,
    credits: row.reward.credits,
    enemyMk1: 0,
    enemyMk2: 0,
    specialRewardNote: null
  };
  // Rewards are rolled when the task is discovered so resolution remains
  // deterministic. Do not expose that private roll before the task has
  // finished: the catalog describes probabilities, while only a completed
  // mission may reveal its concrete resource, godstone, or blueprint result.
  const visibleReward = row.status === "completed"
    ? row.reward
    : {
        resources: { metal: 0, gas: 0, crystal: 0 },
        credits: row.reward.credits,
        godstone: null,
        blueprint: null
      };
  // Historical catalog snapshots may contain the old probability sentence.
  // Reward-pool presence is derived from catalogKey/level by the client; do
  // not keep sending prose that makes a pre-rolled outcome look guaranteed.
  const visibleCatalog = row.catalog
    ? { ...row.catalog, specialRewardNote: null }
    : legacyCatalog;
  return ScanMissionSchema.parse({
    id: row.id,
    planetId: row.planetId,
    scanType: row.scanType,
    kind: row.missionType,
    status: row.status,
    retryable: row.status === "failed" && canDispatchMission(row),
    fleetId: row.fleetId,
    reward: visibleReward,
    catalog: visibleCatalog,
    discoveredAt: row.discoveredAt.toISOString(),
    completesAt: row.completesAt?.toISOString() ?? null,
    ruleVersion: row.ruleVersion
  });
}

async function replay(
  tx: Transaction,
  input: { actorId: string; idempotencyKey: string; responseVersion: string; requestFingerprint: string }
): Promise<{ mission: ScanMission } | null> {
  const [processed] = await tx.select().from(processedCommands)
    .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
  if (!processed) return null;
  const result = processed.response.result as { mission?: unknown } | undefined;
  const parsed = ScanMissionSchema.safeParse(result?.mission);
  if (processed.actorId !== input.actorId
    || processed.responseVersion !== input.responseVersion
    || processed.response.requestFingerprint !== input.requestFingerprint
    || !parsed.success) missionError("IDEMPOTENCY_CONFLICT");
  return { mission: parsed.data };
}

async function storeResult(
  tx: Transaction,
  input: {
    actorId: string;
    idempotencyKey: string;
    responseVersion: string;
    requestFingerprint: string;
    mission: ScanMission;
  }
): Promise<void> {
  await tx.insert(processedCommands).values({
    idempotencyKey: input.idempotencyKey,
    actorId: input.actorId,
    responseVersion: input.responseVersion,
    response: {
      requestFingerprint: input.requestFingerprint,
      result: { mission: input.mission }
    }
  });
}

async function lockOwnedMission(tx: Transaction, actorId: string, missionId: string) {
  const [mission] = await tx.select().from(scanMissions)
    .where(eq(scanMissions.id, missionId)).for("update");
  if (!mission || mission.actorId !== actorId) missionError("MISSION_NOT_FOUND", 404);
  return mission;
}

export type MissionFleetCandidate = {
  fleetId: string;
  name?: string;
  carrierModel: string;
  originPlanetId: string;
  originPlanetName: string;
  outboundDurationMs: number;
  executionDurationMs: number;
  returnDurationMs: number;
  totalDurationMs: number;
  projectedCargoOverflow: { metal: number; gas: number; crystal: number } | null;
};

const listedScanMissionStatuses = [
  "discovered", "outbound", "executing", "returning", "completed", "failed"
] as const;
const activeScanMissionStatuses = ["outbound", "executing", "returning"] as const;

function visibleMissionConditions(actorId: string, now?: Date): SQL[] {
  return [
    eq(scanMissions.actorId, actorId),
    ...(now ? [sql`(not (${scanMissions.status} = 'discovered' or (${scanMissions.status} = 'failed' and ${scanMissions.rewardOutcome} is null and ${scanMissions.completedAt} is null and ${scanMissions.acknowledgedAt} is null)) or ${scanMissions.discoveredAt} > ${new Date(now.getTime() - SCAN_MISSION_RETENTION_MS).toISOString()})`] : []),
    inArray(scanMissions.status, listedScanMissionStatuses),
    isNull(scanMissions.acknowledgedAt)
  ];
}

type ScanMissionPageCursor = {
  v: 1;
  discoveredAt: string;
  id: string;
  asOf: string;
};

const preciseUtcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const millisecondUtcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function invalidReadInput(code: "INVALID_CURSOR" | "INVALID_LIMIT"): never {
  throw new ScanMissionReadError(400, code);
}

function isCanonicalUtcTimestamp(value: string, precision: "microseconds" | "milliseconds"): boolean {
  const pattern = precision === "microseconds" ? preciseUtcTimestamp : millisecondUtcTimestamp;
  if (!pattern.test(value) || value.startsWith("0000-")) return false;
  const millisecondValue = precision === "microseconds"
    ? value.replace(/(\.\d{3})\d{3}Z$/, "$1Z")
    : value;
  const parsed = new Date(millisecondValue);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === millisecondValue;
}

function decodeScanMissionPageCursor(encoded: string): ScanMissionPageCursor {
  try {
    if (encoded.length > 512 || !/^[A-Za-z0-9_-]+$/.test(encoded)) invalidReadInput("INVALID_CURSOR");
    const decoded = Buffer.from(encoded, "base64url").toString("utf8");
    if (Buffer.from(decoded, "utf8").toString("base64url") !== encoded) invalidReadInput("INVALID_CURSOR");
    const value: unknown = JSON.parse(decoded);
    if (!value || typeof value !== "object" || Array.isArray(value)) invalidReadInput("INVALID_CURSOR");
    const cursor = value as Record<string, unknown>;
    if (Object.keys(cursor).sort().join(",") !== "asOf,discoveredAt,id,v"
      || cursor.v !== 1
      || typeof cursor.discoveredAt !== "string"
      || !isCanonicalUtcTimestamp(cursor.discoveredAt, "microseconds")
      || typeof cursor.id !== "string"
      || cursor.id.length === 0
      || typeof cursor.asOf !== "string"
      || !isCanonicalUtcTimestamp(cursor.asOf, "milliseconds")) invalidReadInput("INVALID_CURSOR");
    return cursor as ScanMissionPageCursor;
  } catch (cause) {
    if (cause instanceof ScanMissionReadError) throw cause;
    return invalidReadInput("INVALID_CURSOR");
  }
}

function encodeScanMissionPageCursor(cursor: ScanMissionPageCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export async function listScanMissions(
  database: Database,
  input: { actorId: string; now?: Date }
): Promise<ScanMission[]> {
  const rows = await database.orm.select().from(scanMissions)
    .where(and(...visibleMissionConditions(input.actorId, input.now)))
    .orderBy(desc(scanMissions.discoveredAt), asc(scanMissions.id));
  return rows.map(mapMission);
}

export async function readScanMission(
  database: Database,
  input: { actorId: string; missionId: string; now: Date }
): Promise<ScanMission | null> {
  const [row] = await database.orm.select().from(scanMissions)
    .where(and(
      eq(scanMissions.id, input.missionId),
      ...visibleMissionConditions(input.actorId, input.now)
    ))
    .limit(1);
  return row ? mapMission(row) : null;
}

export async function readScanMissionsLive(
  database: Database,
  input: { actorId: string; now: Date }
): Promise<ScanMissionsLiveResponse> {
  const dispatchableCutoff = new Date(input.now.getTime() - SCAN_MISSION_RETENTION_MS).toISOString();
  const dispatchableCondition = and(
    sql`${scanMissions.discoveredAt} > ${dispatchableCutoff}`,
    or(
      eq(scanMissions.status, "discovered"),
      and(
        eq(scanMissions.status, "failed"),
        isNull(scanMissions.rewardOutcome),
        isNull(scanMissions.completedAt)
      )
    )
  );
  const activeCondition = inArray(scanMissions.status, activeScanMissionStatuses);
  const rows = await database.orm.select({
    dispatchableCount: sql<number>`count(*) filter (where ${dispatchableCondition})::integer`,
    active: sql<unknown>`coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', ${scanMissions.id},
          'planetId', ${scanMissions.planetId},
          'fleetId', ${scanMissions.fleetId},
          'status', ${scanMissions.status},
          'completesAt', case
            when ${scanMissions.completesAt} is null then null
            else to_char(${scanMissions.completesAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          end
        ) order by ${scanMissions.discoveredAt} desc, ${scanMissions.id} asc
      ) filter (where ${activeCondition}),
      '[]'::jsonb
    )`
  }).from(scanMissions)
    .where(and(
      eq(scanMissions.actorId, input.actorId),
      isNull(scanMissions.acknowledgedAt),
      inArray(scanMissions.status, listedScanMissionStatuses),
      or(dispatchableCondition, activeCondition)
    ));
  const active = ScanMissionLiveItemSchema.array().parse(rows[0]?.active ?? []);
  const nextTransitionAt = active.reduce<string | null>((earliest, mission) => {
    if (mission.completesAt === null) return earliest;
    return earliest === null || mission.completesAt < earliest ? mission.completesAt : earliest;
  }, null);
  const dispatchableCount = rows[0]?.dispatchableCount ?? 0;
  const revision = createHash("sha256")
    .update("scan-missions-live-1\0")
    .update(JSON.stringify({ dispatchableCount, active }))
    .digest("hex");
  return { dispatchableCount, active, nextTransitionAt, revision };
}

export async function listScanMissionsPage(
  database: Database,
  input: { actorId: string; now: Date; cursor?: string; limit?: number }
): Promise<ScanMissionsPageResponse> {
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) invalidReadInput("INVALID_LIMIT");
  const cursor = input.cursor === undefined ? undefined : decodeScanMissionPageCursor(input.cursor);
  const asOf = cursor ? new Date(cursor.asOf) : input.now;
  const rows = await database.orm.select({
    ...getTableColumns(scanMissions),
    cursorDiscoveredAt: sql<string>`to_char(${scanMissions.discoveredAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
  }).from(scanMissions)
    .where(and(
      ...visibleMissionConditions(input.actorId, asOf),
      cursor
        ? sql`(${scanMissions.discoveredAt} < ${cursor.discoveredAt}::timestamptz or (${scanMissions.discoveredAt} = ${cursor.discoveredAt}::timestamptz and ${scanMissions.id} > ${cursor.id}))`
        : undefined
    ))
    .orderBy(desc(scanMissions.discoveredAt), asc(scanMissions.id))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const pageRows = rows.slice(0, limit);
  const last = pageRows.at(-1);
  return {
    items: pageRows.map(mapMission),
    nextCursor: hasMore && last
      ? encodeScanMissionPageCursor({
          v: 1,
          discoveredAt: last.cursorDiscoveredAt,
          id: last.id,
          asOf: asOf.toISOString()
        })
      : null
  };
}

export async function listMissionFleetCandidates(
  database: Database,
  input: { actorId: string; missionId: string; now?: Date }
): Promise<MissionFleetCandidate[]> {
  return database.orm.transaction(async (tx) => {
    const [mission] = await tx.select().from(scanMissions)
      .where(eq(scanMissions.id, input.missionId));
    if (!mission || mission.actorId !== input.actorId) missionError("MISSION_NOT_FOUND", 404);
    if (!canDispatchMission(mission)) missionError("MISSION_NOT_DISPATCHABLE");
    if (input.now && input.now.getTime() >= scanMissionDeadline(mission.discoveredAt)) return [];
    if (!mission.planetId) missionError("MISSION_PLANET_LOST");
    const targetPlanetId = mission.planetId;
    const [target] = await tx.select().from(planets).where(eq(planets.id, targetPlanetId));
    if (!target) missionError("MISSION_PLANET_LOST");
    const fleetRows = await tx.select().from(fleets).where(and(
      eq(fleets.ownerId, input.actorId),
      eq(fleets.status, "idle"),
      missionRequiresCombat(mission) ? eq(fleets.avoidCombat, false) : undefined,
      sql`${fleets.systemId} is not null`,
      sql`${fleets.stationedPlanetId} is not null`
    )).orderBy(asc(fleets.id));
    if (fleetRows.length === 0) return [];
    const fleetIds = fleetRows.map((fleet) => fleet.id);
    const originIds = fleetRows.flatMap((fleet) => fleet.stationedPlanetId ? [fleet.stationedPlanetId] : []);
    const [originRows, activeOrderRows, activeMissionRows, systemRows, planetRows, membershipRows, headquartersRows, shielded, travelSpeedMultiplierPpm] = await Promise.all([
      tx.select().from(planets).where(inArray(planets.id, originIds)),
      tx.select({ fleetId: fleetOrders.fleetId }).from(fleetOrders).where(and(
        inArray(fleetOrders.fleetId, fleetIds),
        inArray(fleetOrders.status, ["scheduled", "resolving"])
      )),
      tx.select({ fleetId: scanMissions.fleetId }).from(scanMissions).where(and(
        inArray(scanMissions.fleetId, fleetIds),
        inArray(scanMissions.status, ["outbound", "executing", "returning"])
      )),
      tx.select().from(systems).orderBy(asc(systems.id)),
      tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id)),
      tx.select({ playerId: allianceMembers.playerId, allianceId: allianceMembers.allianceId })
        .from(allianceMembers),
      tx.select({ planetId: planetStructures.planetId, level: planetStructures.level })
        .from(planetStructures).where(and(
          inArray(planetStructures.planetId, originIds),
          eq(planetStructures.type, "headquarters")
        )),
      activeShieldPlanetIds(tx, input.now ?? new Date()),
      readCommanderTravelSpeedMultiplier(tx, input.actorId)
    ]);
    const originById = new Map(originRows.map((planet) => [planet.id, planet]));
    const activeFleetIds = new Set([
      ...activeOrderRows.map((row) => row.fleetId),
      ...activeMissionRows.flatMap((row) => row.fleetId ? [row.fleetId] : [])
    ]);
    const systemById = new Map(systemRows.map((system) => [system.id, system]));
    const targetSystem = systemById.get(target.systemId);
    if (!targetSystem) throw new Error(`Mission target system is unavailable: ${target.systemId}`);
    const hasOpenOwned=planetRows.some(p=>p.ownerId===input.actorId&&!shielded.has(p.id));
    const returnDestination=resolveForcedReturnDestination({ownerId:input.actorId,originPlanetId:null,
      currentPosition:targetSystem,planets:planetRows.map(p=>{
        const system=systemById.get(p.systemId)!;
        return {id:p.id,ownerId:p.ownerId,x:system.x,y:system.y,isEligible:!hasOpenOwned||!shielded.has(p.id)};
      })});
    const actorAllianceId = membershipRows.find((membership) => membership.playerId === input.actorId)?.allianceId;
    const relayOwnerIds = new Set([
      input.actorId,
      ...membershipRows
        .filter((membership) => actorAllianceId !== undefined && membership.allianceId === actorAllianceId)
        .map((membership) => membership.playerId)
    ]);
    const relayPlanetIds = planetRows
      .filter((planet) => planet.ownerId !== null && relayOwnerIds.has(planet.ownerId))
      .map((planet) => planet.id);
    const headquartersDurationByPlanetId = new Map(
      headquartersRows.map((headquarters) => [
        headquarters.planetId,
        calculatePlanetStructureModifiers({
          structures: [{ type: "headquarters", level: headquarters.level }]
        }).headquartersTravelDurationPpm
      ])
    );
    const travelSystems = systemRows.map((system) => ({
      id: system.id,
      x: system.x,
      y: system.y,
      mapRegion: system.mapRegion
    }));
    const travelPlanets = planetRows.map((planet) => ({
      id: planet.id,
      systemId: planet.systemId,
      ownerId: planet.ownerId
    }));
    const returnPlanets = travelPlanets.map(({ id, systemId }) => ({ id, systemId }));
    const sharedReturnPlan = returnDestination.kind === "return"
      ? await buildCommanderReturnTravelPlan(tx, input.actorId, {
          currentPosition: {
            systemId: targetSystem.id,
            x: targetSystem.x,
            y: targetSystem.y
          },
          targetPlanetId: returnDestination.destinationPlanetId,
          systems: systemRows,
          planets: returnPlanets,
          travelRules,
          returnSpeedMultiplier: mothershipRules.forcedReturnSpeedMultiplier
        }, travelSpeedMultiplierPpm)
      : null;
    const executionDurationMs = mission.catalog?.runtimeDurationMs
      ?? sliceStructureFunctionRules.scanMissionDurationMs[
        mission.missionType as keyof typeof sliceStructureFunctionRules.scanMissionDurationMs
      ];

    const candidates: MissionFleetCandidate[] = [];
    const outboundByTravelProfile = new Map<string, TravelPlan>();
    for (const fleet of fleetRows) {
      const origin = fleet.stationedPlanetId ? originById.get(fleet.stationedPlanetId) : undefined;
      if (!origin || origin.ownerId !== input.actorId || origin.systemId !== fleet.systemId
        || activeFleetIds.has(fleet.id)) continue;
      const headquartersDurationPpm = headquartersDurationByPlanetId.get(origin.id) ?? 10_000;
      const travelProfile = [
        fleet.systemId,
        fleet.stationedPlanetId,
        fleet.carrierModel,
        fleet.carrierLevel,
        fleet.carrierGodstoneType ?? "none",
        headquartersDurationPpm
      ].join(":");
      let outbound = outboundByTravelProfile.get(travelProfile);
      if (!outbound) {
        outbound = await planFleetTravelInTransaction(tx, {
          now: input.now,
          actorId: input.actorId,
          fleetId: fleet.id,
          targetPlanetId,
          relayPlanetIds,
          preloaded: {
            fleet,
            target,
            headquartersDurationPpm,
            speedMultiplierPpm: travelSpeedMultiplierPpm,
            shieldedPlanetIds: shielded
          },
          world: {
            systems: travelSystems,
            planets: travelPlanets
          }
        });
        outboundByTravelProfile.set(travelProfile, outbound);
      }
      if (input.now && !canFinishScanMission(mission.discoveredAt, input.now.getTime(), outbound.totalDurationMs, executionDurationMs)) continue;
      const returnPlan = sharedReturnPlan ?? await buildCommanderReturnTravelPlan(tx, input.actorId, {
          currentPosition: {
            systemId: targetSystem.id,
            x: targetSystem.x,
            y: targetSystem.y
          },
          targetPlanetId: origin.id,
          systems: systemRows,
          planets: returnPlanets,
          travelRules,
          returnSpeedMultiplier: mothershipRules.forcedReturnSpeedMultiplier
        }, travelSpeedMultiplierPpm);
      const totalDurationMs = outbound.totalDurationMs + executionDurationMs + returnPlan.totalDurationMs;
      candidates.push({
        fleetId: fleet.id,
        ...(fleet.name ? { name: fleet.name } : {}),
        carrierModel: fleet.carrierModel,
        originPlanetId: origin.id,
        originPlanetName: origin.name,
        outboundDurationMs: outbound.totalDurationMs,
        executionDurationMs,
        returnDurationMs: returnPlan.totalDurationMs,
        totalDurationMs,
        // The concrete reward is intentionally hidden until completion, so an
        // overflow preview must not become a side channel for its type/amount.
        projectedCargoOverflow: null
      });
    }
    return candidates.sort((left, right) =>
      left.totalDurationMs - right.totalDurationMs || left.fleetId.localeCompare(right.fleetId)
    );
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function startScanMission(
  database: Database,
  input: {
    actorId: string;
    missionId: string;
    fleetId: string;
    composition?: ScanFleetComposition;
    speedPercent?: number;
    expectedLoadoutStateVersion?: number;
    expectedLoadoutRevision?: string;
    idempotencyKey: string;
    submittedAt: Date;
  }
): Promise<{ mission: ScanMission }> {
  return database.orm.transaction(async (tx) => {
    await lockAllianceGovernanceShared(tx);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const requestFingerprint = fingerprint([
      "scan-mission-start",
      input.missionId,
      input.fleetId,
      input.composition ?? null,
      input.expectedLoadoutStateVersion ?? null,
      input.expectedLoadoutRevision ?? null,
      ...((input.speedPercent ?? 100) === 100 ? [] : [input.speedPercent])
    ]);
    const replayed = await replay(tx, {
      ...input,
      responseVersion: "scan-mission-start-1",
      requestFingerprint
    });
    if (replayed) return replayed;

    const mission = await lockOwnedMission(tx, input.actorId, input.missionId);
    if (!canDispatchMission(mission)) missionError("MISSION_NOT_DISPATCHABLE");
    if (input.submittedAt.getTime() >= scanMissionDeadline(mission.discoveredAt)) {
      throw new ScanMissionCommandError(409, "MISSION_DEADLINE_EXCEEDED", "任务已到期，无法派遣");
    }
    if (mission.planetId === null) missionError("MISSION_PLANET_LOST");
    const missionPlanetId = mission.planetId;
    await lockFleetCommand(tx, input.fleetId);
    const [fleet] = await tx.select().from(fleets)
      .where(eq(fleets.id, input.fleetId)).for("update");
    if (!fleet || fleet.ownerId !== input.actorId) missionError("MISSION_FLEET_NOT_OWNED", 403);
    if (missionRequiresCombat(mission) && fleet.avoidCombat) {
      throw new ScanMissionCommandError(409, "FLEET_AVOIDING_COMBAT", "避战状态的航母不能参与战斗");
    }
    if (fleet.status !== "idle") missionError("MISSION_FLEET_NOT_IDLE");
    if (!fleet.stationedPlanetId || fleet.systemId === null) missionError("MISSION_FLEET_ORIGIN_CHANGED");
    const lockedRoutePlanets = await tx.select().from(planets)
      .where(inArray(planets.id, [...new Set([missionPlanetId, fleet.stationedPlanetId])]))
      .orderBy(asc(planets.systemId), asc(planets.id))
      .for("no key update");
    if (!lockedRoutePlanets.some((planet) => planet.id === missionPlanetId)) missionError("MISSION_PLANET_LOST");
    if (!lockedRoutePlanets.some((planet) => planet.id === fleet.stationedPlanetId)) missionError("MISSION_FLEET_ORIGIN_CHANGED");
    if (await originHasActiveShield(tx, fleet.stationedPlanetId, input.submittedAt)) {
      throw new ScanMissionCommandError(409, "SHIELD_RESTRICTED", "出发星球的母舰护盾已开启，暂时无法派遣");
    }
    const shipRows = await tx.select().from(fleetShips)
      .where(eq(fleetShips.fleetId, fleet.id));
    const cargoMultiplier = await cargoTonnageMultiplierPpm(tx, input.actorId);
    const fleetSnapshot = mapFleet(fleet, Object.fromEntries(
      shipRows.map((ship) => [ship.shipModel, ship.count])
    ), cargoMultiplier);
    let composition: ScanFleetComposition = input.composition ?? {
      ships: fleetSnapshot.ships,
      troops: fleetSnapshot.troops,
      cargo: fleetSnapshot.cargo,
      spyDrones: fleetSnapshot.spyDrones
    };
    const requestedSpyDrones = composition.spyDrones ?? 0;
    const currentSpyDrones = fleetSnapshot.spyDrones ?? 0;
    assertKnownFleetShipModels([
      ...Object.keys(fleetSnapshot.ships),
      ...Object.keys(composition.ships)
    ]);
    let reconciledFleet = fleetSnapshot;
    if (input.composition) {
      const reconciled = await reconcileFleetLoadout(tx, {
        actorId: input.actorId,
        fleetRow: fleet,
        originPlanetId: fleet.stationedPlanetId,
        composition,
        expectedLoadoutStateVersion: input.expectedLoadoutStateVersion,
        expectedLoadoutRevision: input.expectedLoadoutRevision,
        submittedAt: input.submittedAt,
        cargoTonnageMultiplier: cargoMultiplier
      });
      reconciledFleet = reconciled.fleet;
      // Persist the actual reconciled ship set, including preserved ship keys.
      // Capacity must come from this loadout, not the pre-edit fleet snapshot.
      composition = {ships:reconciledFleet.ships,troops:reconciledFleet.troops,cargo:reconciledFleet.cargo,spyDrones:requestedSpyDrones};
    }
    const [originGarrison] = await tx.select().from(planetGarrisons)
      .where(eq(planetGarrisons.planetId, fleet.stationedPlanetId)).for("update");
    const droneDelta = requestedSpyDrones - currentSpyDrones;
    if (droneDelta > (originGarrison?.spyDrones ?? 0)) {
      missionError("MISSION_DRONES_UNAVAILABLE");
    }
    if (input.composition && fleetTonnageLoad({
      troops: composition.troops,
      cargo: composition.cargo,
      spyDrones: requestedSpyDrones
    }) > reconciledFleet.cargoCapacity) {
      missionError("MISSION_TONNAGE_CAPACITY_EXCEEDED");
    }
    if (droneDelta !== 0) {
      await tx.update(planetGarrisons).set({
        spyDrones: (originGarrison?.spyDrones ?? 0) - droneDelta
      }).where(eq(planetGarrisons.planetId, fleet.stationedPlanetId));
    }
    const normalTravelPlan = await planFleetTravelInTransaction(tx, {
      now: input.submittedAt,
      actorId: input.actorId,
      fleetId: fleet.id,
      targetPlanetId: missionPlanetId
    });
    const travelPlan = travelPlanAtSpeed(normalTravelPlan, input.speedPercent ?? 100);
    const executionDurationMs = mission.catalog?.runtimeDurationMs
      ?? sliceStructureFunctionRules.scanMissionDurationMs[mission.missionType as keyof typeof sliceStructureFunctionRules.scanMissionDurationMs];
    if (!canFinishScanMission(mission.discoveredAt, input.submittedAt.getTime(), travelPlan.totalDurationMs, executionDurationMs)) {
      throw new ScanMissionCommandError(409, "MISSION_DEADLINE_EXCEEDED", "预计完成时间超过任务截止时间，无法派遣");
    }
    const outboundDueAt = new Date(input.submittedAt.getTime() + travelPlan.totalDurationMs);
    const outboundOrderId = randomUUID();
    const originalOrderKey = `scan-mission-outbound:${mission.id}`;
    const [previousAttempt] = await tx.select({ id: fleetOrders.id }).from(fleetOrders)
      .where(eq(fleetOrders.idempotencyKey, originalOrderKey));
    const [updated] = await tx.update(scanMissions).set({
      status: "outbound",
      fleetId: fleet.id,
      originPlanetId: fleet.stationedPlanetId,
      outboundAt: input.submittedAt,
      completesAt: outboundDueAt,
      executingAt: null,
      returningAt: null,
      returnPlanetId: null,
      completedAt: null,
      terminalAt: null,
      rewardOutcome: null,
      acknowledgedAt: null,
      reservationStatus: "consumed"
    }).where(and(
      eq(scanMissions.id, mission.id),
      eq(scanMissions.status, mission.status)
    )).returning();
    if (!updated) missionError("MISSION_NOT_DISPATCHABLE");
    await updateMissionReport(tx, {
      missionId: mission.id,
      status: "outbound",
      updatedAt: input.submittedAt,
      rewardOutcome: null,
      clearCombat: true
    });
    await tx.insert(fleetOrders).values({
      id: outboundOrderId,
      fleetId: fleet.id,
      actorId: input.actorId,
      kind: "exploration",
      originPlanetId: fleet.stationedPlanetId,
      targetPlanetId: missionPlanetId,
      submittedAt: input.submittedAt,
      dueAt: outboundDueAt,
      status: "scheduled",
      idempotencyKey: previousAttempt ? `${originalOrderKey}:${outboundOrderId}` : originalOrderKey,
      battleRuleVersion: currentBattleRules.ruleVersion,
      travelRuleVersion: travelRules.ruleVersion,
      seed: outboundOrderId
    });
    await tx.insert(fleetOrderLegs).values(travelPlan.legs.map((leg, sequence) => ({
      orderId: outboundOrderId,
      sequence,
      mode: leg.mode,
      fromSystemId: leg.fromSystemId,
      toSystemId: leg.toSystemId,
      viaPlanetId: leg.viaPlanetId,
      durationMs: leg.durationMs,
      startProgressPpm: Math.round(leg.startProgress * 1_000_000),
      endProgressPpm: Math.round(leg.endProgress * 1_000_000)
    })));
    const units = [
      ...Object.entries(composition.ships).map(([model, count]) => ({
        orderId: outboundOrderId,
        unitType: `ship:${model}`,
        count
      })),
      { orderId: outboundOrderId, unitType: "troops", count: composition.troops },
      { orderId: outboundOrderId, unitType: "cargo:metal", count: composition.cargo.metal },
      { orderId: outboundOrderId, unitType: "cargo:gas", count: composition.cargo.gas },
      { orderId: outboundOrderId, unitType: "cargo:crystal", count: composition.cargo.crystal },
      { orderId: outboundOrderId, unitType: "cargo:spyDrones", count: requestedSpyDrones }
    ].filter((unit) => unit.count > 0);
    if (units.length > 0) await tx.insert(fleetOrderUnits).values(units);
    await tx.update(fleets).set({
      status: "traveling",
      cargoSpyDrones: requestedSpyDrones,
      stationedPlanetId: null,
      currentTargetId: missionPlanetId,
      dueAt: outboundDueAt
    }).where(eq(fleets.id, fleet.id));
    await tx.insert(dueJobs).values({
      id: randomUUID(),
      kind: "scan_mission",
      entityId: outboundOrderId,
      dueAt: outboundDueAt,
      status: "scheduled"
    });
    const result = { mission: mapMission(updated) };
    await storeResult(tx, {
      ...input,
      responseVersion: "scan-mission-start-1",
      requestFingerprint,
      mission: result.mission
    });
    await appendGameEvent(tx, toGameEventEnvelope({
      id: `scan-carrier-effect:${outboundOrderId}`,
      type: "fleet.changed",
      entityId: fleet.id,
      eventVersion: "fleet-changed-1",
      // Durable combat calibration marker: retain alongside the scan order,
      // even after publishing. Absence identifies a pre-calibration dispatch.
      payload: { fleetId: fleet.id, carrierEffectVersion: 'void-red65-blue65-2' },
      createdAt: input.submittedAt
    }));
    await appendScanMissionChangedEvent(tx, mission.id, input.submittedAt);
    return result;
  });
}

export async function withdrawScanMission(
  database: Database,
  input: {
    actorId: string;
    missionId: string;
    idempotencyKey: string;
    withdrawnAt: Date;
  }
): Promise<{ mission: ScanMission }> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const requestFingerprint = fingerprint(["scan-mission-withdraw", input.missionId]);
    const replayed = await replay(tx, {
      ...input,
      responseVersion: "scan-mission-withdraw-1",
      requestFingerprint
    });
    if (replayed) return replayed;

    const originalOrderKey = `scan-mission-outbound:${input.missionId}`;
    const [outboundPeek] = await tx.select({ id: fleetOrders.id }).from(fleetOrders).where(and(
      eq(fleetOrders.actorId, input.actorId),
      or(eq(fleetOrders.idempotencyKey, originalOrderKey),
        sql`starts_with(${fleetOrders.idempotencyKey}, ${originalOrderKey + ':'})`)
    )).orderBy(desc(fleetOrders.submittedAt), desc(fleetOrders.id)).limit(1);
    if (outboundPeek) {
      await tx.select({ id: dueJobs.id }).from(dueJobs).where(and(
        eq(dueJobs.kind, "scan_mission"),
        eq(dueJobs.entityId, outboundPeek.id),
        inArray(dueJobs.status, ["scheduled", "resolving"])
      )).orderBy(asc(dueJobs.id)).for("update");
    }
    const [outbound] = outboundPeek ? await tx.select().from(fleetOrders)
      .where(eq(fleetOrders.id, outboundPeek.id)).for("update") : [];
    const mission = await lockOwnedMission(tx, input.actorId, input.missionId);
    if (mission.status === "withdrawn" || (mission.status === "discovered" && outbound && mission.fleetId === null)) {
      const result = { mission: mapMission(mission) };
      await storeResult(tx, {
        ...input,
        responseVersion: "scan-mission-withdraw-1",
        requestFingerprint,
        mission: result.mission
      });
      return result;
    }
    if (mission.status !== "outbound" && mission.status !== "executing") {
      missionError("MISSION_NOT_WITHDRAWABLE");
    }
    if (!mission.fleetId) missionError("MISSION_FLEET_UNAVAILABLE");
    if (!outbound || outbound.kind !== "exploration") {
      missionError("MISSION_RETURN_UNAVAILABLE");
    }
    // A new dispatch may have won the mission lock while this withdrawal waited.
    // Never recall the previous attempt on behalf of the newly assigned fleet.
    if (outbound.fleetId !== mission.fleetId || outbound.submittedAt.getTime() !== mission.outboundAt?.getTime()) {
      missionError("MISSION_RETURN_UNAVAILABLE");
    }

    await scheduleAutomaticFleetReturn(tx, {
      outboundOrderId: outbound.id,
      now: input.withdrawnAt
    });
    await tx.update(fleetOrders).set({ status: outbound.status === "scheduled" ? "recalled" : outbound.status })
      .where(eq(fleetOrders.id, outbound.id));
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null }).where(and(
      eq(dueJobs.kind, "scan_mission"),
      eq(dueJobs.entityId, outbound.id)
    ));
    const expired = input.withdrawnAt.getTime() >= scanMissionDeadline(mission.discoveredAt);
    const nextStatus = expired ? "withdrawn" : "discovered";
    const [updated] = await tx.update(scanMissions).set({
      status: nextStatus,
      terminalAt: expired ? new Date(scanMissionDeadline(mission.discoveredAt)) : null,
      reservationStatus: expired ? "released" : "reserved",
      fleetId: null,
      originPlanetId: null,
      returnPlanetId: null,
      outboundAt: null,
      executingAt: null,
      returningAt: null,
      completedAt: null,
      completesAt: null,
      rewardOutcome: null
    }).where(eq(scanMissions.id, mission.id)).returning();
    if (!updated) throw new Error(`Scan mission disappeared: ${mission.id}`);
    await updateMissionReport(tx, {
      missionId: mission.id,
      status: nextStatus,
      updatedAt: input.withdrawnAt,
      rewardOutcome: mission.rewardOutcome
    });
    const result = { mission: mapMission(updated) };
    await storeResult(tx, {
      ...input,
      responseVersion: "scan-mission-withdraw-1",
      requestFingerprint,
      mission: result.mission
    });
    await appendScanMissionChangedEvent(tx, mission.id, input.withdrawnAt);
    return result;
  });
}

export async function dropScanMission(
  database: Database,
  input: {
    actorId: string;
    missionId: string;
    idempotencyKey: string;
    droppedAt: Date;
  }
): Promise<{ mission: ScanMission }> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const requestFingerprint = fingerprint(["scan-mission-drop", input.missionId]);
    const replayed = await replay(tx, {
      ...input,
      responseVersion: "scan-mission-drop-1",
      requestFingerprint
    });
    if (replayed) return replayed;
    const mission = await lockOwnedMission(tx, input.actorId, input.missionId);
    if (["outbound", "executing", "returning"].includes(mission.status)) {
      missionError("MISSION_IN_PROGRESS");
    }
    if (mission.status !== "discovered" && mission.status !== "failed") {
      missionError("MISSION_NOT_DROPPABLE");
    }
    const [updated] = await tx.update(scanMissions).set({
      status: "withdrawn",
      terminalAt: input.droppedAt,
      reservationStatus: "released"
    }).where(eq(scanMissions.id, mission.id)).returning();
    if (!updated) throw new Error(`Scan mission disappeared: ${mission.id}`);
    await updateMissionReport(tx, {
      missionId: mission.id,
      status: "withdrawn",
      updatedAt: input.droppedAt,
      rewardOutcome: mission.rewardOutcome
    });
    const result = { mission: mapMission(updated) };
    await storeResult(tx, {
      ...input,
      responseVersion: "scan-mission-drop-1",
      requestFingerprint,
      mission: result.mission
    });
    if (mission.planetId !== null) {
      await appendGameEvent(tx, toGameEventEnvelope({
        id: createGameEventId(),
        type: "planet.changed",
        entityId: mission.planetId,
        eventVersion: "planet-changed-1",
        payload: { planetId: mission.planetId }
      }));
    }
    await appendScanMissionChangedEvent(tx, mission.id, input.droppedAt);
    return result;
  });
}

export async function claimScanMission(
  database: Database,
  input: {
    actorId: string;
    missionId: string;
    idempotencyKey: string;
    claimedAt: Date;
  }
): Promise<ScanMissionClaimEnvelope> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const requestFingerprint = fingerprint(["scan-mission-claim", input.missionId]);
    const responseVersion = "scan-mission-claim-1";
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
    if (processed) {
      const parsed = ScanMissionClaimEnvelopeSchema.safeParse(processed.response.result);
      if (processed.actorId !== input.actorId
        || processed.responseVersion !== responseVersion
        || processed.response.requestFingerprint !== requestFingerprint
        || !parsed.success) missionError("IDEMPOTENCY_CONFLICT");
      return parsed.data;
    }

    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`scan-mission-claim:${input.missionId}`}, 0))`);
    await prelockCommanderExperience(tx, input.actorId);
    const mission = await lockOwnedMission(tx, input.actorId, input.missionId);
    if (mission.status !== "completed") missionError("MISSION_NOT_CLAIMABLE");

    const missionType = mission.missionType as keyof typeof seasonXpRules.exploration.missionTier;
    const missionTier = seasonXpRules.exploration.missionTier[missionType];
    if (missionTier === undefined) missionError("MISSION_REWARD_INVALID");
    const legacyBaseXp = seasonXpRules.exploration.baseXp
      + seasonXpRules.exploration.tierXp * missionTier;
    // The original scan table is authoritative for the value shown in the
    // task detail. Award exactly that value (combat + mission XP), so the
    // completion toast/report cannot disagree with the scan card.
    const baseXp = mission.catalog
      ? mission.catalog.combatXp + mission.catalog.missionXp
      : legacyBaseXp;
    const occurredAt = mission.completedAt ?? mission.terminalAt ?? input.claimedAt;
    const legacyRepeatKey = `exploration:${mission.missionType}`;
    const repeatKey = mission.catalog?.catalogKey
      ? `exploration:catalog:${mission.catalog.catalogKey}`
      : legacyRepeatKey;
    const replayCompatibility = mission.catalog?.catalogKey ? [
      {eventKind:'exploration',repeatKey,baseXp:legacyBaseXp,bandBaseXp:legacyBaseXp,eligibleForCatchUp:false,occurredAt,xpRuleVersion:seasonXpRules.ruleVersion},
      {eventKind:'exploration',repeatKey,baseXp,bandBaseXp:Math.max(1,baseXp),eligibleForCatchUp:false,occurredAt,xpRuleVersion:seasonXpRules.ruleVersion},
      {
        eventKind:'exploration',repeatKey,baseXp:legacyBaseXp,bandBaseXp:legacyBaseXp,
        eligibleForCatchUp:true,occurredAt,xpRuleVersion:seasonXpRules.ruleVersion
      },
      {
        eventKind: "exploration",
        repeatKey: legacyRepeatKey,
        baseXp:legacyBaseXp,
        bandBaseXp: legacyBaseXp,
        eligibleForCatchUp: true,
        occurredAt,
        xpRuleVersion: seasonXpRules.ruleVersion
      },
      {
        eventKind: "exploration",
        repeatKey: legacyRepeatKey,
        baseXp: mission.catalog.missionXp,
        bandBaseXp: Math.max(1,mission.catalog.missionXp),
        eligibleForCatchUp: true,
        occurredAt,
        xpRuleVersion: seasonXpRules.ruleVersion
      }
    ] : undefined;
    const award = await awardCommanderExperience(tx, {
      playerId: mission.actorId,
      eventId: `mission:${mission.id}`,
      eventKind: "exploration",
      repeatKey,
      baseXp,
      bandBaseXp: Math.max(1,baseXp),
      eligibleForCatchUp: !mission.catalog,
      occurredAt,
      xpRuleVersion: mission.catalog ? 'scan-mission-catalog-2' : seasonXpRules.ruleVersion,
      replayCompatibility
    });
    const appliedNow = mission.acknowledgedAt === null;
    const claimedAt = mission.acknowledgedAt ?? input.claimedAt;
    if (appliedNow) {
      await tx.update(scanMissions).set({ acknowledgedAt: claimedAt })
        .where(and(eq(scanMissions.id, mission.id), isNull(scanMissions.acknowledgedAt)));
      await appendScanMissionChangedEvent(tx, mission.id, claimedAt);
    }
    const envelope = ScanMissionClaimEnvelopeSchema.parse({
      appliedNow,
      receipt: {
        jobId: mission.id,
        status: "claimed",
        claimedAt: claimedAt.toISOString(),
        xpAwardUnits: award.displayXpAward,
        displayXpAward: award.displayXpAward,
        commander: award.commander
      }
    });
    await tx.insert(processedCommands).values({
      idempotencyKey: input.idempotencyKey,
      actorId: input.actorId,
      responseVersion,
      response: { requestFingerprint, result: envelope }
    });
    return envelope;
  });
}

export function scanMissionFromRow(row: MissionRow): ScanMission {
  return mapMission(row);
}
