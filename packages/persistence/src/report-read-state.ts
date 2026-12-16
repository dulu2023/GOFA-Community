import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import type {Database} from './db.js';
import type {BattleReport,MissionReport} from '@gofa/contracts';
import {battleEngagements,commanderXpEvents,planets,reportParticipants,reports,scanMissions,voidBattleRewardReceipts,voidNpcPlayers} from './schema.js';
import {listAllianceConversations} from './alliance-conversations.js';
import {allianceInboxVisibleTo} from './alliance-inbox.js';
import {visibleInboxReport, prunePlayerInboxReports} from './report-retention.js';
export {visibleInboxReport} from './report-retention.js';

export async function readReportState(db:Database,playerId:string){
 await prunePlayerInboxReports(db,playerId);
 // Keep the lookup correlated to this player's unread copies. Flattening this
 // into a join can scan every report in the universe on every HUD refresh.
 const rows=await db.orm.select({id:reportParticipants.reportId}).from(reportParticipants)
  .where(and(eq(reportParticipants.playerId,playerId),isNull(reportParticipants.deletedAt),isNull(reportParticipants.readAt),sql`exists (
    select 1 from ${reports} where ${reports.id} = ${reportParticipants.reportId}
      and ${visibleInboxReport} and ${allianceInboxVisibleTo(playerId)} offset 0
  )`));
 const conversations=await listAllianceConversations(db,playerId);
 return {unreadIds:[...rows.map(row=>row.id),...conversations.filter(c=>c.unread).map(c=>`conversation:${c.id}`)]};
}

export async function markReportRead(db:Database,playerId:string,reportId:string){
 const result=await markReportsRead(db,playerId,[reportId]);
 return result.read>0;
}

export async function markReportsRead(db:Database,playerId:string,ids:string[]){
 const reportIds=[...new Set(ids)];
 if(!reportIds.length)return {read:0};
 const visible=db.orm.select({id:reports.id}).from(reports).where(and(inArray(reports.id,reportIds),visibleInboxReport,allianceInboxVisibleTo(playerId)));
 const rows=await db.orm.update(reportParticipants)
  .set({readAt:sql`coalesce(${reportParticipants.readAt},now())`})
  .where(and(eq(reportParticipants.playerId,playerId),isNull(reportParticipants.deletedAt),inArray(reportParticipants.reportId,reportIds),inArray(reportParticipants.reportId,visible)))
  .returning({id:reportParticipants.reportId});
 return {read:rows.length};
}

// Remove only this player's inbox copy. Shared reports remain audit evidence.
export async function deleteInboxReports(db:Database,playerId:string,ids:string[]){
 if(!ids.length)return {deleted:0};
 const visible=db.orm.select({id:reports.id}).from(reports).where(and(visibleInboxReport,allianceInboxVisibleTo(playerId)));
 const rows=await db.orm.update(reportParticipants).set({deletedAt:sql`now()`})
  .where(and(eq(reportParticipants.playerId,playerId),isNull(reportParticipants.deletedAt),inArray(reportParticipants.reportId,[...new Set(ids)]),inArray(reportParticipants.reportId,visible)))
  .returning({id:reportParticipants.reportId});
 return {deleted:rows.length};
}

export async function missionReportContext(db:Database,playerId:string,report:MissionReport):Promise<NonNullable<MissionReport['displayContext']>>{
 const [location]=await db.orm.select({planetId:scanMissions.planetId,planetName:planets.name})
  .from(scanMissions).leftJoin(planets,eq(planets.id,scanMissions.planetId))
  .where(and(eq(scanMissions.id,report.missionId),eq(scanMissions.actorId,playerId)));
 const [award]=await db.orm.select({xp:commanderXpEvents.awardedXp}).from(commanderXpEvents)
  .where(and(eq(commanderXpEvents.playerId,playerId),eq(commanderXpEvents.eventId,`mission:${report.missionId}`)));
 return {planetId:location?.planetId??null,planetName:location?.planetName??null,awardedXp:award?.xp??null};
}

export async function battleReportContext(db:Database,playerId:string,report:BattleReport):Promise<NonNullable<BattleReport['displayContext']>>{
 const [engagement]=await db.orm.select({id:battleEngagements.id,attackerId:battleEngagements.attackerId,defenderId:battleEngagements.defenderId}).from(battleEngagements)
  .where(eq(battleEngagements.orderId,report.orderId));
 if(!engagement)return {awardedXp:0};
 const eventIds=[
  `battle:${engagement.id}:${playerId}`,
  `battle:${engagement.id}:winner-bonus:${playerId}`
 ];
 const participantIds=[engagement.attackerId,engagement.defenderId].filter((id):id is string=>id!==null);
 const [awards,npcRows,rewardRows]=await Promise.all([
  db.orm.select({awardedXp:commanderXpEvents.awardedXp}).from(commanderXpEvents)
   .where(and(
    eq(commanderXpEvents.playerId,playerId),
    inArray(commanderXpEvents.eventKind,['battle','battle-winner']),
    inArray(commanderXpEvents.eventId,eventIds)
   )),
  participantIds.length===0?Promise.resolve([]):db.orm.select({playerId:voidNpcPlayers.playerId}).from(voidNpcPlayers)
   .where(inArray(voidNpcPlayers.playerId,participantIds)),
  db.orm.select({crystals:voidBattleRewardReceipts.crystals}).from(voidBattleRewardReceipts)
   .where(and(eq(voidBattleRewardReceipts.engagementId,engagement.id),eq(voidBattleRewardReceipts.playerId,playerId)))
 ]);
 return {
  awardedXp:awards.reduce((total,award)=>total+award.awardedXp,0),
  ...(npcRows.length>0?{voidCrystalsAwarded:rewardRows[0]?.crystals??0}:{})
 };
}
