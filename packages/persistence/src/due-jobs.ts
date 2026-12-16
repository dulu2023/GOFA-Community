import {
  and,
  asc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
  type SQLWrapper
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { BATTLE_WINDOW_MS } from "@gofa/domain";
import type { Database } from "./db.js";
import { battleEngagements, dueJobs, fleetDispatchBatches, fleetOrders, structureFunctionJobs } from "./schema.js";

export type DueJob = typeof dueJobs.$inferSelect;

export function attackDispatchBatchId(orderId: SQLWrapper): SQL<string | null> {
  return sql<string | null>`coalesce(
    (select membership.batch_id from fleet_dispatch_batch_orders as membership
     join fleet_dispatch_batches as normalized on normalized.id = membership.batch_id
     where membership.order_id = ${orderId} and normalized.kind = 'attack'),
    (select legacy.id from fleet_dispatch_batches as legacy
     where legacy.kind = 'attack' and legacy.sync_mode = 'slowest'
       and legacy.order_ids ? ${orderId}
     order by legacy.id limit 1)
  )`;
}

function batchAttackOrderIds(batchId: SQLWrapper, orderIds: SQLWrapper): SQL {
  return sql`(
    select membership.order_id
    from fleet_dispatch_batch_orders as membership
    where membership.batch_id = ${batchId}
    union all
    select jsonb_array_elements_text(${orderIds})
  ) as batch_attack_order_ids`;
}

export function latestBatchAttackArrivalAt(batchId: SQLWrapper, targetPlanetId: SQLWrapper): SQL<Date | null> {
  return sql<Date | null>`(
    select max(member.due_at)
    from fleet_dispatch_batches as batch
    cross join lateral ${batchAttackOrderIds(sql`batch.id`, sql`batch.order_ids`)}
    join fleet_orders as member on member.id = batch_attack_order_ids.order_id
    where batch.id = ${batchId}
      and batch.sync_mode = 'slowest'
      and member.kind = 'attack'
      and member.target_planet_id = ${targetPlanetId}
      and member.status in ('scheduled', 'resolving')
  )`;
}

const BATTLE_TARGET_ORDER_KINDS = [
  "attack",
  "station",
  "transfer",
  "transport",
  "return"
] as const;

export function hasCurrentJobLease<T extends Pick<DueJob, "status" | "leaseUntil">>(
  job: T | null | undefined,
  expectedLeaseUntil: Date,
  now: Date
): job is T & { leaseUntil: Date } {
  return job?.status === "resolving"
    && job.leaseUntil != null
    && job.leaseUntil.getTime() === expectedLeaseUntil.getTime()
    && job.leaseUntil.getTime() > now.getTime();
}

export function canMutateDevelopmentJob(
  job: Pick<DueJob, "status"> & { completesAt: Date },
  serverNow: Date
): boolean {
  return job.status === "scheduled" && serverNow.getTime() < job.completesAt.getTime();
}

export async function claimDueJobs(
  database: Database,
  now: Date,
  options: { limit?: number; leaseMs?: number } = {}
): Promise<DueJob[]> {
  const limit = options.limit ?? 25;
  const leaseUntil = new Date(now.getTime() + (options.leaseMs ?? 30_000));
  const effectiveDueAt = sql<Date>`greatest(${dueJobs.dueAt},coalesce(${dueJobs.retryAfter},${dueJobs.dueAt}))`;
  const schedulingPriority = sql<number>`case
    when ${dueJobs.kind} = 'battle_phase' then 0
    when ${dueJobs.kind} in (
      'structure',
      'structure_function',
      'relic_production',
      'mothership_refit',
      'mothership_blueprint',
      'mothership_jump',
      'mothership_harbor_posture',
      'mothership_shield_activation',
      'mothership_shield_end',
      'mothership_evacuation_retry',
      'mothership_recovery_protection_end'
    ) then 1
    when ${dueJobs.kind} in ('attack', 'coordinated_attack') then 3
    else 2
  end`;
  const battleTargetDependencyPriority = sql<number>`case
    when ${dueJobs.kind} in ('station', 'transfer', 'transport', 'return') then 0
    when ${dueJobs.kind} = 'attack' then 1
    when ${dueJobs.kind} = 'battle_phase' then 2
    else 0
  end`;
  // `effectiveDueAt` is a raw SQL expression, so Drizzle cannot infer the
  // timestamp encoder for the value on the other side of `lte`. Bind the
  // instant explicitly with the schema column encoder; otherwise postgres.js
  // receives a Date through its string encoder and rejects every Worker poll.
  const encodedNow = sql.param(now, dueJobs.dueAt);
  const battleWindowCutoff = new Date(
    Math.floor(now.getTime() / BATTLE_WINDOW_MS) * BATTLE_WINDOW_MS
  );
  const encodedBattleWindowCutoff = sql.param(battleWindowCutoff, dueJobs.dueAt);
  return database.orm.transaction(async (tx) => {
    const eligible = and(
      or(
        and(eq(dueJobs.status, "scheduled"), lte(effectiveDueAt, encodedNow)),
        and(
          eq(dueJobs.status, "resolving"),
          lte(dueJobs.leaseUntil, now),
          lte(effectiveDueAt, encodedNow)
        )
      ),
      // Ordinary attacks settle on five-minute UTC boundaries. Waiting until
      // that boundary before leasing avoids repeatedly running the same target
      // cohort only to reschedule every member. Keep dueAt immutable: it is the
      // authoritative arrival time used by travel and historical receipts.
      or(
        ne(dueJobs.kind, "attack"),
        lte(dueJobs.dueAt, encodedBattleWindowCutoff)
      )
    );
    const rows: DueJob[] = [];
    const selectedSerializationKeys = new Set<string>();
    const laneQuota = Math.max(1, Math.floor(limit / 4));
    const orderUsesBattleTarget = inArray(dueJobs.kind, [...BATTLE_TARGET_ORDER_KINDS]);
    const serializationKey = sql<string>`case
      when ${dueJobs.kind} in ('attack', 'station', 'transfer', 'transport', 'return')
        and ${fleetOrders.targetPlanetId} is not null
        then 'battle-target:' || ${fleetOrders.targetPlanetId}
      when ${dueJobs.kind} = 'battle_phase' and ${battleEngagements.targetPlanetId} is not null
        then 'battle-target:' || ${battleEngagements.targetPlanetId}
      else 'job:' || ${dueJobs.id}
    end`;
    const candidateAttackBatches = tx.$with("due_job_attack_batches").as(tx
      .select({
        jobId: dueJobs.id,
        targetPlanetId: fleetOrders.targetPlanetId,
        batchId: attackDispatchBatchId(fleetOrders.id).as("batch_id")
      })
      .from(dueJobs)
      .innerJoin(fleetOrders, and(
        eq(dueJobs.kind, "attack"),
        eq(fleetOrders.id, dueJobs.entityId)
      ))
      .where(eligible));
    const batchTargets = tx.selectDistinct({
      batchId: candidateAttackBatches.batchId,
      targetPlanetId: candidateAttackBatches.targetPlanetId
    })
      .from(candidateAttackBatches)
      .where(isNotNull(candidateAttackBatches.batchId))
      .as("attack_batch_targets");
    const batchMember = alias(fleetOrders, "batch_attack_member");
    const batchAttackArrivals = tx.$with("due_job_batch_attack_arrivals").as(tx
      .select({
        batchId: fleetDispatchBatches.id,
        targetPlanetId: batchTargets.targetPlanetId,
        arrivalAt: sql<Date>`max(${batchMember.dueAt})`.as("arrival_at")
      })
      .from(batchTargets)
      .innerJoin(fleetDispatchBatches, and(
        eq(fleetDispatchBatches.id, sql`"attack_batch_targets"."batch_id"`),
        eq(fleetDispatchBatches.syncMode, "slowest")
      ))
      .innerJoinLateral(batchAttackOrderIds(fleetDispatchBatches.id, fleetDispatchBatches.orderIds), sql`true`)
      .innerJoin(batchMember, and(
        eq(batchMember.id, sql`batch_attack_order_ids.order_id`),
        eq(batchMember.targetPlanetId, batchTargets.targetPlanetId),
        eq(batchMember.kind, "attack"),
        inArray(batchMember.status, ["scheduled", "resolving"])
      ))
      .groupBy(fleetDispatchBatches.id, batchTargets.targetPlanetId));
    // Calculate the shared stage once per batch and target. Retry time
    // controls eligibility only.
    const attackStageAt = sql<Date>`to_timestamp(
      ceil(extract(epoch from greatest(${dueJobs.dueAt}, ${batchAttackArrivals.arrivalAt}))
        * 1000 / ${BATTLE_WINDOW_MS}) * ${BATTLE_WINDOW_MS} / 1000.0
    )`;
    const targetStageAt = sql<Date>`case
      when ${dueJobs.kind} = 'attack' then ${attackStageAt}
      when ${dueJobs.kind} = 'battle_phase' then coalesce(${battleEngagements.combatAt},${dueJobs.dueAt})
      when ${orderUsesBattleTarget} and ${fleetOrders.targetPlanetId} is not null then ${dueJobs.dueAt}
      else ${effectiveDueAt}
    end`;
    const activeTargetBattle = alias(battleEngagements, "active_target_battle");
    const canEnterTarget = sql`case
      when ${activeTargetBattle.id} is null then true
      when ${dueJobs.kind} = 'attack' and ${activeTargetBattle.combatAt} is not null
        then ${attackStageAt} = ${activeTargetBattle.combatAt}
      else false
    end`;
    const noActiveSerializationLease = sql`not exists (
      select 1
      from due_jobs as active_job
      left join fleet_orders as active_order
        on active_job.kind in ('attack', 'station', 'transfer', 'transport', 'return')
        and active_order.id = active_job.entity_id
      left join battle_engagements as active_engagement
        on active_job.kind = 'battle_phase'
        and active_engagement.id = active_job.entity_id
      where active_job.status = 'resolving'
        and active_job.lease_until > ${encodedNow}
        and active_job.id <> ${dueJobs.id}
        and (case
          when active_job.kind in ('attack', 'station', 'transfer', 'transport', 'return')
            and active_order.target_planet_id is not null
            then 'battle-target:' || active_order.target_planet_id
          when active_job.kind = 'battle_phase' and active_engagement.target_planet_id is not null
            then 'battle-target:' || active_engagement.target_planet_id
          else 'job:' || active_job.id
        end) = ${serializationKey}
    )`;
    const selectLane = async (
      condition: SQL,
      laneLimit: number,
      prioritizeKinds = false
    ): Promise<void> => {
      if (laneLimit <= 0) return;
      const selectedIds = rows.map((job) => job.id);
      // Pick the single runnable representative for a battle target before
      // applying workload lanes. Arrivals inside an attack's combat window
      // must land first, while an attack from an older window must settle
      // before later arrivals. A synchronized batch uses its shared combat
      // window even after a previous retry was claimed. Within one stage,
      // arrivals precede attacks, which precede their battle phase.
      const targetCandidates = tx.$with("due_job_target_candidates").as(tx
        .selectDistinctOn([serializationKey], {
          id: dueJobs.id,
          serializationKey: serializationKey.as("serialization_key"),
          targetStageAt: targetStageAt.as("target_stage_at"),
          effectiveDueAt: effectiveDueAt.as("effective_due_at"),
          schedulingPriority: schedulingPriority.as("scheduling_priority"),
          battleTargetDependencyPriority: battleTargetDependencyPriority
            .as("battle_target_dependency_priority")
        })
        .from(dueJobs)
        .leftJoin(fleetOrders, and(
          orderUsesBattleTarget,
          eq(fleetOrders.id, dueJobs.entityId)
        ))
        .leftJoin(battleEngagements, and(
          eq(dueJobs.kind, "battle_phase"),
          eq(battleEngagements.id, dueJobs.entityId)
        ))
        .leftJoin(candidateAttackBatches, eq(candidateAttackBatches.jobId, dueJobs.id))
        .leftJoin(batchAttackArrivals, and(
          eq(batchAttackArrivals.batchId, sql`"due_job_attack_batches"."batch_id"`),
          eq(batchAttackArrivals.targetPlanetId, candidateAttackBatches.targetPlanetId)
        ))
        .leftJoin(activeTargetBattle, and(
          eq(activeTargetBattle.targetPlanetId, fleetOrders.targetPlanetId),
          eq(activeTargetBattle.status, "active")
        ))
        .where(and(
          eligible,
          canEnterTarget,
          noActiveSerializationLease,
          selectedIds.length > 0 ? notInArray(dueJobs.id, selectedIds) : undefined,
          selectedSerializationKeys.size > 0
            ? notInArray(serializationKey, [...selectedSerializationKeys])
            : undefined
        ))
        .orderBy(
          asc(serializationKey),
          asc(targetStageAt),
          asc(battleTargetDependencyPriority),
          asc(effectiveDueAt),
          asc(dueJobs.id)
        ));
      const laneRows = await tx.with(candidateAttackBatches, batchAttackArrivals, targetCandidates)
        .select({
          ...getTableColumns(dueJobs),
          serializationKey: targetCandidates.serializationKey
        })
        .from(dueJobs)
        .innerJoin(targetCandidates, eq(targetCandidates.id, dueJobs.id))
        .where(condition)
        .orderBy(
          ...(prioritizeKinds ? [asc(targetCandidates.schedulingPriority)] : []),
          asc(targetCandidates.effectiveDueAt),
          asc(dueJobs.id)
        )
        .limit(laneLimit)
        .for("update", { of: dueJobs, skipLocked: true });
      for (const { serializationKey: key, ...job } of laneRows) {
        rows.push(job);
        selectedSerializationKeys.add(key);
      }
    };

    if (limit < 4) {
      // A batch smaller than the lane count cannot reserve one slot per lane.
      // Use global FIFO so the fixed lane order cannot starve later lanes.
      await selectLane(sql`true`, limit);
    } else {
      // Reserve bounded progress for each workload class that can remain
      // continuously backlogged. The remainder still follows global priority,
      // so an empty lane gives its capacity back immediately.
      await selectLane(eq(dueJobs.kind, "battle_phase"), Math.min(laneQuota, limit - rows.length));
      await selectLane(inArray(dueJobs.kind, [
        "structure",
        "structure_function",
        "relic_production",
        "mothership_refit",
        "mothership_blueprint",
        "mothership_jump",
        "mothership_harbor_posture",
        "mothership_shield_activation",
        "mothership_shield_end",
        "mothership_evacuation_retry",
        "mothership_recovery_protection_end"
      ]), Math.min(laneQuota, limit - rows.length));
      await selectLane(inArray(dueJobs.kind, ["attack", "coordinated_attack"]),
        Math.min(laneQuota, limit - rows.length));
      await selectLane(notInArray(dueJobs.kind, [
        "battle_phase",
        "structure",
        "structure_function",
        "relic_production",
        "mothership_refit",
        "mothership_blueprint",
        "mothership_jump",
        "mothership_harbor_posture",
        "mothership_shield_activation",
        "mothership_shield_end",
        "mothership_evacuation_retry",
        "mothership_recovery_protection_end",
        "attack",
        "coordinated_attack"
      ]), Math.min(laneQuota, limit - rows.length));

      const remaining = limit - rows.length;
      if (remaining > 0) {
        // A deferred dependency must not repeatedly occupy the first page and
        // starve the later arrivals it is waiting for. The distinct contention
        // key also prevents a hot planet from consuming every leased slot.
        await selectLane(sql`true`, remaining, true);
      }
    }
    if (rows.length === 0) return [];

    await tx
      .update(dueJobs)
      .set({
        status: "resolving",
        leaseUntil,
        retryAfter: null,
        attempts: sql`${dueJobs.attempts} + 1`
      })
      .where(inArray(dueJobs.id, rows.map((job) => job.id)));
    return rows.map((job) => ({
      ...job,
      status: "resolving",
      leaseUntil,
      retryAfter: null,
      attempts: job.attempts + 1
    }));
  });
}

export async function renewDueJobLease(
  database: Database,
  jobId: string,
  expectedLeaseUntil: Date,
  now: Date,
  leaseMs = 30_000
): Promise<Date | null> {
  const renewedUntil = new Date(Math.max(
    expectedLeaseUntil.getTime() + 1,
    now.getTime() + leaseMs
  ));
  const [renewed] = await database.orm
    .update(dueJobs)
    .set({ leaseUntil: renewedUntil })
    .where(and(
      eq(dueJobs.id, jobId),
      eq(dueJobs.status, "resolving"),
      eq(dueJobs.leaseUntil, expectedLeaseUntil),
      gt(dueJobs.leaseUntil, now)
    ))
    .returning({ leaseUntil: dueJobs.leaseUntil });
  return renewed?.leaseUntil ?? null;
}

export async function releaseDueJob(
  database: Database,
  jobId: string,
  expectedLeaseUntil: Date
): Promise<boolean> {
  const released = await database.orm
    .update(dueJobs)
    .set({ status: "scheduled", leaseUntil: null, retryAfter: null })
    .where(and(
      eq(dueJobs.id, jobId),
      eq(dueJobs.status, "resolving"),
      eq(dueJobs.leaseUntil, expectedLeaseUntil)
    ))
    .returning({ id: dueJobs.id });
  return released.length === 1;
}

export async function rescheduleDueJob(
  database: Database,
  jobId: string,
  nextDueAt: Date,
  expectedLeaseUntil: Date
): Promise<boolean> {
  const updated = await database.orm.update(dueJobs)
    .set({ status: "scheduled", retryAfter: nextDueAt, leaseUntil: null })
    .where(and(
      eq(dueJobs.id, jobId),
      eq(dueJobs.status, "resolving"),
      eq(dueJobs.leaseUntil, expectedLeaseUntil)
    ))
    .returning({ id: dueJobs.id });
  return updated.length === 1;
}

export async function quarantineDueJob(
  database: Database,
  jobId: string,
  reason: string,
  expectedLeaseUntil: Date
): Promise<boolean> {
  const safeReason = reason.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 160) || "WORKER_RETRY_EXHAUSTED";
  const updated = await database.orm.update(dueJobs)
    .set({ status: "failed", leaseUntil: null, retryAfter: null, invalidReason: safeReason })
    .where(and(
      eq(dueJobs.id, jobId),
      eq(dueJobs.status, "resolving"),
      eq(dueJobs.leaseUntil, expectedLeaseUntil)
    ))
    .returning({ id: dueJobs.id });
  return updated.length === 1;
}

/**
 * Re-opens structure-function due rows quarantined by a worker running an
 * older rule bundle.  This is deliberately narrow: only scheduled v5 jobs
 * with no frozen result and the exact retry-exhausted marker are eligible.
 * Invalid jobs and genuinely failed jobs remain quarantined.
 */
export async function recoverLegacyStructureFunctionDueJobs(
  database: Database,
  ruleVersion = "slice-structure-function-5"
): Promise<number> {
  return database.orm.transaction(async (tx) => {
    const rows = await tx.select({ dueId: dueJobs.id })
      .from(dueJobs)
      .innerJoin(structureFunctionJobs, eq(structureFunctionJobs.id, dueJobs.entityId))
      .where(and(
        eq(dueJobs.kind, "structure_function"),
        eq(dueJobs.status, "failed"),
        eq(dueJobs.attempts, 8),
        eq(dueJobs.invalidReason, "WORKER_RETRY_EXHAUSTED:Error"),
        isNull(dueJobs.leaseUntil),
        isNull(dueJobs.retryAfter),
        eq(structureFunctionJobs.status, "scheduled"),
        eq(structureFunctionJobs.ruleVersion, ruleVersion),
        isNull(structureFunctionJobs.frozenResult)
      ));
    if (rows.length === 0) return 0;
    const updated = await tx.update(dueJobs)
      .set({ status: "scheduled", attempts: 0, leaseUntil: null, retryAfter: null, invalidReason: null })
      .where(and(
        inArray(dueJobs.id, rows.map((row) => row.dueId)),
        eq(dueJobs.status, "failed")
      ))
      .returning({ id: dueJobs.id });
    return updated.length;
  });
}
