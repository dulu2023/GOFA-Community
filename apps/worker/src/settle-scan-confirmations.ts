import {and,asc,eq,isNull} from 'drizzle-orm';
import {claimScanMission,scanMissions,type Database} from '@gofa/persistence';

// Only completed fleet missions settle automatically. Radar scans still
// require confirmation before discovery. Existing awarded XP is never redone.
export async function settleScanConfirmations(db:Database,now:Date){
 const failures:unknown[]=[];
 const missions=await db.orm.select().from(scanMissions).where(and(eq(scanMissions.status,'completed'),isNull(scanMissions.acknowledgedAt))).orderBy(asc(scanMissions.completedAt)).limit(25);
 for(const mission of missions){try{await claimScanMission(db,{actorId:mission.actorId,missionId:mission.id,claimedAt:now,idempotencyKey:`auto-scan-award:${mission.id}`});}catch(error){failures.push(error);}}
 if(failures.length)throw new AggregateError(failures,'Automatic scan settlement failed');
}
