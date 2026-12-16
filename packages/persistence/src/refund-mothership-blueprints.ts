import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { appendGameEvent, toGameEventEnvelope } from "./game-events.js";
import { dueJobs, mothershipBlueprintJobs, motherships, playerBlueprintItems, playerBlueprints, processedCommands } from "./schema.js";

const VERSION = "mothership-blueprint-refund-20260920-1";
const ACTIVE = ["scheduled", "resolving", "readyToClaim"];

/** Run with server/worker stopped. Every native research job consumed exactly one
 * item, including later cancelled/invalidated jobs. Imported historical jobs need
 * separate provenance verification and intentionally abort this migration. */
export async function refundMothershipBlueprints(database: Database, now: Date, dryRun = false) {
  const results: { jobId: string; ownerId: string; blueprintType: string; previousStatus: string }[] = [];
  const rollback = new Error("REFUND_DRY_RUN");
  try {
    await database.orm.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${VERSION}, 0))`);
      await tx.execute(sql`set local lock_timeout = '5s'`);
      const jobs = await tx.select().from(mothershipBlueprintJobs).orderBy(asc(mothershipBlueprintJobs.id)).for("update");
      for (const job of jobs) {
        const key = `${VERSION}:${job.id}`;
        const [receipt] = await tx.select().from(processedCommands).where(eq(processedCommands.idempotencyKey, key));
        if (receipt) {
          if (receipt.actorId !== job.ownerId || receipt.responseVersion !== VERSION
            || receipt.response.jobId !== job.id || receipt.response.blueprintType !== job.blueprintType
            || receipt.response.refunded !== 1) throw new Error(`Refund receipt conflict: ${job.id}`);
          continue;
        }
        const [start] = await tx.select().from(processedCommands).where(eq(processedCommands.idempotencyKey, job.idempotencyKey));
        if (start?.actorId !== job.ownerId || start.responseVersion !== "mothership-blueprint-start-1"
          || start.response.requestFingerprint !== `start:${job.blueprintType}`) {
          throw new Error(`Research origin needs manual verification: ${job.id}`);
        }
        // Authorization is historical data; only remove the matching native one.
        const [authorization] = await tx.select().from(playerBlueprints).where(and(
          eq(playerBlueprints.playerId, job.ownerId), eq(playerBlueprints.type, job.blueprintType)
        )).for("update");
        const [inventory] = await tx.select().from(playerBlueprintItems).where(and(
          eq(playerBlueprintItems.playerId, job.ownerId), eq(playerBlueprintItems.type, job.blueprintType)
        )).for("update");
        await tx.insert(playerBlueprintItems).values({
          playerId: job.ownerId, type: job.blueprintType, count: 1, ruleVersion: VERSION
        }).onConflictDoUpdate({ target: [playerBlueprintItems.playerId, playerBlueprintItems.type], set: { count: sql`${playerBlueprintItems.count} + 1` } });
        if (authorization?.ruleVersion === job.ruleVersion) {
          await tx.delete(playerBlueprints).where(and(eq(playerBlueprints.playerId, job.ownerId), eq(playerBlueprints.type, job.blueprintType)));
        }
        if (ACTIVE.includes(job.status)) {
          await tx.update(mothershipBlueprintJobs).set({ status: "cancelled", terminalAt: now })
            .where(eq(mothershipBlueprintJobs.id, job.id));
        }
        await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null, retryAfter: null }).where(and(
          eq(dueJobs.kind, "mothership_blueprint"), eq(dueJobs.entityId, job.id)
        ));
        await tx.update(motherships).set({ stateVersion: sql`${motherships.stateVersion} + 1` }).where(eq(motherships.ownerId, job.ownerId));
        await appendGameEvent(tx, toGameEventEnvelope({ id: randomUUID(), type: "mothership.changed", entityId: job.ownerId, eventVersion: "mothership-changed-1", payload: { ownerId: job.ownerId } }));
        await tx.insert(processedCommands).values({ idempotencyKey: key, actorId: job.ownerId, responseVersion: VERSION,
          response: { jobId: job.id, blueprintType: job.blueprintType, refunded: 1, inventoryBefore: inventory?.count ?? 0,
            previousStatus: job.status, authorizationBefore: authorization ?? null, refundedAt: now.toISOString() } });
        results.push({ jobId: job.id, ownerId: job.ownerId, blueprintType: job.blueprintType, previousStatus: job.status });
      }
      if (dryRun) throw rollback;
    });
  } catch (error) { if (error !== rollback) throw error; }
  return { dryRun, refunded: results.length, jobs: results };
}
