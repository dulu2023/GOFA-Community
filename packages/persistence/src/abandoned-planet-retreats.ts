import { createGameEventId } from "./game-events.js";
import { randomUUID } from 'node:crypto';
import {activeShieldPlanetIds,originHasActiveShield,enqueueShieldVisitors} from './dispatch-shield.js';
import { asc, eq, sql } from 'drizzle-orm';
import { resolveForcedReturnDestination } from '@gofa/domain';
import { buildCommanderReturnTravelPlan } from './commander-travel.js';
import { travelRules } from '@gofa/content/travel-rules';
import { mothershipRules } from '@gofa/content/mothership-rules';
import type { Database } from './db.js';
import { dueJobs, fleets, fleetShips, fleetOrders, fleetOrderLegs, fleetOrderUnits, planets, systems } from './schema.js';
import { lockAllianceGovernanceShared } from './alliance-lock.js';
import { lockAllianceDiplomacyRelation } from './fleet-travel.js';
import { appendGameEvent, toGameEventEnvelope } from './game-events.js';

/** Repair old stranded fleets and complete durable HQ-abandonment intents.
 * Never wait for a planet lock while holding a fleet lock: combat can hold
 * those locks in the opposite order. Contention retries on the next tick. */
export async function settleAbandonedPlanetRetreats(db:Database,now:Date) {
  // Also repair already-active shields and planned activation deadlines when
  // the activation job is delayed. The durable intent survives shield expiry.
  const shielded=await db.orm.transaction(tx=>activeShieldPlanetIds(tx,now));
  for(const id of shielded){
    try {await db.orm.transaction(async tx=>{
      const [planet]=await tx.select().from(planets).where(eq(planets.id,id)).for('update',{noWait:true});
      if(planet?.ownerId && await originHasActiveShield(tx,id,now))
        await enqueueShieldVisitors(tx,id,planet.ownerId,now);
    });}catch(error){
      const code=(error as {code?:string;cause?:{code?:string}}).cause?.code??(error as {code?:string}).code;
      if(code!=='55P03'&&code!=='40P01')throw error;
    }
  }
  await db.orm.execute(sql`insert into abandoned_planet_retreats(fleet_id,planet_id,created_at)
    select f.id,p.id,${now.toISOString()}::timestamptz from fleets f join planets p on p.id=f.stationed_planet_id
    where (p.owner_id is null or (p.owner_id <> f.owner_id and not exists (
      select 1 from alliance_members fleet_member
      join alliance_members planet_member on planet_member.player_id=p.owner_id
      left join alliance_relations relation on relation.from_alliance_id=fleet_member.alliance_id
        and relation.to_alliance_id=planet_member.alliance_id
      where fleet_member.player_id=f.owner_id
        and (fleet_member.alliance_id=planet_member.alliance_id or relation.relation='friendly')
    ))) and f.status='idle'
    on conflict(fleet_id) do nothing`);
  const pending=await db.orm.execute(sql`select fleet_id from abandoned_planet_retreats order by created_at,fleet_id`);
  let changed=0;
  for(const item of pending) {
    try { changed+=await db.orm.transaction(async tx=>{
      // Foreign keys can also acquire locks (for example the order actor).
      // Bound those waits and retry the durable intent on the next tick.
      await tx.execute(sql`set local lock_timeout='100ms'`);
      await lockAllianceGovernanceShared(tx);
      const id=item.fleet_id as string;
      const [fleet]=await tx.select().from(fleets).where(eq(fleets.id,id)).for('update',{noWait:true});
      const [intent]=await tx.execute(sql`select planet_id from abandoned_planet_retreats where fleet_id=${id} for update`);
      if(!intent)return 0;
      const clear=()=>tx.execute(sql`delete from abandoned_planet_retreats where fleet_id=${id}`);
      if(!fleet||fleet.status==='destroyed'||fleet.status==='docked'){await clear();return 0;}
      const [source]=await tx.select().from(planets).where(eq(planets.id,intent.planet_id as string)).for('update',{noWait:true});
      if(!source){await clear();return 0;}
      const battle=await tx.execute(sql`select 1 from battle_engagements e where e.status='active' and
        (e.attacker_fleet_id=${id} or e.defender_fleet_ids @> ${JSON.stringify([id])}::jsonb or exists
        (select 1 from battle_engagement_participants p where p.engagement_id=e.id and p.fleet_id=${id} and p.terminal_action is null)) limit 1`);
      if(battle.length)return 0;
      const busy=await tx.execute(sql`select 1 where exists(select 1 from fleet_orders where fleet_id=${id} and status in ('scheduled','resolving'))
        or exists(select 1 from scan_missions where fleet_id=${id} and status in ('outbound','executing','returning'))
        or exists(select 1 from coordinated_attack_entries where fleet_id=${id} and status in ('joined','locked','resolving'))`);
      if(busy.length||fleet.status!=='idle')return 0;
      const relation=await lockAllianceDiplomacyRelation(tx,fleet.ownerId,source.ownerId);
      if(fleet.systemId!==source.systemId||(fleet.stationedPlanetId!==null&&fleet.stationedPlanetId!==source.id)){await clear();return 0;}
      if(['own','alliance-member','friendly'].includes(relation)){
        if(fleet.stationedPlanetId===null){
          await tx.update(fleets).set({stationedPlanetId:source.id,currentTargetId:null,dueAt:null}).where(eq(fleets.id,id));
          await appendGameEvent(tx,toGameEventEnvelope({id: createGameEventId(),type:'fleet.changed',entityId:id,eventVersion:'fleet-changed-1',payload:{fleetId:id}}));
        }
        await clear();return fleet.stationedPlanetId===null?1:0;
      }
      const [world,stars,ships]=await Promise.all([tx.select().from(planets).orderBy(asc(planets.id)),tx.select().from(systems),tx.select().from(fleetShips).where(eq(fleetShips.fleetId,id))]);
      const starById=new Map(stars.map(s=>[s.id,s]));
      const star=starById.get(source.systemId)!;
      const position={systemId:star.id,x:star.x,y:star.y};
      const shielded=await activeShieldPlanetIds(tx,now);
      const hasOpenOwned=world.some(p=>p.ownerId===fleet.ownerId&&!shielded.has(p.id));
      const destination=resolveForcedReturnDestination({ownerId:fleet.ownerId,originPlanetId:null,currentPosition:position,
        planets:world.map(p=>({id:p.id,ownerId:p.ownerId,x:starById.get(p.systemId)!.x,y:starById.get(p.systemId)!.y,isEligible:!hasOpenOwned||!shielded.has(p.id)}))});
      if(destination.kind==='soft_destroy'){
        // Explicitly retain the existing no-owned-destination rule.
        await tx.update(fleets).set({status:'destroyed',systemId:null,stationedPlanetId:null,currentTargetId:null,dueAt:null,
          troops:0,cargoMetal:0,cargoGas:0,cargoCrystal:0,cargoSpyDrones:0,harborOwnerId:null,harborBerthCost:null,harborRuleVersion:null}).where(eq(fleets.id,id));
        await tx.delete(fleetShips).where(eq(fleetShips.fleetId,id));
      }else{
        const [target]=await tx.select().from(planets).where(eq(planets.id,destination.destinationPlanetId)).for('update',{noWait:true});
        if(target?.ownerId!==fleet.ownerId)return 0;
        const plan=await buildCommanderReturnTravelPlan(tx,fleet.ownerId,{currentPosition:position,targetPlanetId:target.id,systems:stars,planets:world,travelRules,returnSpeedMultiplier:mothershipRules.forcedReturnSpeedMultiplier});
        const orderId=randomUUID(),dueAt=new Date(now.getTime()+plan.totalDurationMs);
        await tx.insert(fleetOrders).values({id:orderId,fleetId:id,actorId:fleet.ownerId,kind:'return',originPlanetId:null,targetPlanetId:target.id,
          submittedAt:now,dueAt,status:'scheduled',idempotencyKey:`abandonment-return:${orderId}`,battleRuleVersion:'slice-battle-1',travelRuleVersion:travelRules.ruleVersion,seed:orderId});
        await tx.insert(fleetOrderLegs).values(plan.legs.map((l,sequence)=>({orderId,sequence,mode:l.mode,fromSystemId:l.fromSystemId,toSystemId:l.toSystemId,viaPlanetId:l.viaPlanetId,durationMs:l.durationMs,startProgressPpm:Math.round(l.startProgress*1e6),endProgressPpm:Math.round(l.endProgress*1e6)})));
        const units=[...ships.map(s=>({orderId,unitType:`ship:${s.shipModel}`,count:s.count})),{orderId,unitType:'troops',count:fleet.troops},
          ...['metal','gas','crystal','spyDrones'].map((r,i)=>({orderId,unitType:`cargo:${r}`,count:[fleet.cargoMetal,fleet.cargoGas,fleet.cargoCrystal,fleet.cargoSpyDrones][i]!}))].filter(u=>u.count>0);
        if(units.length)await tx.insert(fleetOrderUnits).values(units);
        await tx.insert(dueJobs).values({id:randomUUID(),kind:'return',entityId:orderId,dueAt,status:'scheduled'});
        await tx.update(fleets).set({status:'traveling',stationedPlanetId:null,currentTargetId:target.id,dueAt,harborOwnerId:null,harborBerthCost:null,harborRuleVersion:null}).where(eq(fleets.id,id));
      }
      await appendGameEvent(tx,toGameEventEnvelope({id: createGameEventId(),type:'fleet.changed',entityId:id,eventVersion:'fleet-changed-1',payload:{fleetId:id}}));
      await clear();return 1;
    }); }catch(error){
      const code=(error as {code?:string;cause?:{code?:string}}).cause?.code??(error as {code?:string}).code;
      if(code!=='55P03'&&code!=='40P01')throw error;
    }
  }
  return changed;
}
