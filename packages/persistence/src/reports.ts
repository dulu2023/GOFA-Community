import {
  AllianceLetterSchema,
  BattleReportSchema,
  DetectedSpyEventSchema,
  EspionageReportSchema,
  MissionReportSchema,
  ReportSummarySchema,
  TransportReportSchema,
  type AllianceLetter,
  type BattleReport,
  type DetectedSpyEvent,
  type EspionageReport,
  type MissionReport,
  type ReportSummary,
  type TransportReport
} from "@gofa/contracts";
import { and, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { outboxEvents, players, reportParticipants, reports } from "./schema.js";
import {allianceInboxVisibleTo} from './alliance-inbox.js';
import { REPORT_INBOX_LIMIT, prunePlayerInboxReports } from './report-retention.js';

type Transaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];

export async function createDiscoveredMissionReport(
  tx: Transaction,
  input: { missionId: string; actorId: string; ruleVersion: string; discoveredAt: Date; catalog?: unknown }
): Promise<void> {
  const payload = MissionReportSchema.parse({
    missionId: input.missionId,
    status: "discovered",
    updatedAt: input.discoveredAt.toISOString(),
    catalog: input.catalog,
    rewardOutcome: null
  });
  const canonicalReportId = `mission-report:${input.missionId}`;
  await tx.insert(reports).values({
    id: canonicalReportId,
    category: "mission",
    orderId: input.missionId,
    missionId: input.missionId,
    ruleVersion: input.ruleVersion,
    payload,
    createdAt: input.discoveredAt
  }).onConflictDoNothing();
  const [report] = await tx.select({ id: reports.id }).from(reports)
    .where(eq(reports.missionId, input.missionId));
  if (!report) throw new Error(`Mission report is unavailable: ${input.missionId}`);
  const reportId = report.id;
  await tx.insert(reportParticipants).values({ reportId, playerId: input.actorId })
    .onConflictDoNothing();
}

export async function updateMissionReport(
  tx: Transaction,
  input: {
    missionId: string;
    status: MissionReport["status"];
    updatedAt: Date;
    rewardOutcome: MissionReport["rewardOutcome"];
    catalog?: unknown;
    combat?: MissionReport["combat"];
    clearCombat?: boolean;
  }
): Promise<void> {
  const [existing] = await tx.select({ payload: reports.payload }).from(reports)
    .where(and(eq(reports.missionId, input.missionId), eq(reports.category, "mission")));
  const previous = existing ? MissionReportSchema.parse(existing.payload) : null;
  const payload = MissionReportSchema.parse({
    missionId: input.missionId,
    status: input.status,
    updatedAt: input.updatedAt.toISOString(),
    catalog: input.catalog ?? previous?.catalog,
    combat: input.clearCombat ? undefined : input.combat ?? previous?.combat,
    rewardOutcome: input.rewardOutcome
  });
  const [updated] = await tx.update(reports).set({ payload })
    .where(and(eq(reports.missionId, input.missionId), eq(reports.category, "mission")))
    .returning({ id: reports.id });
  if (!updated) throw new Error(`Mission report is unavailable: ${input.missionId}`);
}

export async function createScanBattleReport(
  tx: Transaction,
  input: {
    reportId: string;
    orderId: string;
    actorId: string;
    targetPlanetId: string;
    targetPlanetName: string;
    seed: string;
    createdAt: Date;
    combat: NonNullable<MissionReport["combat"]>;
    participants?: NonNullable<BattleReport["participants"]>;
  }
): Promise<void> {
  const report = BattleReportSchema.parse({
    id: input.reportId,
    orderId: input.orderId,
    attackerId: input.actorId,
    defenderId: null,
    targetPlanetId: input.targetPlanetId,
    targetPlanetName: input.targetPlanetName,
    ruleVersion: input.combat.ruleVersion,
    seed: input.seed,
    createdAt: input.createdAt.toISOString(),
    attackerBefore: input.combat.attackerBefore,
    attackerAfter: input.combat.attackerAfter,
    defenderBefore: input.combat.defenderBefore,
    defenderAfter: input.combat.defenderAfter,
    groundAttackBefore: 0,
    groundAttackAfter: 0,
    groundDefenseBefore: 0,
    groundDefenseAfter: 0,
    spaceWinner: input.combat.outcome,
    phases: input.combat.phases,
    ...(input.participants ? { participants: input.participants } : {}),
    occupied: false,
    termination: "completed"
  });
  await tx.insert(reports).values({
    id: report.id,
    category: "battle",
    orderId: input.orderId,
    ruleVersion: report.ruleVersion,
    payload: report,
    createdAt: input.createdAt
  }).onConflictDoNothing();
  await tx.insert(reportParticipants).values({ reportId: report.id, playerId: input.actorId })
    .onConflictDoNothing();
  await tx.insert(outboxEvents).values({
    id: `scan-battle-report-event:${report.id}`,
    type: "report.created",
    entityId: report.id,
    eventVersion: "report-created-1",
    payload: { reportId: report.id }
  }).onConflictDoNothing();
}

export async function listBattleReportSummaries(
  database: Database,
  playerId: string,
  options: { limit?: number;includeBattleResult?:boolean } = {}
): Promise<ReportSummary[]> {
  const query = database.orm
    .select({
      id: reports.id, category: reports.category, payload: reports.payload, createdAt: reports.createdAt
    })
    .from(reportParticipants)
    .innerJoin(reports, eq(reports.id, reportParticipants.reportId))
    .where(and(
      eq(reportParticipants.playerId, playerId),
      isNull(reportParticipants.deletedAt),
      eq(reports.category, "battle")
    ))
    .orderBy(desc(reports.createdAt), desc(reports.id));
  const rows = await query.limit(Math.min(options.limit ?? REPORT_INBOX_LIMIT, REPORT_INBOX_LIMIT));
  // Older battle payloads persist participant ids but not display names. Resolve
  // names only for the opt-in new-UI projection so the legacy 54548 response
  // shape remains byte-for-byte compatible.
  const parsedRows = rows.map((report) => ({ payload: BattleReportSchema.parse(report.payload) }));
  const playerIds = options.includeBattleResult
    ? [...new Set(parsedRows.flatMap(({ payload }) => [
      payload.attackerId,
      payload.defenderId,
      ...(payload.participants ?? []).map((participant) => participant.playerId)
    ].filter((id): id is string => id !== null)))]
    : [];
  const playerRows = playerIds.length === 0 ? [] : await database.orm
    .select({ id: players.id, name: players.name })
    .from(players)
    .where(inArray(players.id, playerIds));
  const playerNames = new Map(playerRows.map((row) => [row.id, row.name] as const));
  return parsedRows.map(({ payload }) => {
    const viewerIsAttacker = payload.attackerId === playerId || payload.participants?.some(p=>p.playerId===playerId&&p.side==='attacker');
    const side=viewerIsAttacker?'attacker':'defender';
    const viewerResult=payload.termination==='shield_interrupted'?'interrupted':payload.occupied?(viewerIsAttacker?'occupied':'lost'):payload.spaceWinner===null?null:payload.spaceWinner===side?'won':'lost';
    const summary = {
      id: payload.id,
      category: "battle",
      createdAt: payload.createdAt,
      title: `${payload.targetPlanetName} 战斗报告`,
      outcome: payload.termination === "shield_interrupted"
        ? "shield_interrupted"
        : payload.occupied
          ? viewerIsAttacker ? "occupied" : "lost"
          : viewerIsAttacker ? "repelled" : "defended"
    } as const;
    if (!options.includeBattleResult) return ReportSummarySchema.parse(summary);
    return ReportSummarySchema.parse({
      ...summary,
      opponent: (viewerIsAttacker
        ? payload.defenderId === null ? undefined : playerNames.get(payload.defenderId) ?? payload.defenderName
        : playerNames.get(payload.attackerId) ?? payload.attackerName) ?? undefined,
      side,
      viewerResult
    });
  });
}

export async function listReportSummaries(
  database: Database,
  playerId: string,
  category: ReportSummary["category"],
  options: { limit?: number;includeBattleResult?:boolean } = {}
): Promise<ReportSummary[]> {
  await prunePlayerInboxReports(database, playerId);
  const limit = Math.min(options.limit ?? REPORT_INBOX_LIMIT, REPORT_INBOX_LIMIT);
  if (category === "battle") return listBattleReportSummaries(database, playerId, { limit,includeBattleResult:options.includeBattleResult });
  const query = database.orm
    .select({ id: reports.id, category: reports.category, payload: reports.payload, createdAt: reports.createdAt })
    .from(reportParticipants)
    .innerJoin(reports, eq(reports.id, reportParticipants.reportId))
    .where(and(
      eq(reportParticipants.playerId, playerId),
      isNull(reportParticipants.deletedAt),
      allianceInboxVisibleTo(playerId),
      category === "espionage"
        ? inArray(reports.category, ["espionage", "detected-spy"])
        : category === "transport"
          ? inArray(reports.category, ["transport", "mission"])
          : eq(reports.category, category),
      or(ne(reports.category, "mission"), sql`${reports.payload}->>'status' = 'completed'`)
    ))
    .orderBy(desc(sql`case when ${reports.category} = 'mission'
      then (${reports.payload}->>'updatedAt')::timestamptz else ${reports.createdAt} end`), desc(reports.id));
  const rows = await query.limit(limit);
  const summaries = rows.flatMap((report) => {
    if (report.category === "mission") {
      const payload = MissionReportSchema.parse(report.payload);
      if (payload.status !== "completed") return [];
      return [ReportSummarySchema.parse({
        id: report.id,
        category: "mission",
        createdAt: payload.updatedAt,
        title: "探索任务报告",
        outcome: payload.status
      })];
    }
    if (category === "espionage" && report.category === "espionage") {
      const payload = EspionageReportSchema.parse(report.payload);
      return ReportSummarySchema.parse({
        id: payload.id,
        category,
        createdAt: payload.createdAt,
        title: `${payload.targetPlanetName} 侦查报告`,
        outcome: payload.outcome === "shield_blocked" ? "shield_blocked" : "intel-acquired",
        direction: "outgoing"
      });
    }
    if (category === "espionage") {
      const payload = DetectedSpyEventSchema.parse(report.payload);
      return ReportSummarySchema.parse({
        id: payload.id,
        category,
        createdAt: payload.createdAt,
        title: `${payload.targetPlanetName} 侦查警报`,
        outcome: payload.exposure,
        direction: "incoming"
      });
    }
    if (report.category === "transport") {
      const payload = TransportReportSchema.parse(report.payload);
      return ReportSummarySchema.parse({
        id: payload.id,
        category,
        createdAt: payload.createdAt,
        title: `${payload.targetPlanetName} 运输报告`,
        outcome: payload.outcome
      });
    }
    if (category === "alliance") {
      const payload = AllianceLetterSchema.parse(report.payload);
      return ReportSummarySchema.parse({
        id: payload.id,
        category,
        createdAt: payload.createdAt,
        title: payload.title,
        outcome: payload.kind
      });
    }
    return [];
  });
  return summaries.sort((left, right) => right.createdAt.localeCompare(left.createdAt)
    || right.id.localeCompare(left.id));
}

export async function findBattleReport(
  database: Database,
  reportId: string
): Promise<BattleReport | null> {
  const [row] = await database.orm
    .select()
    .from(reports)
    .where(and(eq(reports.id, reportId), eq(reports.category, "battle")));
  return row ? BattleReportSchema.parse(row.payload) : null;
}

export async function findReport(
  database: Database,
  reportId: string
): Promise<BattleReport | EspionageReport | DetectedSpyEvent | TransportReport | MissionReport | AllianceLetter | null> {
  const [row] = await database.orm.select().from(reports).where(eq(reports.id, reportId));
  if (!row) return null;
  if (row.category === "battle") return BattleReportSchema.parse(row.payload);
  if (row.category === "espionage") return EspionageReportSchema.parse(row.payload);
  if (row.category === "detected-spy") return DetectedSpyEventSchema.parse(row.payload);
  if (row.category === "transport") return TransportReportSchema.parse(row.payload);
  if (row.category === "mission") return MissionReportSchema.parse(row.payload);
  if (row.category === "alliance") return AllianceLetterSchema.parse(row.payload);
  return null;
}

export async function isReportParticipant(
  database: Database,
  reportId: string,
  playerId: string
): Promise<boolean> {
  const [row] = await database.orm
    .select({ reportId: reportParticipants.reportId })
    .from(reportParticipants)
    .innerJoin(reports,eq(reports.id,reportParticipants.reportId))
    .where(and(
      eq(reportParticipants.reportId, reportId),
      eq(reportParticipants.playerId, playerId),
      allianceInboxVisibleTo(playerId),
      isNull(reportParticipants.deletedAt)
    ));
  return Boolean(row);
}
