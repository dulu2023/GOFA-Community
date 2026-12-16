import { createGameEventId } from "@gofa/persistence";
import type { MothershipModuleType } from "@gofa/content/mothership-rules";
import {
  dueJobs,
  markDevelopmentJobReady,
  mothershipRefitJobs,
  motherships,
  outboxEvents,
  type Database
} from "@gofa/persistence";
import { eq, sql } from "drizzle-orm";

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

async function terminallyConsumeActiveRefit(
  tx: Transaction,
  input: {
    refitId: string;
    dueJobId: string;
    ownerId: string;
    status: "cancelled" | "invalidated";
    invalidReason?: string;
    now: Date;
  }
): Promise<void> {
  await tx.update(mothershipRefitJobs).set({
    status: input.status,
    terminalAt: input.now,
    invalidReason: input.invalidReason ?? null
  })
    .where(eq(mothershipRefitJobs.id, input.refitId));
  await resolveDueJob(tx, input.dueJobId);
  await tx.update(motherships).set({
    stateVersion: sql`${motherships.stateVersion} + 1`
  }).where(eq(motherships.ownerId, input.ownerId));
  await publishMothershipChange(tx, input.ownerId);
}

function currentModuleLevel(
  mothership: typeof motherships.$inferSelect,
  moduleType: typeof mothershipRefitJobs.$inferSelect.moduleType
): number | null {
  switch (moduleType) {
    case "core": return mothership.coreLevel;
    case "harbor": return mothership.harborLevel;
    case "shield": return mothership.shieldLevel;
    case "defenseSupport": return mothership.defenseSupportLevel;
    case "blueprintResearch": return mothership.blueprintResearchLevel;
    default: return null;
  }
}

function moduleLevelUpdate(
  moduleType: typeof mothershipRefitJobs.$inferSelect.moduleType,
  targetLevel: number
) {
  switch (moduleType) {
    case "core": return { coreLevel: targetLevel };
    case "harbor": return { harborLevel: targetLevel };
    case "shield": return { shieldLevel: targetLevel };
    case "defenseSupport": return { defenseSupportLevel: targetLevel };
    case "blueprintResearch": return { blueprintResearchLevel: targetLevel };
    default: return null;
  }
}

export async function resolveMothershipRefit(input: {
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
      || leasePeek.kind !== "mothership_refit"
      || leasePeek.entityId !== input.jobId
      || !ownsActiveDueJobLease(leasePeek, input.expectedLeaseUntil, input.now)) return false;

    const [refitHint] = await tx.select({ ownerId: mothershipRefitJobs.ownerId })
      .from(mothershipRefitJobs)
      .where(eq(mothershipRefitJobs.id, input.jobId));
    if (!refitHint) {
      const [dueJob] = await tx.select().from(dueJobs)
        .where(eq(dueJobs.id, input.dueJobId)).for("update");
      if (!dueJob
        || dueJob.kind !== "mothership_refit"
        || dueJob.entityId !== input.jobId
        || !ownsActiveDueJobLease(dueJob, input.expectedLeaseUntil, input.now)) return false;
      await resolveDueJob(tx, dueJob.id);
      return false;
    }

    const [mothership] = await tx.select().from(motherships)
      .where(eq(motherships.ownerId, refitHint.ownerId)).for("update");
    const [refit] = await tx.select().from(mothershipRefitJobs)
      .where(eq(mothershipRefitJobs.id, input.jobId)).for("update");
    const [dueJob] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.dueJobId)).for("update");
    if (!dueJob
      || dueJob.kind !== "mothership_refit"
      || dueJob.entityId !== input.jobId
      || !ownsActiveDueJobLease(dueJob, input.expectedLeaseUntil, input.now)) return false;
    if (!refit || refit.status === "readyToClaim" || refit.status === "claimed"
      || refit.status === "cancelled" || refit.status === "invalidated") {
      await resolveDueJob(tx, dueJob.id);
      return false;
    }
    if ((refit.status !== "scheduled" && refit.status !== "resolving")
      || refit.completesAt.getTime() > input.now.getTime()
      || dueJob.dueAt.getTime() !== refit.completesAt.getTime()) {
      if (mothership) {
        await terminallyConsumeActiveRefit(tx, {
          refitId: refit.id,
          dueJobId: dueJob.id,
          ownerId: refit.ownerId,
          status: "cancelled",
          now: input.now
        });
      } else {
        await tx.update(mothershipRefitJobs).set({ status: "cancelled", terminalAt: input.now })
          .where(eq(mothershipRefitJobs.id, refit.id));
        await resolveDueJob(tx, dueJob.id);
      }
      return false;
    }
    const update = moduleLevelUpdate(refit.moduleType, refit.targetLevel);
    if (!mothership || !update || currentModuleLevel(mothership, refit.moduleType) !== refit.targetLevel - 1) {
      if (mothership) {
        await terminallyConsumeActiveRefit(tx, {
          refitId: refit.id,
          dueJobId: dueJob.id,
          ownerId: refit.ownerId,
          status: "invalidated",
          invalidReason: "MOTHERSHIP_REFIT_TARGET_STALE",
          now: input.now
        });
      } else {
        await tx.update(mothershipRefitJobs).set({
          status: "invalidated",
          terminalAt: input.now,
          invalidReason: "MOTHERSHIP_REFIT_TARGET_STALE"
        })
          .where(eq(mothershipRefitJobs.id, refit.id));
        await resolveDueJob(tx, dueJob.id);
      }
      return false;
    }
    const moduleType = refit.moduleType as MothershipModuleType;

    await markDevelopmentJobReady(tx, {
      table: mothershipRefitJobs,
      jobId: refit.id,
      readyAt: input.now,
      xpAwardUnits: refit.xpAwardUnits,
      frozenResult: {
        kind: "mothership",
        value: {
          moduleType,
          blueprintType: null,
          targetLevel: refit.targetLevel
        }
      }
    });
    await resolveDueJob(tx, dueJob.id);
    await tx.update(motherships).set({
      stateVersion: sql`${motherships.stateVersion} + 1`
    }).where(eq(motherships.ownerId, mothership.ownerId));
    await publishMothershipChange(tx, mothership.ownerId);
    return true;
  });
}
