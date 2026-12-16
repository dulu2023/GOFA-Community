import {sql,type SQLWrapper} from 'drizzle-orm';
import {reports} from './schema.js';
import type {Database} from './db.js';
type Tx=Parameters<Parameters<Database['orm']['transaction']>[0]>[0];

// Ordinary alliance mail survives departure. The alliance tab belongs only to
// the current alliance, including for saves that predate inbox cleanup.
export const allianceInboxVisibleTo=(playerId:string|SQLWrapper)=>sql`(
 ${reports.category}<>'alliance' or ${reports.payload}->>'kind'='leadership' or exists (
 select 1 from alliance_members m
 where m.player_id=${playerId} and m.alliance_id=${reports.payload}->>'allianceId'))`;

export async function clearDepartedAllianceInbox(tx:Tx,playerId:string,allianceId:string,now:Date){
 // Soft-delete just the departing player's copies. Shared reports/messages
 // remain available to other members and are retained as audit evidence.
 await tx.execute(sql`update report_participants p set deleted_at=coalesce(p.deleted_at,${now.toISOString()}::timestamptz)
 from reports r where p.report_id=r.id and p.player_id=${playerId}
 and r.category='alliance' and r.payload->>'allianceId'=${allianceId}
 and coalesce(r.payload->>'kind','')<>'leadership'`);
 await tx.execute(sql`delete from alliance_conversation_participants p using alliance_conversations c
 where p.conversation_id=c.id and p.player_id=${playerId} and c.alliance_id=${allianceId}`);
}
