import { createGameEventId } from "./game-events.js";
import {randomUUID} from 'node:crypto';
import {activeShieldPlanetIds} from './dispatch-shield.js';
import {and,asc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {resolveForcedReturnDestination,travelPositionAt} from '@gofa/domain';
import {buildCommanderReturnTravelPlan} from './commander-travel.js';
import {TravelPlanSchema} from '@gofa/contracts';
import {travelRules} from '@gofa/content/travel-rules';
import {mothershipRules} from '@gofa/content/mothership-rules';
import type {Database} from './db.js';
import {allianceMembers,allianceRelations,battleEngagements,battleEngagementParticipants,coordinatedAttackEntries,dueJobs,fleets,fleetShips,fleetOrders,fleetOrderLegs,fleetOrderUnits,planets,systems} from './schema.js';
import {appendGameEvent,toGameEventEnvelope} from './game-events.js';
import {lockAllianceGovernanceShared} from './alliance-lock.js';
type Tx=Parameters<Parameters<Database['orm']['transaction']>[0]>[0];

/** Caller holds exclusive governance lock. Keep history and assets; only end
 * now-illegal foreign stationing/relay orders, never ordinary attacks/cargo. */
export async function retreatAfterAllianceDissolution(tx:Tx,formerMembers:string[],now:Date,deferred?:{fleetId:string;planetId:string}){
 if(!formerMembers.length)return;
 const former=new Set(formerMembers);
 const [world,stars,members,relations]=await Promise.all([tx.select().from(planets),tx.select().from(systems),tx.select().from(allianceMembers),tx.select().from(allianceRelations)]);
 const byPlanet=new Map(world.map(p=>[p.id,p])),byStar=new Map(stars.map(s=>[s.id,s]));
 const alliances=new Map(members.map(m=>[m.playerId,m.allianceId]));
 const permitted=(owner:string,target:string|null)=>{
  if(owner===target)return true;if(!target)return false;
  const a=alliances.get(owner),b=alliances.get(target);
  return Boolean(a&&b&&(a===b||relations.some(r=>r.fromAllianceId===a&&r.toAllianceId===b&&r.relation==='friendly')));
 };
 const candidates=await tx.select().from(fleets).where(and(inArray(fleets.status,['idle','traveling','docked']),deferred?eq(fleets.id,deferred.fleetId):undefined)).orderBy(asc(fleets.id)).for('update');
 for(const fleet of candidates){
  const orders=await tx.select().from(fleetOrders).where(and(eq(fleetOrders.fleetId,fleet.id),inArray(fleetOrders.status,['scheduled','resolving']))).orderBy(asc(fleetOrders.id)).for('update');
  const stationed=fleet.stationedPlanetId?byPlanet.get(fleet.stationedPlanetId):deferred?byPlanet.get(deferred.planetId):undefined;
  let invalid=Boolean(stationed&&(former.has(fleet.ownerId)||former.has(stationed.ownerId??''))&&!permitted(fleet.ownerId,stationed.ownerId));
  let active=orders.find(o=>o.kind!=='return');
  let route:typeof fleetOrderLegs.$inferSelect[]=[];
  if(active){
   route=await tx.select().from(fleetOrderLegs).where(eq(fleetOrderLegs.orderId,active.id)).orderBy(asc(fleetOrderLegs.sequence));
   const target=byPlanet.get(active.targetPlanetId);
   invalid ||= Boolean(['station','transfer'].includes(active.kind)&&target&&(former.has(fleet.ownerId)||former.has(target.ownerId??''))&&!permitted(fleet.ownerId,target.ownerId));
   invalid ||= route.some(leg=>{const relay=leg.viaPlanetId?byPlanet.get(leg.viaPlanetId):undefined;return leg.mode==='jump'&&relay&&(former.has(fleet.ownerId)||former.has(relay.ownerId??''))&&!permitted(fleet.ownerId,relay.ownerId);});
  }
  const defenses=await tx.select({participant:battleEngagementParticipants,engagement:battleEngagements}).from(battleEngagementParticipants).innerJoin(battleEngagements,eq(battleEngagements.id,battleEngagementParticipants.engagementId)).where(and(eq(battleEngagementParticipants.fleetId,fleet.id),eq(battleEngagementParticipants.side,'defender'),isNull(battleEngagementParticipants.terminalAction),eq(battleEngagements.status,'active')));
  const invalidDefenses=defenses.filter(({engagement})=>{const target=byPlanet.get(engagement.targetPlanetId);return target&&(former.has(fleet.ownerId)||former.has(target.ownerId??''))&&!permitted(fleet.ownerId,target.ownerId);});
  // A fleet that is currently inside an active engagement must remain in that
  // engagement until the battle resolver finishes.  Dissolving an alliance
  // cannot create an out-of-band return order (that would remove the fleet
  // from the frozen battle snapshot and change the result).  The battle
  // settlement path will perform the normal return after resolution.
  invalid ||= invalidDefenses.length>0;
  if(!invalid)continue;
  const activeBattles=await tx.select().from(battleEngagements).where(and(eq(battleEngagements.status,'active'),sql`(${battleEngagements.attackerFleetId}=${fleet.id} or ${battleEngagements.defenderFleetIds} @> ${JSON.stringify([fleet.id])}::jsonb or exists(select 1 from battle_engagement_participants p where p.engagement_id=${battleEngagements.id} and p.fleet_id=${fleet.id} and p.terminal_action is null))`));
  if(activeBattles.length){
   await tx.execute(sql`insert into alliance_deferred_retreats(fleet_id,planet_id,former_owner_id,created_at) values(${fleet.id},${activeBattles[0]!.targetPlanetId},${byPlanet.get(activeBattles[0]!.targetPlanetId)?.ownerId ?? fleet.ownerId},${now.toISOString()}) on conflict(fleet_id) do nothing`);
   continue;
  }
  const location=stationed?.systemId??invalidDefenses.map(d=>byPlanet.get(d.engagement.targetPlanetId)?.systemId).find(Boolean)??fleet.systemId;
  const star=location?byStar.get(location):undefined;
  if(!star)throw new Error(`ALLIANCE_RETREAT_LOCATION_MISSING:${fleet.id}`);
  let position:ReturnType<typeof travelPositionAt>={systemId:star.id,x:star.x,y:star.y};
  if(active&&route.length&&fleet.status==='traveling'&&!invalidDefenses.length){
   const legs=route.map(l=>({...l,startProgress:l.startProgressPpm/1e6,endProgress:l.endProgressPpm/1e6}));
   const plan=TravelPlanSchema.parse({strategy:legs.every(l=>l.mode==='local')?'local':legs.some(l=>l.mode==='cruise')?'jump-then-cruise':'alliance-jump',legs,totalDurationMs:legs.reduce((n,l)=>n+l.durationMs,0)});
   position=travelPositionAt(plan,Math.max(0,now.getTime()-active.submittedAt.getTime()),stars);
  }
  const ships=await tx.select().from(fleetShips).where(eq(fleetShips.fleetId,fleet.id));
  // Do not mutate active battle participants here.  They are deliberately
  // left in the engagement so every remaining phase uses the original
  // snapshot.  Once the engagement is terminal, its normal participant
  // settlement schedules the return.
  if(orders.length){const ids=orders.map(o=>o.id);await tx.update(fleetOrders).set({status:'recalled'}).where(inArray(fleetOrders.id,ids));await tx.update(dueJobs).set({status:'resolved',leaseUntil:null}).where(inArray(dueJobs.entityId,ids));}
  await tx.update(coordinatedAttackEntries).set({status:'rejected'}).where(and(eq(coordinatedAttackEntries.fleetId,fleet.id),inArray(coordinatedAttackEntries.status,['joined','locked','resolving'])));
  const shielded=await activeShieldPlanetIds(tx,now);
  const hasOpenOwned=world.some(p=>p.ownerId===fleet.ownerId&&!shielded.has(p.id));
  const destination=resolveForcedReturnDestination({ownerId:fleet.ownerId,originPlanetId:null,currentPosition:position,planets:world.map(p=>({id:p.id,ownerId:p.ownerId,x:byStar.get(p.systemId)!.x,y:byStar.get(p.systemId)!.y,isEligible:!hasOpenOwned||!shielded.has(p.id)}))});
  if(destination.kind==='soft_destroy'){
   // No owned destination: safe free-space holding, NOT the legacy asset wipe.
   await tx.update(fleets).set({status:'idle',systemId:position.systemId??star.id,stationedPlanetId:null,currentTargetId:null,dueAt:null,harborOwnerId:null,harborBerthCost:null,harborRuleVersion:null}).where(eq(fleets.id,fleet.id));
  }else{
   const plan=await buildCommanderReturnTravelPlan(tx,fleet.ownerId,{currentPosition:position,targetPlanetId:destination.destinationPlanetId,systems:stars,planets:world,travelRules,returnSpeedMultiplier:mothershipRules.forcedReturnSpeedMultiplier});
   const id=randomUUID(),dueAt=new Date(now.getTime()+plan.totalDurationMs);
   await tx.insert(fleetOrders).values({id,fleetId:fleet.id,actorId:fleet.ownerId,kind:'return',originPlanetId:null,targetPlanetId:destination.destinationPlanetId,submittedAt:now,dueAt,status:'scheduled',idempotencyKey:`alliance-retreat:${id}`,battleRuleVersion:active?.battleRuleVersion??'slice-battle-1',travelRuleVersion:travelRules.ruleVersion,seed:id});
   await tx.insert(fleetOrderLegs).values(plan.legs.map((l,sequence)=>({orderId:id,sequence,mode:l.mode,fromSystemId:l.fromSystemId,toSystemId:l.toSystemId,viaPlanetId:l.viaPlanetId,durationMs:l.durationMs,startProgressPpm:Math.round(l.startProgress*1e6),endProgressPpm:Math.round(l.endProgress*1e6)})));
   const units=[...ships.map(s=>({orderId:id,unitType:`ship:${s.shipModel}`,count:s.count})),{orderId:id,unitType:'troops',count:fleet.troops},...(['metal','gas','crystal','spyDrones'] as const).map((r,i)=>({orderId:id,unitType:`cargo:${r}`,count:[fleet.cargoMetal,fleet.cargoGas,fleet.cargoCrystal,fleet.cargoSpyDrones][i]!}))].filter(u=>u.count>0);
   if(units.length)await tx.insert(fleetOrderUnits).values(units);
   await tx.insert(dueJobs).values({id:randomUUID(),kind:'return',entityId:id,dueAt,status:'scheduled'});
   await tx.update(fleets).set({status:'traveling',systemId:plan.legs[0]!.fromSystemId,stationedPlanetId:null,currentTargetId:destination.destinationPlanetId,dueAt,harborOwnerId:null,harborBerthCost:null,harborRuleVersion:null}).where(eq(fleets.id,fleet.id));
  }
  await appendGameEvent(tx,toGameEventEnvelope({id: createGameEventId(),type:'fleet.changed',entityId:fleet.id,eventVersion:'fleet-changed-1',payload:{fleetId:fleet.id}}));
 }
}

/** Durable retry path also covers shield/recovery interruption and worker restarts. */
export async function settleDeferredAllianceRetreats(db:Database,now:Date){
 const pending=await db.orm.execute(sql`select fleet_id from alliance_deferred_retreats order by created_at,fleet_id limit 100`);
 for(const item of pending)await db.orm.transaction(async tx=>{
  await lockAllianceGovernanceShared(tx);
  const [fleet]=await tx.select().from(fleets).where(eq(fleets.id,item.fleet_id as string)).for('update');
  const [record]=await tx.execute(sql`select planet_id,former_owner_id from alliance_deferred_retreats where fleet_id=${item.fleet_id as string} for update`);
  if(!fleet||!record)return;
  const active=await tx.execute(sql`select 1 from battle_engagements e where e.status='active' and (e.attacker_fleet_id=${fleet.id} or e.defender_fleet_ids @> ${JSON.stringify([fleet.id])}::jsonb or exists(select 1 from battle_engagement_participants p where p.engagement_id=e.id and p.fleet_id=${fleet.id} and p.terminal_action is null)) limit 1`);
  if(active.length)return;
  if(fleet.status!=='destroyed')await retreatAfterAllianceDissolution(tx,[record.former_owner_id as string],now,{fleetId:fleet.id,planetId:record.planet_id as string});
  await tx.execute(sql`delete from alliance_deferred_retreats where fleet_id=${fleet.id}`);
 });
}
