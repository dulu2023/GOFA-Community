import {BATTLE_WINDOW_MS,battleWindowAt} from '@gofa/domain';
import {
  attackDispatchBatchId,
  battleEngagements,
  dueJobs,
  fleetDispatchBatches,
  fleetDispatchBatchOrders,
  fleetOrders,
  hasCurrentJobLease,
  latestBatchAttackArrivalAt,
  type Database
} from '@gofa/persistence';
import {and,asc,eq,inArray,lte,ne,notInArray,sql} from 'drizzle-orm';

type Tx=Parameters<Parameters<Database['orm']['transaction']>[0]>[0];
type ArrivalInput={jobId:string;orderId:string;expectedLeaseUntil:Date;now:Date};
export type JobLeaseBinding={kind:string;entityId:string};
type LeaseJob=Pick<typeof dueJobs.$inferSelect,'status'|'leaseUntil'|'kind'|'entityId'>;

export function hasCurrentJobLeaseFor<T extends LeaseJob>(
  job:T|null|undefined,
  expectedLeaseUntil:Date,
  now:Date,
  binding:JobLeaseBinding
):job is T&{leaseUntil:Date}{
  return hasCurrentJobLease(job,expectedLeaseUntil,now)
    &&job.kind===binding.kind
    &&job.entityId===binding.entityId;
}

// Always before job, fleet, planet and engagement row locks. Both arrival and
// phase handlers use this boundary, including friendly arrivals after a tick.
export async function lockBattleTarget(tx:Tx,targetId:string){
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'battle-window:'+targetId},0))`);
}

export async function deferBattleJob(
  tx:Tx,
  input:Pick<ArrivalInput,'jobId'|'expectedLeaseUntil'|'now'>&Partial<Pick<ArrivalInput,'orderId'>>,
  until?:Date,
  binding?:JobLeaseBinding
){
  await tx.update(dueJobs).set({status:'scheduled',leaseUntil:null,
    retryAfter:until??new Date(input.now.getTime()+500),attempts:sql`greatest(0,${dueJobs.attempts}-1)`
  }).where(and(
    eq(dueJobs.id,input.jobId),
    eq(dueJobs.status,'resolving'),
    eq(dueJobs.leaseUntil,input.expectedLeaseUntil),
    binding?eq(dueJobs.kind,binding.kind):undefined,
    binding?eq(dueJobs.entityId,binding.entityId):input.orderId?eq(dueJobs.entityId,input.orderId):undefined
  ));
}

export async function hasPendingTargetArrival(tx:Tx,targetId:string,kinds:string[],cutoff:Date,exceptId?:string|readonly string[]){
  const excludedIds = exceptId === undefined
    ? []
    : typeof exceptId==='string' ? [exceptId] : [...exceptId];
  const pending = tx.select({
    battleBatchId: sql<string | null>`case when ${fleetOrders.kind} = 'attack'
      then ${attackDispatchBatchId(fleetOrders.id)} end`.as('battle_batch_id')
  }).from(fleetOrders)
    .innerJoin(dueJobs,and(eq(dueJobs.entityId,fleetOrders.id),eq(dueJobs.kind,fleetOrders.kind)))
    .where(and(eq(fleetOrders.targetPlanetId,targetId),inArray(fleetOrders.kind,kinds),
      eq(fleetOrders.status,'scheduled'),lte(fleetOrders.dueAt,cutoff),
      lte(dueJobs.dueAt,cutoff),inArray(dueJobs.status,['scheduled','resolving']),
      excludedIds.length===1?ne(fleetOrders.id,excludedIds[0]!):undefined,
      excludedIds.length>1?notInArray(fleetOrders.id,excludedIds):undefined));
  // Resolve the timing of each synchronized batch once, even if thousands of
  // its earlier members match the raw arrival cutoff.
  if(kinds.includes('attack')){
    const distinctBatches = tx.selectDistinct({battleBatchId: sql`battle_batch_id`})
      .from(pending.as('pending_arrivals'));
    const encodedCutoff = sql.param(cutoff, fleetOrders.dueAt);
    const [row] = await tx.execute(sql`with pending_attack_batches as materialized (${distinctBatches})
      select 1 from pending_attack_batches
      where coalesce(${latestBatchAttackArrivalAt(
        sql`pending_attack_batches.battle_batch_id`, sql`${targetId}`
      )}, ${encodedCutoff}) <= ${encodedCutoff}
      limit 1`);
    return row!==undefined;
  }
  const [row] = await pending.limit(1);
  return row!==undefined;
}

export async function hasOlderTargetAttack(tx:Tx,targetId:string,combatAt:Date,exceptId?:string|readonly string[]){
  return hasPendingTargetArrival(tx,targetId,['attack'],
    new Date(battleWindowAt(combatAt.getTime())-BATTLE_WINDOW_MS),exceptId);
}

export async function attackBatchCombatContext(
  tx:Tx,
  order:typeof fleetOrders.$inferSelect
):Promise<{combatAt:Date;memberOrderIds:string[]}> {
  const [normalizedBatch] = await tx.select({
    id: fleetDispatchBatches.id,
    orderIds: fleetDispatchBatches.orderIds,
    syncMode: fleetDispatchBatches.syncMode
  }).from(fleetDispatchBatchOrders)
    .innerJoin(fleetDispatchBatches,eq(fleetDispatchBatches.id,fleetDispatchBatchOrders.batchId))
    .where(and(
      eq(fleetDispatchBatchOrders.orderId,order.id),
      eq(fleetDispatchBatches.kind,'attack')
    ))
    .orderBy(asc(fleetDispatchBatches.id))
    .limit(1);
  // A normalized independent member has no cross-window synchronization.
  // Its unique membership is authoritative; scanning every historical JSON
  // batch here only to rediscover that fact adds work to battle admission.
  if (normalizedBatch?.syncMode === 'independent') {
    return {combatAt:new Date(battleWindowAt(order.dueAt.getTime())),memberOrderIds:[order.id]};
  }
  const [legacyBatch] = normalizedBatch ? [] : await tx.select({
    id: fleetDispatchBatches.id,
    orderIds: fleetDispatchBatches.orderIds
  }).from(fleetDispatchBatches)
    .where(and(
      eq(fleetDispatchBatches.kind,'attack'),
      eq(fleetDispatchBatches.syncMode,'slowest'),
      sql`${fleetDispatchBatches.orderIds} ? ${order.id}`
    ))
    .orderBy(asc(fleetDispatchBatches.id))
    .limit(1);
  const batch = normalizedBatch ?? legacyBatch;
  if (!batch) {
    return {combatAt:new Date(battleWindowAt(order.dueAt.getTime())),memberOrderIds:[order.id]};
  }
  const normalizedMembers = await tx.select({orderId:fleetDispatchBatchOrders.orderId})
    .from(fleetDispatchBatchOrders)
    .where(eq(fleetDispatchBatchOrders.batchId,batch.id))
    .orderBy(asc(fleetDispatchBatchOrders.orderId));
  const candidateIds=[...new Set([
    ...batch.orderIds,
    ...normalizedMembers.map(member=>member.orderId)
  ])];
  const activeMembers = await tx.select({id:fleetOrders.id,dueAt:fleetOrders.dueAt})
    .from(fleetOrders)
    .where(and(
      inArray(fleetOrders.id,candidateIds),
      eq(fleetOrders.kind,'attack'),
      eq(fleetOrders.targetPlanetId,order.targetPlanetId),
      inArray(fleetOrders.status,['scheduled','resolving'])
    ))
    .orderBy(asc(fleetOrders.id));
  const members=activeMembers.length>0?activeMembers:[{id:order.id,dueAt:order.dueAt}];
  return {
    combatAt:new Date(members.reduce(
      (latest,member)=>Math.max(latest,battleWindowAt(member.dueAt.getTime())),
      battleWindowAt(order.dueAt.getTime())
    )),
    memberOrderIds:members.map(member=>member.id)
  };
}

export type PreparedBattleWindowArrival = {
  targetPlanetId: string;
  attackContext: { combatAt: Date; memberOrderIds: string[] } | null;
};

/** True means caller may continue; false has either fenced stale work or
 * released its own lease. A normal wait is not a failed attempt. */
export async function prepareBattleWindowArrival(
  tx:Tx,
  input:ArrivalInput,
  expectedKind?:string
):Promise<PreparedBattleWindowArrival|null>{
  const [peek]=await tx.select().from(fleetOrders).where(eq(fleetOrders.id,input.orderId));
  if(!peek)throw new Error(`Fleet order not found: ${input.orderId}`);
  if(expectedKind!==undefined&&peek.kind!==expectedKind)throw new Error(`Not a ${expectedKind} order: ${peek.id}`);
  const binding={kind:expectedKind??peek.kind,entityId:input.orderId};
  await lockBattleTarget(tx,peek.targetPlanetId);
  const [job]=await tx.select().from(dueJobs).where(eq(dueJobs.id,input.jobId));
  if(!hasCurrentJobLeaseFor(job,input.expectedLeaseUntil,input.now,binding))return null;
  const [order]=await tx.select().from(fleetOrders).where(eq(fleetOrders.id,input.orderId));
  if(!order || !['scheduled','resolving'].includes(order.status))return {
    targetPlanetId:peek.targetPlanetId,
    attackContext:null
  };
  if(order.kind!==binding.kind)throw new Error(`Not a ${binding.kind} order: ${order.id}`);
  if(order.targetPlanetId!==peek.targetPlanetId){await deferBattleJob(tx,input,undefined,binding);return null;}
  const attack=order.kind==='attack';
  const attackContext=attack?await attackBatchCombatContext(tx,order):null;
  const window=attackContext?.combatAt.getTime()??order.dueAt.getTime();
  if(window>input.now.getTime()){
    await deferBattleJob(tx,input,new Date(window),binding);return null;
  }
  const [active]=await tx.select().from(battleEngagements).where(and(
    eq(battleEngagements.targetPlanetId,order.targetPlanetId),eq(battleEngagements.status,'active')));
  // Legacy active battles keep their frozen rules. No new cohort is merged.
  if(active&&(!attack||active.combatAt?.getTime()!==window)){
    await deferBattleJob(tx,input,undefined,binding);return null;
  }
  if(await hasOlderTargetAttack(tx,order.targetPlanetId,new Date(window),attackContext?.memberOrderIds??order.id)){
    await deferBattleJob(tx,input,undefined,binding);return null;
  }
  if(attack&&!active){
    const reinforcements=await hasPendingTargetArrival(tx,order.targetPlanetId,
      ['station','transfer','transport','return'],new Date(window));
    if(reinforcements){await deferBattleJob(tx,input,undefined,binding);return null;}
  }
  return {targetPlanetId:order.targetPlanetId,attackContext};
}
