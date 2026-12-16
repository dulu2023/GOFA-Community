import {
  findReport,
  isReportParticipant,
  listReportSummaries,
  type Database
} from "@gofa/persistence";
import { BattleReportSchema, type BattleReport, type ReportSummary } from "@gofa/contracts";
import { eq, inArray } from "drizzle-orm";
import { players, battleEngagements, battleEngagementParticipants } from "@gofa/persistence";

export type ReportReadResult =
  | { kind: "not-found" }
  | { kind: "forbidden" }
  | { kind: "ok"; report: Record<string, unknown> };

export async function listPlayerReports(
  db: Database,
  input: { playerId: string; category: ReportSummary["category"]; limit?: number;includeBattleResult?:boolean }
): Promise<ReportSummary[]> {
  return listReportSummaries(db, input.playerId, input.category, {
    limit: input.limit,
    ...(input.includeBattleResult === undefined ? {} : { includeBattleResult: input.includeBattleResult })
  });
}

export async function readPlayerReport(
  db: Database,
  input: { playerId: string; reportId: string }
) {
  const report = await findReport(db, input.reportId);
  if (!report) return { kind: "not-found" as const };
  if (!await isReportParticipant(db, input.reportId, input.playerId)) return { kind: "forbidden" as const };
  return { kind: "ok" as const, report };
}

export async function addBattleDisplayNames(database: Database, report: BattleReport): Promise<BattleReport> {
  // Only recover a complete frozen roster. Live fleets cannot describe a past battle.
  if (report.participants === undefined) {
    const [engagement] = await database.orm.select().from(battleEngagements).where(eq(battleEngagements.orderId, report.orderId));
    if (engagement && engagement.status !== "active") {
      const rows = await database.orm.select().from(battleEngagementParticipants)
        .where(eq(battleEngagementParticipants.engagementId, engagement.id));
      const complete = rows.some((row) => row.fleetId === engagement.attackerFleetId && row.side === "attacker")
        && engagement.defenderFleetIds.every((id) => rows.some((row) => row.fleetId === id && row.side === "defender"))
        // Surviving defenders keep null in the resolver; attacking orders
        // must have reached their terminal disposition before recovery.
        && rows.every((row) => row.side === "defender" || row.terminalAction !== null);
      if (complete) report = BattleReportSchema.parse({ ...report, participants: rows.map((row) => ({
        fleetId: row.fleetId, playerId: row.playerId, side: row.side,
        shipsBefore: row.shipsBefore, shipsAfter: row.shipsAfter,
        troopsBefore: row.troopsBefore, troopsAfter: row.troopsAfter,
        effectiveOutput: row.effectiveOutput, terminalAction: row.terminalAction,
        carrierDestroyed: row.terminalAction === "destroyed"
      })) });
    }
  }
  const playerIds = [...new Set([
    report.attackerId,
    report.defenderId,
    ...(report.participants ?? []).map((participant) => participant.playerId)
  ].filter((id): id is string => id !== null))];
  const rows = playerIds.length === 0 ? [] : await database.orm
    .select({ id: players.id, name: players.name })
    .from(players)
    .where(inArray(players.id, playerIds));
  const names = new Map(rows.map((row) => [row.id, row.name] as const));
  return BattleReportSchema.parse({
    ...report,
    attackerName: names.get(report.attackerId) ?? report.attackerName,
    defenderName: report.defenderId === null ? null : names.get(report.defenderId) ?? report.defenderName,
    participants: report.participants?.map((participant) => ({
      ...participant,
      playerName: names.get(participant.playerId) ?? participant.playerName
    }))
  });
}
