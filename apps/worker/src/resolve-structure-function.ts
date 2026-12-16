import { createGameEventId } from "@gofa/persistence";
import type { FrozenDevelopmentOutcome } from "@gofa/contracts";
import {
  dueJobs,
  markDevelopmentJobReady,
  outboxEvents,
  planets,
  planetStructures,
  structureFunctionContentForVersion,
  structureFunctionJobs,
  type Database
} from "@gofa/persistence";
import { and, eq } from "drizzle-orm";

type Transaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];
type StructureFunctionJob = typeof structureFunctionJobs.$inferSelect;
type AttachedStructureFunctionJob = StructureFunctionJob & { planetId: string; structureId: string };

function isAttachedFunctionJob(job: StructureFunctionJob): job is AttachedStructureFunctionJob {
  return job.planetId !== null && job.structureId !== null;
}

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

async function cancelJob(
  tx: Transaction,
  jobId: string,
  dueJobId: string,
  terminalAt: Date
): Promise<void> {
  await tx.update(structureFunctionJobs).set({ status: "cancelled", terminalAt })
    .where(eq(structureFunctionJobs.id, jobId));
  await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
    .where(eq(dueJobs.id, dueJobId));
}

function frozenOutcome(job: AttachedStructureFunctionJob): FrozenDevelopmentOutcome | null {
  if (job.kind === "researchTechnology" || job.kind === "researchBlueprint"
    || job.kind === "certifyBlueprint" || job.kind === "adaptBlueprint") {
    return {
      kind: "research",
      value: {
        structureId: job.structureId,
        itemKey: job.itemKey as never,
        targetLevel: job.targetLevel ?? 1
      }
    };
  }
  if (job.kind === "quickScan" || job.kind === "deepScan") {
    if (!job.sourceStructureLevel) return null;
    return {
      kind: "scanDiscovery",
      value: {
        scanningArrayId: job.structureId,
        scanType: job.kind === "quickScan" ? "quick" : "deep",
        seed: job.id,
        sourceStructureLevel: job.sourceStructureLevel
      }
    };
  }
  return {
    kind: "production",
    value: {
      structureId: job.structureId,
      itemKey: job.itemKey as never,
      quantity: job.quantity
    }
  };
}

export async function resolveStructureFunction(input: {
  db: Database;
  jobId: string;
  dueJobId: string;
  expectedLeaseUntil: Date;
  now: Date;
  afterOutputSettled?: () => void | Promise<void>;
}): Promise<boolean> {
  return input.db.orm.transaction(async (tx) => {
    // An early read avoids stale-worker waits while preserving the planet-first lock order.
    const [leasePeek] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.dueJobId));
    if (!leasePeek
      || leasePeek.kind !== "structure_function"
      || leasePeek.entityId !== input.jobId
      || !ownsActiveDueJobLease(leasePeek, input.expectedLeaseUntil, input.now)) return false;

    const [hint] = await tx.select({ planetId: structureFunctionJobs.planetId })
      .from(structureFunctionJobs)
      .where(eq(structureFunctionJobs.id, input.jobId));
    if (!hint || hint.planetId === null) return false;
    const [planet] = await tx.select().from(planets)
      .where(eq(planets.id, hint.planetId)).for("update");
    const [job] = await tx.select().from(structureFunctionJobs)
      .where(eq(structureFunctionJobs.id, input.jobId)).for("update");
    const [dueJob] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.dueJobId)).for("update");
    if (!planet
      || !job
      || !isAttachedFunctionJob(job)
      || job.planetId !== planet.id
      || !dueJob
      || dueJob.kind !== "structure_function"
      || dueJob.entityId !== input.jobId
      || !ownsActiveDueJobLease(dueJob, input.expectedLeaseUntil, input.now)) return false;
    if (job.status === "readyToClaim" || job.status === "claimed"
      || job.status === "cancelled" || job.status === "invalidated") return false;
    if (job.completesAt.getTime() > input.now.getTime()
      || dueJob.dueAt.getTime() !== job.completesAt.getTime()
      || !planet.ownerId
      || planet.ownerId !== job.actorId) {
      await cancelJob(tx, input.jobId, dueJob.id, input.now);
      return true;
    }
    const [structure] = await tx.select().from(planetStructures).where(and(
      eq(planetStructures.id, job.structureId),
      eq(planetStructures.planetId, planet.id)
    )).for("update");
    const { rules, definitions } = structureFunctionContentForVersion(job.ruleVersion);
    const definition = definitions[job.itemKey as keyof typeof definitions];
    if (!structure
      || !definition
      || structure.type !== job.structureType
      || structure.type !== definition.structureType
      || structure.level < definition.minimumLevel
      || (job.kind === "extractGodstone" && (planet.planetType !== "citadel"
        || definition.kind !== "extractGodstone"
        || !planet.citadelType || job.itemKey !== `${planet.citadelType}Godstone`
        || job.quantity !== 1 || !Number.isInteger(structure.level) || structure.level > 20))) {
      await cancelJob(tx, job.id, dueJob.id, input.now);
      return true;
    }
    const frozen = frozenOutcome(job);
    if (!frozen || job.ruleVersion !== rules.ruleVersion) {
      await cancelJob(tx, job.id, dueJob.id, input.now);
      return true;
    }
    await markDevelopmentJobReady(tx, {
      table: structureFunctionJobs,
      jobId: job.id,
      readyAt: input.now,
      xpAwardUnits: job.xpAwardUnits,
      frozenResult: frozen
    });
    await input.afterOutputSettled?.();
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(eq(dueJobs.id, dueJob.id));
    await tx.insert(outboxEvents).values({
      id: createGameEventId(),
      type: "planet.changed",
      entityId: planet.id,
      eventVersion: "planet-changed-1",
      payload: { planetId: planet.id }
    });
    return true;
  });
}
