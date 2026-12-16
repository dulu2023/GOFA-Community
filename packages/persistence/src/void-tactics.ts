import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { BattleReportSchema, type BattleReport } from '@gofa/contracts';
import type { Database } from './db.js';
import { fleetOrders, planets, reports, reportParticipants, outboxEvents, voidTacticalPlans } from './schema.js';

type Tx=Parameters<Parameters<Database['orm']['transaction']>[0]>[0];
export type VoidTacticalPlan=typeof voidTacticalPlans.$inferSelect;

export const voidProbeRules={
  minimumFleets:100,
  maximumFleets:200,
  ownForceDivisor:4,
  reportPollMs:60_000,
  reportWindowMs:90*60_000,
  reportMaxAgeMs:30*60_000,
  targetCooldownMs:30*60_000
} as const;

const cooldownEventId=(npcPlayerId:string,targetPlanetId:string)=>`void-probe-cooldown:${npcPlayerId}:${targetPlanetId}`;

/** Primary-key lookups preserve each target's cooldown when the next probe replaces the pending plan. */
export async function readVoidProbeCooldownTargets(tx:Tx,npcPlayerId:string,targetPlanetIds:string[],now:Date):Promise<Set<string>>{
  if(!targetPlanetIds.length)return new Set();
  const rows=await tx.select({targetPlanetId:outboxEvents.entityId,payload:outboxEvents.payload}).from(outboxEvents)
    .where(inArray(outboxEvents.id,targetPlanetIds.map(id=>cooldownEventId(npcPlayerId,id))));
  return new Set(rows.filter(row=>typeof row.payload.cooldownUntil==='string'
    &&Date.parse(row.payload.cooldownUntil)>now.getTime()).map(row=>row.targetPlanetId));
}

/** The existing table stores one pending probe. No assets are reserved. */
export async function finishVoidAmbush(tx:Tx,plan:VoidTacticalPlan,now:Date,outcome:string):Promise<void>{
  const cooldownUntil=new Date(now.getTime()+voidProbeRules.targetCooldownMs);
  // A published internal marker is never delivered to clients. Its stable id is
  // indexed by the existing outbox primary key; no history scan or schema change.
  const marker={id:cooldownEventId(plan.npcPlayerId,plan.targetPlanetId),type:'void.probe-target-cooldown',
    entityId:plan.targetPlanetId,eventVersion:'void-probe-cooldown-1',
    payload:{npcPlayerId:plan.npcPlayerId,cooldownUntil:cooldownUntil.toISOString(),outcome},createdAt:now,publishedAt:now};
  await tx.insert(outboxEvents).values(marker).onConflictDoUpdate({target:outboxEvents.id,
    set:{payload:marker.payload,createdAt:now,publishedAt:now}});
  await tx.update(voidTacticalPlans).set({phase:'cooldown',reservedFleetIds:[],lastOutcome:outcome,
    cooldownUntil:new Date(now.getTime()+voidProbeRules.targetCooldownMs),updatedAt:now})
    .where(eq(voidTacticalPlans.npcPlayerId,plan.npcPlayerId));
}

/** Retire old lure plans through the controller, without rewriting their orders. */
export async function readVoidTacticalPlan(tx:Tx,npcPlayerId:string,now:Date):Promise<VoidTacticalPlan|undefined>{
  const [row]=await tx.select({plan:voidTacticalPlans,ownerId:planets.ownerId})
    .from(voidTacticalPlans).innerJoin(planets,eq(planets.id,voidTacticalPlans.targetPlanetId))
    .where(eq(voidTacticalPlans.npcPlayerId,npcPlayerId));
  if(!row)return undefined;
  const {plan}=row;
  const legacy=!plan.lastOutcome.startsWith('probe-');
  if(legacy||plan.phase==='observing'&&(plan.expiresAt<=now||row.ownerId!==plan.targetOwnerId)){
    const lastOutcome=legacy?'probe-legacy-lure-retired':plan.expiresAt<=now?'probe-report-timeout':'probe-owner-changed';
    await finishVoidAmbush(tx,plan,now,lastOutcome);
    return {...plan,phase:'cooldown',reservedFleetIds:[],lastOutcome,
      cooldownUntil:new Date(now.getTime()+voidProbeRules.targetCooldownMs),updatedAt:now};
  }
  return plan;
}

export async function deferVoidObservation(tx:Tx,plan:VoidTacticalPlan,now:Date):Promise<void>{
  await tx.update(voidTacticalPlans).set({observeAfter:new Date(now.getTime()+voidProbeRules.reportPollMs),
    lastOutcome:'probe-awaiting-report',updatedAt:now}).where(and(eq(voidTacticalPlans.npcPlayerId,plan.npcPlayerId),
    eq(voidTacticalPlans.phase,'observing')));
}

export type VoidProbeReport={state:'pending'}|{state:'invalid';reason:string}
  |{state:'ready';report:BattleReport;probeFleetCount:number};

/** Only immutable battle reports visible to Void and belonging to THIS probe.
 * No target fleets, hangar, garrison, technology or active battle snapshot reads.
 */
export async function readVoidProbeReport(tx:Tx,plan:VoidTacticalPlan,now:Date):Promise<VoidProbeReport>{
  const ids=plan.baitOrderIds;
  if(ids.length<voidProbeRules.minimumFleets||ids.length>voidProbeRules.maximumFleets||new Set(ids).size!==ids.length)
    return {state:'invalid',reason:'probe-orders-invalid'};
  const orders=await tx.select({id:fleetOrders.id,fleetId:fleetOrders.fleetId,actorId:fleetOrders.actorId,
    targetPlanetId:fleetOrders.targetPlanetId,kind:fleetOrders.kind,status:fleetOrders.status,submittedAt:fleetOrders.submittedAt})
    .from(fleetOrders).where(inArray(fleetOrders.id,ids));
  if(orders.length!==ids.length||orders.some(order=>order.actorId!==plan.npcPlayerId
    ||order.targetPlanetId!==plan.targetPlanetId||order.kind!=='attack'||['failed','recalled'].includes(order.status)))
    return {state:'invalid',reason:'probe-orders-unavailable'};
  if(orders.some(order=>order.status!=='resolved'))return {state:'pending'};
  const submittedAt=new Date(Math.min(...orders.map(order=>order.submittedAt.getTime())));
  const visible=await tx.select({payload:reports.payload,createdAt:reports.createdAt}).from(reports)
    .innerJoin(reportParticipants,and(eq(reportParticipants.reportId,reports.id),eq(reportParticipants.playerId,plan.npcPlayerId),
      isNull(reportParticipants.deletedAt)))
    .where(and(eq(reports.category,'battle'),gte(reports.createdAt,submittedAt),
      sql`${reports.payload}->>'targetPlanetId'=${plan.targetPlanetId}`,
      sql`${reports.payload}->>'defenderId'=${plan.targetOwnerId}`))
    .orderBy(desc(reports.createdAt),desc(reports.id)).limit(voidProbeRules.maximumFleets);
  const orderIds=new Set(ids),fleetIds=new Set(orders.map(order=>order.fleetId)),covered=new Set<string>();
  const matches:BattleReport[]=[];
  for(const row of visible){
    const parsed=BattleReportSchema.safeParse(row.payload);
    if(!parsed.success)continue;
    const report=parsed.data;
    const attackers=(report.participants??[]).filter(participant=>participant.playerId===plan.npcPlayerId
      &&participant.side==='attacker'&&fleetIds.has(participant.fleetId));
    if(!attackers.length&&!(report.attackerId===plan.npcPlayerId&&orderIds.has(report.orderId)))continue;
    if(report.termination!=='completed')return {state:'invalid',reason:'probe-battle-interrupted'};
    if(row.createdAt>now||now.getTime()-row.createdAt.getTime()>voidProbeRules.reportMaxAgeMs)
      return {state:'invalid',reason:'probe-report-stale'};
    for(const attacker of attackers)covered.add(attacker.fleetId);
    const root=orders.find(order=>order.id===report.orderId);
    if(root&&report.attackerId===plan.npcPlayerId)covered.add(root.fleetId);
    matches.push(report);
  }
  // Admission can mark an order resolved before its battle has finished.
  // Every probe member needs a terminal report, including merged arrivals.
  if(covered.size!==fleetIds.size||!matches.length)return {state:'pending'};
  return {state:'ready',report:matches[0]!,probeFleetCount:ids.length};
}
