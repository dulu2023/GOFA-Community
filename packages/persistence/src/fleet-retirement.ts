import { createGameEventId } from "./game-events.js";
import {createHash,randomUUID} from 'node:crypto';
import {and,eq,inArray,or,sql} from 'drizzle-orm';
import {stableJson,FleetRetirementManifestSchema,FleetRetireReceiptSchema,type FleetRetireRequest} from '@gofa/contracts';
import type {Database} from './db.js';
import {FleetCommandError} from './fleet-command-error.js';
import {lockFleetCommand} from './fleet-travel.js';
import {lockFleetGroupOwner} from './fleet-groups.js';
import {appendGameEvents} from './game-events.js';
import {fleets,fleetShips,fleetOrders,fleetGroupMembers,processedCommands,battleEngagements,battleEngagementParticipants,coordinatedAttackEntries,scanMissions} from './schema.js';

const normalized=(value:unknown)=>{
 const manifest=FleetRetirementManifestSchema.strip().parse(value);
 return {...manifest,spyDrones:manifest.spyDrones??0,ships:Object.fromEntries(Object.entries(manifest.ships).filter(([,count])=>count>0).sort(([a],[b])=>a.localeCompare(b)))};
};
const digest=(value:unknown)=>createHash('sha256').update(stableJson(value)).digest('hex');
export async function retireFleet(database:Database,input:{actorId:string;fleetId:string;request:FleetRetireRequest;now:Date}){
 return database.orm.transaction(async tx=>{
  await lockFleetGroupOwner(tx,input.actorId);
  await lockFleetCommand(tx,input.fleetId);
  const [fleet]=await tx.select().from(fleets).where(eq(fleets.id,input.fleetId)).for('update');
  if(!fleet)throw new FleetCommandError(404,'FLEET_NOT_FOUND','航母不存在');
  if(fleet.ownerId!==input.actorId)throw new FleetCommandError(403,'FLEET_NOT_OWNED','无法删除他人的航母');
  const expected=normalized(input.request.expected);
  const requestFingerprint=digest({fleetId:input.fleetId,expected});
  const [previous]=await tx.select().from(processedCommands).where(eq(processedCommands.idempotencyKey,input.request.idempotencyKey));
  if(previous){
   if(previous.actorId!==input.actorId||previous.responseVersion!=='fleet-retired-1'||previous.response.requestFingerprint!==requestFingerprint)throw new FleetCommandError(409,'IDEMPOTENCY_CONFLICT','重复命令的内容不一致');
   return FleetRetireReceiptSchema.parse(previous.response.result);
  }
  if(fleet.status!=='idle')throw new FleetCommandError(409,'FLEET_NOT_IDLE','只能删除未航行、未停泊安全港的空闲航母');
  const activeOrders=await tx.select({id:fleetOrders.id}).from(fleetOrders).where(and(eq(fleetOrders.fleetId,fleet.id),inArray(fleetOrders.status,['scheduled','resolving']))).limit(1);
  const coordinated=await tx.select({id:coordinatedAttackEntries.id}).from(coordinatedAttackEntries).where(and(eq(coordinatedAttackEntries.fleetId,fleet.id),inArray(coordinatedAttackEntries.status,['joined','locked','resolving']))).limit(1);
  const missions=await tx.select({id:scanMissions.id}).from(scanMissions).where(and(eq(scanMissions.fleetId,fleet.id),inArray(scanMissions.status,['outbound','executing','returning']))).limit(1);
  const battles=await tx.select({id:battleEngagements.id}).from(battleEngagements).where(and(eq(battleEngagements.status,'active'),or(eq(battleEngagements.attackerFleetId,fleet.id),sql`${battleEngagements.defenderFleetIds} @> ${JSON.stringify([fleet.id])}::jsonb`))).limit(1);
  const participants=await tx.select({id:battleEngagements.id}).from(battleEngagementParticipants).innerJoin(battleEngagements,eq(battleEngagements.id,battleEngagementParticipants.engagementId)).where(and(eq(battleEngagementParticipants.fleetId,fleet.id),eq(battleEngagements.status,'active'))).limit(1);
  if(activeOrders.length||coordinated.length||missions.length||battles.length||participants.length)throw new FleetCommandError(409,'FLEET_ALREADY_COMMITTED','航母正在执行任务或参战，不能删除');
  const ships=await tx.select().from(fleetShips).where(eq(fleetShips.fleetId,fleet.id)).for('update');
  const lost=normalized({...fleet,ships:Object.fromEntries(ships.map(s=>[s.shipModel,s.count])),spyDrones:fleet.cargoSpyDrones,cargo:{metal:fleet.cargoMetal,gas:fleet.cargoGas,crystal:fleet.cargoCrystal}});
  if(digest(lost)!==digest(expected))throw new FleetCommandError(409,'FLEET_LOADOUT_VERSION_STALE','航母内容已变化，请重新核对删除清单');
  // Keep the fleet row and all historical references. No refunds or XP.
  await tx.update(fleets).set({status:'destroyed',capacity:0,carrierLevel:0,carrierGodstoneType:null,avoidCombat:false,troops:0,cargoSpyDrones:0,cargoMetal:0,cargoGas:0,cargoCrystal:0,stationedPlanetId:null,systemId:null,currentTargetId:null,dueAt:null,harborOwnerId:null,harborBerthCost:null,harborRuleVersion:null}).where(eq(fleets.id,fleet.id));
  await tx.delete(fleetShips).where(eq(fleetShips.fleetId,fleet.id));
  await tx.delete(fleetGroupMembers).where(eq(fleetGroupMembers.fleetId,fleet.id));
  const result=FleetRetireReceiptSchema.parse({version:'fleet-retired-1',fleetId:fleet.id,retiredAt:input.now.toISOString(),lost});
  await tx.insert(processedCommands).values({idempotencyKey:input.request.idempotencyKey,actorId:input.actorId,responseVersion:'fleet-retired-1',response:{requestFingerprint,result}});
  await appendGameEvents(tx,[{id: createGameEventId(),type:'fleet.changed',entityId:fleet.id,eventVersion:'fleet-changed-1',payload:{fleetId:fleet.id}}]);
  return result;
 });
}
