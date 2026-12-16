import { createGameEventId } from "@gofa/persistence";
import { BLUEPRINT_TYPES } from "@gofa/content/structure-function-rules";
import type { BlueprintType } from "@gofa/contracts";
import {
  dueJobs,
  markDevelopmentJobReady,
  mothershipBlueprintJobs,
  motherships,
  outboxEvents,
  playerBlueprints,
  type Database
} from "@gofa/persistence";
import { and, eq, sql } from "drizzle-orm";

type Transaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];

function ownsActiveDueJobLease(
  job: typeof dueJobs.$inferSelect,
  expectedLeaseUntil: Date,
  now: Date
): boolean {
  return job.status === "resolving"
    && job.leaseUntil !== null
    && job.leaseUntil.getTime() === expectedLeaseUntil.getTime()
    && job.leaseUntil.getTime() > now.getTime();
}

function isBlueprintType(value: string): value is BlueprintType {
  return (BLUEPRINT_TYPES as readonly string[]).includes(value);
}

async function resolveDueJob(tx: Transaction, dueJobId: string): Promise<void> {
  await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
    .where(eq(dueJobs.id, dueJobId));
}

async function publishMothershipChange(tx: Transaction, ownerId: string): Promise<void> {
  await tx.insert(outboxEvents).values({
    id: createGameEventId(),
    type: "mothership.changed",
    entityId: ownerId,
    eventVersion: "mothership-changed-1",
    payload: { ownerId }
  });
}

async function terminallyConsumeActiveJob(
  tx: Transaction,
  input: {
    ownerId: string;
    jobId: string;
    dueJobId: string;
    status: "cancelled" | "invalidated";
    invalidReason?: string;
    now: Date;
  }
): Promise<void> {
  await tx.update(mothershipBlueprintJobs).set({
    status: input.status,
    terminalAt: input.now,
    invalidReason: input.invalidReason ?? null
  }).where(eq(mothershipBlueprintJobs.id, input.jobId));
  await resolveDueJob(tx, input.dueJobId);
  await tx.update(motherships).set({
    stateVersion: sql`${motherships.stateVersion} + 1`
  }).where(eq(motherships.ownerId, input.ownerId));
  await publishMothershipChange(tx, input.ownerId);
}

export async function resolveMothershipBlueprintResearch(input: {
  db: Database;
  jobId: string;
  dueJobId: string;
  expectedLeaseUntil: Date;
  now: Date;
}): Promise<boolean> {
  return input.db.orm.transaction(async (tx) => {
    // Keep the mothership -> development job -> due job lock order used by commands.
    const [leasePeek] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.dueJobId));
    if (!leasePeek
      || leasePeek.kind !== "mothership_blueprint"
      || leasePeek.entityId !== input.jobId
      || !ownsActiveDueJobLease(leasePeek, input.expectedLeaseUntil, input.now)) return false;

    const [jobHint] = await tx.select({ ownerId: mothershipBlueprintJobs.ownerId })
      .from(mothershipBlueprintJobs)
      .where(eq(mothershipBlueprintJobs.id, input.jobId));
    if (!jobHint) {
      const [dueJob] = await tx.select().from(dueJobs)
        .where(eq(dueJobs.id, input.dueJobId)).for("update");
      if (!dueJob
        || dueJob.kind !== "mothership_blueprint"
        || dueJob.entityId !== input.jobId
        || !ownsActiveDueJobLease(dueJob, input.expectedLeaseUntil, input.now)) return false;
      await resolveDueJob(tx, dueJob.id);
      return false;
    }

    const [mothership] = await tx.select().from(motherships)
      .where(eq(motherships.ownerId, jobHint.ownerId)).for("update");
    const [job] = await tx.select().from(mothershipBlueprintJobs)
      .where(eq(mothershipBlueprintJobs.id, input.jobId)).for("update");
    const [dueJob] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.dueJobId)).for("update");
    if (!dueJob
      || dueJob.kind !== "mothership_blueprint"
      || dueJob.entityId !== input.jobId
      || !ownsActiveDueJobLease(dueJob, input.expectedLeaseUntil, input.now)) return false;
    if (!job || job.status === "readyToClaim" || job.status === "claimed"
      || job.status === "cancelled" || job.status === "invalidated") {
      await resolveDueJob(tx, dueJob.id);
      return false;
    }
    if (!mothership) {
      await tx.update(mothershipBlueprintJobs).set({ status: "cancelled", terminalAt: input.now })
        .where(eq(mothershipBlueprintJobs.id, job.id));
      await resolveDueJob(tx, dueJob.id);
      return false;
    }
    if ((job.status !== "scheduled" && job.status !== "resolving")
      || job.completesAt.getTime() > input.now.getTime()
      || dueJob.dueAt.getTime() !== job.completesAt.getTime()
      || !isBlueprintType(job.blueprintType)) {
      await terminallyConsumeActiveJob(tx, {
        ownerId: job.ownerId,
        jobId: job.id,
        dueJobId: dueJob.id,
        status: "cancelled",
        now: input.now
      });
      return false;
    }

    const [existing] = await tx.select().from(playerBlueprints).where(and(
      eq(playerBlueprints.playerId, job.ownerId),
      eq(playerBlueprints.type, job.blueprintType)
    )).for("update");
    if (existing) {
      await terminallyConsumeActiveJob(tx, {
        ownerId: job.ownerId,
        jobId: job.id,
        dueJobId: dueJob.id,
        status: "invalidated",
        invalidReason: "MOTHERSHIP_BLUEPRINT_ALREADY_RESEARCHED",
        now: input.now
      });
      return false;
    }

    await markDevelopmentJobReady(tx, {
      table: mothershipBlueprintJobs,
      jobId: job.id,
      readyAt: input.now,
      xpAwardUnits: job.xpAwardUnits,
      frozenResult: {
        kind: "mothership",
        value: {
          moduleType: null,
          blueprintType: job.blueprintType,
          targetLevel: null
        }
      }
    });
    await resolveDueJob(tx, dueJob.id);
    await tx.update(motherships).set({
      stateVersion: sql`${motherships.stateVersion} + 1`
    }).where(eq(motherships.ownerId, job.ownerId));
    await publishMothershipChange(tx, job.ownerId);
    return true;
  });
}
