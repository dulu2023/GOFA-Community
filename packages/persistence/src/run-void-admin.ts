import { eq } from 'drizzle-orm';
import { createDatabase } from './db.js';
import {
  assertVoidFortressPlanHash,
  planVoidFortressRegion,
  provisionVoidFaction,
  provisionVoidFortressRegion,
  tickVoidProduction,
  VOID_NPC_PLAYER_ID
} from './void-npc.js';
import { planets,systems,voidNpcPlayers,voidOutposts } from './schema.js';

const command=process.argv[2];
if(!['enable','disable','status','fortress-plan','fortress-apply'].includes(command??''))throw new Error('Usage: run-void-admin.ts enable|disable|status|fortress-plan|fortress-apply <reviewed-plan-hash>');
if(command==='fortress-plan'){
  const {plan,planHash}=planVoidFortressRegion();
  process.stdout.write(JSON.stringify({planHash,version:plan.version,systems:plan.systems.length,
    planets:plan.systems.reduce((sum,system)=>sum+system.planets.length,0)})+'\n');
  process.exit(0);
}
if(command==='fortress-apply'){
  const reviewedPlanHash=process.argv[3];
  if(!reviewedPlanHash)throw new Error('fortress-apply requires the reviewed plan hash');
  // Validate before opening the database so a typo cannot partially provision
  // the faction or rewrite legacy alliance state.
  assertVoidFortressPlanHash(reviewedPlanHash);
}
if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL is required');
const db=createDatabase(process.env.DATABASE_URL,{max:2});
try{
 const now=new Date();
 let fortressResult:Awaited<ReturnType<typeof provisionVoidFortressRegion>>|undefined;
 if(command==='fortress-apply'){
   const reviewedPlanHash=process.argv[3];
   if(!reviewedPlanHash)throw new Error('fortress-apply requires the reviewed plan hash');
   await provisionVoidFaction(db,now);
   fortressResult=await provisionVoidFortressRegion(db,{now,reviewedPlanHash});
 }
 if(command==='enable')await provisionVoidFaction(db,now);
 if(command==='enable'||command==='disable')await db.orm.transaction(async tx=>{
   await tx.execute((await import('drizzle-orm')).sql`select pg_advisory_xact_lock(19870121)`);
   const [npc]=await tx.select().from(voidNpcPlayers).where(eq(voidNpcPlayers.playerId,VOID_NPC_PLAYER_ID));
   if(npc&&npc.enabled!==(command==='enable')){
     await tx.update(voidNpcPlayers).set({enabled:command==='enable'}).where(eq(voidNpcPlayers.playerId,VOID_NPC_PLAYER_ID));
     await tx.update(voidOutposts).set({productionAt:now}).where(eq(voidOutposts.npcPlayerId,VOID_NPC_PLAYER_ID));
   }
 });
 if(command==='enable')await tickVoidProduction(db,now);
 const [npc]=await db.orm.select({enabled:voidNpcPlayers.enabled}).from(voidNpcPlayers).where(eq(voidNpcPlayers.playerId,VOID_NPC_PLAYER_ID));
 const bases=await db.orm.select({planet:planets.name,system:systems.name,x:systems.x,y:systems.y,ownerId:planets.ownerId,lostAt:voidOutposts.lostAt})
   .from(voidOutposts).innerJoin(planets,eq(planets.id,voidOutposts.planetId)).innerJoin(systems,eq(systems.id,planets.systemId));
 process.stdout.write(JSON.stringify({enabled:npc?.enabled??false,fortressResult,outposts:bases})+'\n');
}finally{await db.close();}
