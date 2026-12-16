import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Database } from './db.js';
import { players, reportParticipants, reports } from './schema.js';
import { allianceInboxVisibleTo } from './alliance-inbox.js';

export const REPORT_INBOX_LIMIT = 1000;
export const REPORT_RETENTION_BATCH_SIZE = 2000;

// Internal mission reports must survive until their mission finishes. Shared
// payloads remain battle/reward evidence; retention removes only inbox copies.
export const visibleInboxReport = sql`(${reports.category} in ('battle','espionage','detected-spy','transport','alliance')
  or (${reports.category} = 'mission' and ${reports.payload}->>'status' = 'completed'))`;
export const inboxReportTime = sql`case when ${reports.category} = 'mission'
  then (${reports.payload}->>'updatedAt')::timestamptz else ${reports.createdAt} end`;

export async function prunePlayerInboxReports(db: Database, playerId: string, now = new Date()): Promise<number> {
  // Void's inbox supplies active probe intelligence; it is an internal NPC,
  // not a player-facing inbox. Shared reports are never physically removed.
  if (playerId === 'void-npc-faction') return 0;
  // The common HUD refresh needs only an index-backed overflow probe. Sorting
  // and updating is reserved for inboxes that actually exceed the cap.
  const active = await db.orm.select({ id: reportParticipants.reportId }).from(reportParticipants)
    .innerJoin(reports, eq(reports.id, reportParticipants.reportId))
    .where(and(eq(reportParticipants.playerId, playerId), isNull(reportParticipants.deletedAt),
      visibleInboxReport, allianceInboxVisibleTo(playerId)))
    .limit(REPORT_INBOX_LIMIT + 1);
  if (active.length <= REPORT_INBOX_LIMIT) return 0;
  // Avoid recomputing the ranked candidate set during the UPDATE. The single
  // statement keeps the top 1,000 and soft-deletes the next bounded batch.
  const expired = db.orm.select({ reportId: reportParticipants.reportId,
    reportTime: sql`${inboxReportTime}`.as('report_time') }).from(reportParticipants)
    .innerJoin(reports, eq(reports.id, reportParticipants.reportId))
    .where(and(eq(reportParticipants.playerId, playerId), isNull(reportParticipants.deletedAt),
      visibleInboxReport, allianceInboxVisibleTo(playerId)))
    .orderBy(sql`${inboxReportTime} desc`, sql`${reports.id} desc`)
    .offset(REPORT_INBOX_LIMIT);
  const [result] = await db.orm.execute(sql`with expired_ids as materialized (
    select overflow.report_id from (${expired}) overflow
    order by overflow.report_time asc, overflow.report_id asc limit ${REPORT_RETENTION_BATCH_SIZE}
  ), removed as (
    update ${reportParticipants} set deleted_at=${now.toISOString()}::timestamptz
    from expired_ids e where ${reportParticipants.playerId}=${playerId}
      and ${reportParticipants.deletedAt} is null and ${reportParticipants.reportId}=e.report_id
    returning ${reportParticipants.reportId}
  ) select count(*)::integer as deleted from removed`);
  return Number(result?.deleted ?? 0);
}

/** A bounded pass cursor avoids scanning every inbox on each worker tick. */
export async function pruneReportInboxBatch(db: Database, afterPlayerId: string | null, now: Date) {
  const batchSize = 20;
  const rows = await db.orm.select({ id: players.id }).from(players)
    .where(afterPlayerId === null ? sql`true` : gt(players.id, afterPlayerId))
    .orderBy(asc(players.id)).limit(batchSize);
  let deleted = 0;
  for (const player of rows) {
    const count = await prunePlayerInboxReports(db, player.id, now);
    deleted += count;
    // Finish a large old backlog in bounded statements before advancing.
    if (count === REPORT_RETENTION_BATCH_SIZE) return { deleted, nextCursor: afterPlayerId, done: false };
    afterPlayerId = player.id;
  }
  const done = rows.length < batchSize;
  return { deleted, nextCursor: done ? null : afterPlayerId, done };
}
