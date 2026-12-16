import {eq,inArray,sql} from "drizzle-orm";
import {playerActivity,voidNpcPlayers,type Database} from "@gofa/persistence";

export const PLAYER_INACTIVE_AFTER_MS=30*24*60*60*1000;
export function publicPlayerActivity(lastActiveAt:Date|null|undefined,isVoid:boolean,now:Date){
 return {npcFaction:isVoid?"void" as const:null,inactive:!isVoid&&!!lastActiveAt&&now.getTime()-lastActiveAt.getTime()>=PLAYER_INACTIVE_AFTER_MS};
}
export async function readPublicPlayerActivity(db:Pick<Database,"orm">,playerIds:readonly string[],now:Date){
 if(!playerIds.length)return new Map<string,ReturnType<typeof publicPlayerActivity>>();
 const [activity,npcs]=await Promise.all([
  db.orm.select().from(playerActivity).where(inArray(playerActivity.playerId,[...playerIds])),
  db.orm.select({playerId:voidNpcPlayers.playerId}).from(voidNpcPlayers).where(inArray(voidNpcPlayers.playerId,[...playerIds]))
 ]);
 const timestamps=new Map(activity.map(row=>[row.playerId,row.lastActiveAt]));
 const npcIds=new Set(npcs.map(row=>row.playerId));
 return new Map(playerIds.map(id=>[id,publicPlayerActivity(timestamps.get(id),npcIds.has(id),now)]));
}
export async function recordPlayerActivity(db:Database,playerId:string,now:Date){
 const [npc]=await db.orm.select({id:voidNpcPlayers.playerId}).from(voidNpcPlayers).where(eq(voidNpcPlayers.playerId,playerId));
 if(npc)return;
 await db.orm.insert(playerActivity).values({playerId,lastActiveAt:now}).onConflictDoUpdate({
  target:playerActivity.playerId,set:{lastActiveAt:now},
  setWhere:sql`${playerActivity.lastActiveAt} <= ${new Date(now.getTime()-300_000).toISOString()}`
 });
}
