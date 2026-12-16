import { createGameEventId } from "./game-events.js";
import {createHash,randomUUID} from 'node:crypto';
import {eq,sql} from 'drizzle-orm';
import {RelicProductionCancelResponseSchema as cancelResult,RelicProductionAccelerateResponseSchema as accelerateResult,type RelicProductionControlResponse} from '@gofa/contracts';
import {quoteCreditAcceleration} from '@gofa/domain';
import type {Database} from './db.js';
import {DevelopmentJobClaimError} from './development-job-claims.js';
import {appendGameEvent,toGameEventEnvelope} from './game-events.js';
import {dueJobs,planetStructures,planets,players,processedCommands} from './schema.js';
import {GODSTONE_BY_CITADEL,manualRelicProductionEnabled} from './relic-production.js';

const fail=(code:string):never=>{throw new DevelopmentJobClaimError(code);};

/** Controls only pre-V5 free cycles. Keep their existing claim/zero-XP receipt. */
export async function controlRelicProduction(database:Database,input:{actorId:string;jobId:string;action:'cancel'|'accelerate';idempotencyKey:string;now():Date}) {
 const version=`relic-production-${input.action}-1`;
 const fingerprint=createHash('sha256').update(JSON.stringify([input.action,input.jobId,input.actorId])).digest('hex');
 try {
  return await database.orm.transaction(async tx=>{
   await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey},0))`);
   const [processed]=await tx.select().from(processedCommands).where(eq(processedCommands.idempotencyKey,input.idempotencyKey));
   if(processed){
    if(processed.actorId!==input.actorId||processed.responseVersion!==version||processed.response.requestFingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT');
    const parsed=(input.action==='cancel'?cancelResult:accelerateResult).safeParse(processed.response.result);
    if(!parsed.success||parsed.data.jobId!==input.jobId)fail('IDEMPOTENCY_CONFLICT');
    return parsed.data;
   }
   if(!manualRelicProductionEnabled())fail('RELIC_PRODUCTION_NOT_CONTROLLABLE');
   const [hint]=await tx.select().from(dueJobs).where(eq(dueJobs.id,input.jobId));
   if(!hint||hint.kind!=='relic_production')fail('DEVELOPMENT_JOB_NOT_FOUND');
   if(hint.actorId!==input.actorId)fail('DEVELOPMENT_JOB_FORBIDDEN');
   // Same order as claiming: player -> due job -> NOWAIT source locks.
   const [player]=await tx.select().from(players).where(eq(players.id,input.actorId)).for('update');
   if(!player)fail('DEVELOPMENT_JOB_FORBIDDEN');
   const [job]=await tx.select().from(dueJobs).where(eq(dueJobs.id,input.jobId)).for('update');
   if(!job||job.kind!=='relic_production')fail('DEVELOPMENT_JOB_NOT_FOUND');
   if(job.actorId!==input.actorId)fail('DEVELOPMENT_JOB_FORBIDDEN');
   if(job.status!=='scheduled'||job.leaseUntil!==null)fail('RELIC_PRODUCTION_NOT_CONTROLLABLE');
   const [structure]=await tx.select().from(planetStructures).where(eq(planetStructures.id,job.entityId)).for('update',{noWait:true});
   const [planet]=structure?await tx.select().from(planets).where(eq(planets.id,structure.planetId)).for('update',{noWait:true}):[];
   if(!structure||structure.type!=='citadelRelicCenter'||structure.level<1||structure.level>20||!planet||planet.ownerId!==input.actorId||planet.planetType!=='citadel'||!planet.citadelType||!Object.hasOwn(GODSTONE_BY_CITADEL,planet.citadelType))fail('RELIC_PRODUCTION_SOURCE_INVALID');
   // Request arrival time may precede another command that won the row lock.
   // Read the server clock only once the complete authoritative state is locked.
   const commandAt=input.now();
   if(!Number.isFinite(commandAt.getTime())||job.dueAt.getTime()<=commandAt.getTime())fail('RELIC_PRODUCTION_NOT_CONTROLLABLE');
   let result:RelicProductionControlResponse;
   if(input.action==='cancel'){
    await tx.update(dueJobs).set({status:'invalidated',invalidReason:'RELIC_PRODUCTION_CANCELLED',leaseUntil:null,retryAfter:null}).where(eq(dueJobs.id,job.id));
    // These cycles never charged resources. Do not refund reconstructed V5 costs.
    result={jobId:job.id,refunded:{metal:0,gas:0,crystal:0}};
   }else{
    const creditsSpent=quoteCreditAcceleration(job.dueAt.getTime()-commandAt.getTime());
    if(player.credits<creditsSpent)fail('INSUFFICIENT_CREDITS');
    await tx.update(players).set({credits:player.credits-creditsSpent}).where(eq(players.id,player.id));
    await tx.update(dueJobs).set({dueAt:commandAt,retryAfter:null,attempts:0}).where(eq(dueJobs.id,job.id));
    result={jobId:job.id,creditsSpent,creditsRemaining:player.credits-creditsSpent,completesAt:commandAt.toISOString()};
   }
   await appendGameEvent(tx,toGameEventEnvelope({id: createGameEventId(),type:'planet.changed',entityId:planet.id,eventVersion:'planet-changed-1',payload:{planetId:planet.id}}));
   await tx.insert(processedCommands).values({idempotencyKey:input.idempotencyKey,actorId:input.actorId,responseVersion:version,response:{requestFingerprint:fingerprint,result}});
   return result;
  });
 }catch(cause){
  let current:unknown=cause;
  for(let i=0;i<4&&current&&typeof current==='object';i++){
   if('code' in current&&current.code==='55P03')fail('RELIC_PRODUCTION_RETRY');
   current='cause' in current?current.cause:undefined;
  }
  throw cause;
 }
}
