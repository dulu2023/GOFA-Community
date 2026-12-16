import { createGameEventId } from "./game-events.js";
import { createHash, randomUUID } from "node:crypto";
import {
  RelicProductionClaimEnvelopeSchema,
  RelicProductionReceiptSchema,
  type GodstoneType,
  type RelicProductionClaimEnvelope
} from "@gofa/contracts";
import { RELIC_PRODUCTION_INTERVAL_MS, slicePlanetBaseRules } from "@gofa/content/planet-base-rules";
import { eq, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { prelockCommanderExperience } from "./commander-experience.js";
import { DevelopmentJobClaimError } from "./development-job-claims.js";
import { appendGameEvent, toGameEventEnvelope } from "./game-events.js";
import {
  dueJobs,
  planetStructures,
  planets,
  playerGodstones,
  processedCommands
} from "./schema.js";

export const GODSTONE_BY_CITADEL = {
  red: "redGodstone",
  yellow: "yellowGodstone",
  blue: "blueGodstone"
} as const satisfies Record<string, GodstoneType>;

export const manualRelicProductionEnabled=()=>process.env.STRUCTURE_FUNCTION_RULE_VERSION==='slice-structure-function-5';
const validRelicLevel=(level:number)=>Number.isInteger(level)&&level>=1&&level<=20;

function godstoneForCitadel(value: string | null | undefined): GodstoneType | undefined {
  return value ? GODSTONE_BY_CITADEL[value as keyof typeof GODSTONE_BY_CITADEL] : undefined;
}

export async function resolveRelicProduction(input: {
  db: Database;
  jobId: string;
  structureId: string;
  expectedLeaseUntil: Date;
  now: Date;
}): Promise<boolean> {
  return input.db.orm.transaction(async (tx) => {
    const [job] = await tx.select().from(dueJobs).where(eq(dueJobs.id, input.jobId)).for("update");
    if (!job || job.kind !== "relic_production" || job.entityId !== input.structureId
      || job.status !== "resolving" || !job.leaseUntil
      || job.leaseUntil.getTime() !== input.expectedLeaseUntil.getTime()
      || job.leaseUntil.getTime() <= input.now.getTime()
      || job.dueAt.getTime() > input.now.getTime()) return false;

    const [structure] = await tx.select().from(planetStructures)
      .where(eq(planetStructures.id, input.structureId)).for("update", { noWait: true });
    const [planet] = structure ? await tx.select().from(planets)
      .where(eq(planets.id, structure.planetId)).for("update", { noWait: true }) : [];
    const godstone = godstoneForCitadel(planet?.citadelType);
    if (!job.actorId || !structure || structure.type !== "citadelRelicCenter" || !validRelicLevel(structure.level)
      || !planet || planet.ownerId !== job.actorId || planet.planetType !== "citadel" || !godstone) {
      await tx.update(dueJobs).set({
        status: "invalidated",
        leaseUntil: null,
        invalidReason: "RELIC_PRODUCTION_SOURCE_INVALID"
      }).where(eq(dueJobs.id, job.id));
      if (planet) {
        await appendGameEvent(tx, toGameEventEnvelope({
          id: createGameEventId(),
          type: "planet.changed",
          entityId: planet.id,
          eventVersion: "planet-changed-1",
          payload: { planetId: planet.id }
        }));
      }
      return true;
    }

    await tx.update(dueJobs).set({
      status: "readyToClaim",
      leaseUntil: null,
      readyAt: input.now
    }).where(eq(dueJobs.id, job.id));
    await appendGameEvent(tx, toGameEventEnvelope({
      id: createGameEventId(),
      type: "planet.changed",
      entityId: planet.id,
      eventVersion: "planet-changed-1",
      payload: { planetId: planet.id }
    }));
    return true;
  });
}

function claimFingerprint(jobId: string): string {
  return createHash("sha256").update(JSON.stringify(["claim-relic-production", jobId])).digest("hex");
}

function conflict(code: string): never {
  throw new DevelopmentJobClaimError(code);
}

function parseReplay(
  response: Record<string, unknown>,
  jobId: string
): RelicProductionClaimEnvelope {
  if (response.requestFingerprint !== claimFingerprint(jobId)) conflict("IDEMPOTENCY_CONFLICT");
  const parsed = RelicProductionClaimEnvelopeSchema.safeParse(response.result);
  if (!parsed.success || parsed.data.receipt.jobId !== jobId) conflict("IDEMPOTENCY_CONFLICT");
  return { ...parsed.data, appliedNow: false };
}

function postgresCode(cause: unknown): string | undefined {
  let current = cause;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    const record = current as { code?: unknown; cause?: unknown };
    if (typeof record.code === "string") return record.code;
    current = record.cause;
  }
  return undefined;
}

type ClaimTransactionResult =
  | { kind: "claimed"; envelope: RelicProductionClaimEnvelope }
  | { kind: "invalidated" };

export async function claimRelicProduction(
  database: Database,
  input: {
    actorId: string;
    jobId: string;
    idempotencyKey: string;
    claimedAt: Date;
  }
): Promise<RelicProductionClaimEnvelope> {
  let result: ClaimTransactionResult;
  try {
    result = await database.orm.transaction(async (tx): Promise<ClaimTransactionResult> => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
      const [processed] = await tx.select().from(processedCommands)
        .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
      if (processed) {
        if (processed.actorId !== input.actorId || processed.responseVersion !== "relic-production-claim-1") {
          conflict("IDEMPOTENCY_CONFLICT");
        }
        return { kind: "claimed", envelope: parseReplay(processed.response, input.jobId) };
      }

      const [hint] = await tx.select().from(dueJobs).where(eq(dueJobs.id, input.jobId));
      if (!hint || hint.kind !== "relic_production") conflict("DEVELOPMENT_JOB_NOT_FOUND");
      if (hint.actorId !== input.actorId) conflict("DEVELOPMENT_JOB_FORBIDDEN");
      if (hint.status === "claimed") {
        const receipt = RelicProductionReceiptSchema.safeParse(hint.claimReceipt);
        if (!receipt.success || receipt.data.jobId !== input.jobId) conflict("DEVELOPMENT_JOB_RECEIPT_INVALID");
        const envelope = RelicProductionClaimEnvelopeSchema.parse({ receipt: receipt.data, appliedNow: false });
        await tx.insert(processedCommands).values({
          idempotencyKey: input.idempotencyKey,
          actorId: input.actorId,
          responseVersion: "relic-production-claim-1",
          response: { requestFingerprint: claimFingerprint(input.jobId), result: envelope }
        });
        return { kind: "claimed", envelope };
      }
      if (hint.status === "invalidated") return { kind: "invalidated" };
      if (hint.status !== "readyToClaim") conflict("JOB_NOT_READY_TO_CLAIM");

      const [structureHint] = await tx.select().from(planetStructures)
        .where(eq(planetStructures.id, hint.entityId));
      const [planetHint] = structureHint ? await tx.select().from(planets)
        .where(eq(planets.id, structureHint.planetId)) : [];

      const hintValid = structureHint?.type === "citadelRelicCenter"
        && validRelicLevel(structureHint.level)
        && planetHint?.id === structureHint.planetId
        && planetHint.ownerId === input.actorId
        && planetHint.planetType === "citadel"
        && godstoneForCitadel(planetHint.citadelType) !== undefined;
      if (!hintValid) {
        const [job] = await tx.select().from(dueJobs).where(eq(dueJobs.id, input.jobId)).for("update");
        if (!job || job.kind !== "relic_production") conflict("DEVELOPMENT_JOB_NOT_FOUND");
        if (job.actorId !== input.actorId) conflict("DEVELOPMENT_JOB_FORBIDDEN");
        if (job.status === "claimed") {
          const receipt = RelicProductionReceiptSchema.safeParse(job.claimReceipt);
          if (!receipt.success || receipt.data.jobId !== input.jobId) {
            conflict("DEVELOPMENT_JOB_RECEIPT_INVALID");
          }
          const envelope = RelicProductionClaimEnvelopeSchema.parse({ receipt: receipt.data, appliedNow: false });
          await tx.insert(processedCommands).values({
            idempotencyKey: input.idempotencyKey,
            actorId: input.actorId,
            responseVersion: "relic-production-claim-1",
            response: { requestFingerprint: claimFingerprint(input.jobId), result: envelope }
          });
          return { kind: "claimed", envelope };
        }
        if (job.status === "invalidated") return { kind: "invalidated" };
        if (job.status !== "readyToClaim") conflict("JOB_NOT_READY_TO_CLAIM");
        const [structure] = structureHint ? await tx.select().from(planetStructures)
          .where(eq(planetStructures.id, structureHint.id)).for("update", { noWait: true }) : [];
        const [planet] = planetHint ? await tx.select().from(planets)
          .where(eq(planets.id, planetHint.id)).for("update", { noWait: true }) : [];
        const becameValid = structure?.id === job.entityId
          && structure.type === "citadelRelicCenter"
          && validRelicLevel(structure.level)
          && planet?.id === structure.planetId
          && planet.ownerId === input.actorId
          && planet.planetType === "citadel"
          && godstoneForCitadel(planet.citadelType) !== undefined;
        if (becameValid) conflict("RELIC_PRODUCTION_RETRY");
        await tx.update(dueJobs).set({
          status: "invalidated",
          leaseUntil: null,
          invalidReason: "RELIC_PRODUCTION_SOURCE_INVALID"
        }).where(eq(dueJobs.id, job.id));
        if (planet) {
          await appendGameEvent(tx, toGameEventEnvelope({
            id: createGameEventId(),
            type: "planet.changed",
            entityId: planet.id,
            eventVersion: "planet-changed-1",
            payload: { planetId: planet.id }
          }));
        }
        return { kind: "invalidated" };
      }

      await prelockCommanderExperience(tx, input.actorId);
      const [job] = await tx.select().from(dueJobs).where(eq(dueJobs.id, input.jobId)).for("update");
      if (!job || job.kind !== "relic_production") conflict("DEVELOPMENT_JOB_NOT_FOUND");
      if (job.actorId !== input.actorId) conflict("DEVELOPMENT_JOB_FORBIDDEN");
      if (job.status === "claimed") {
        const receipt = RelicProductionReceiptSchema.safeParse(job.claimReceipt);
        if (!receipt.success || receipt.data.jobId !== input.jobId) conflict("DEVELOPMENT_JOB_RECEIPT_INVALID");
        const envelope = RelicProductionClaimEnvelopeSchema.parse({ receipt: receipt.data, appliedNow: false });
        await tx.insert(processedCommands).values({
          idempotencyKey: input.idempotencyKey,
          actorId: input.actorId,
          responseVersion: "relic-production-claim-1",
          response: { requestFingerprint: claimFingerprint(input.jobId), result: envelope }
        });
        return { kind: "claimed", envelope };
      }
      if (job.status === "invalidated") return { kind: "invalidated" };
      if (job.status !== "readyToClaim") conflict("JOB_NOT_READY_TO_CLAIM");

      const [structure] = structureHint ? await tx.select().from(planetStructures)
        .where(eq(planetStructures.id, structureHint.id)).for("update", { noWait: true }) : [];
      const [planet] = planetHint ? await tx.select().from(planets)
        .where(eq(planets.id, planetHint.id)).for("update", { noWait: true }) : [];

      const godstone = godstoneForCitadel(planet?.citadelType);
      const valid = structure?.id === job.entityId
        && structure.type === "citadelRelicCenter"
        && validRelicLevel(structure.level)
        && planet?.id === structure.planetId
        && planet.ownerId === input.actorId
        && planet.planetType === "citadel"
        && godstone !== undefined;
      if (!valid) {
        await tx.update(dueJobs).set({
          status: "invalidated",
          leaseUntil: null,
          invalidReason: "RELIC_PRODUCTION_SOURCE_INVALID"
        }).where(eq(dueJobs.id, job.id));
        if (planet) {
          await appendGameEvent(tx, toGameEventEnvelope({
            id: createGameEventId(),
            type: "planet.changed",
            entityId: planet.id,
            eventVersion: "planet-changed-1",
            payload: { planetId: planet.id }
          }));
        }
        return { kind: "invalidated" };
      }

      const { season, player } = await prelockCommanderExperience(tx, input.actorId);
      await tx.insert(playerGodstones).values({
        playerId: input.actorId,
        type: godstone,
        count: 1,
        ruleVersion: slicePlanetBaseRules.ruleVersion
      }).onConflictDoUpdate({
        target: [playerGodstones.playerId, playerGodstones.type],
        set: { count: sql`${playerGodstones.count} + 1` }
      });
      const receipt = RelicProductionReceiptSchema.parse({
        jobId: job.id,
        status: "claimed",
        claimedAt: input.claimedAt.toISOString(),
        xpAwardUnits: 0,
        displayXpAward: 0,
        commander: {
          seasonId: player.commanderSeasonId ?? season.id,
          stateVersion: player.commanderStateVersion,
          totalXpUnits: player.totalXpUnits,
          commanderLevel: player.commanderLevel,
          unspentCommanderPoints: player.unspentCommanderPoints
        },
        outcome: { godstone, quantity: 1 }
      });
      await tx.update(dueJobs).set({
        status: "claimed",
        claimedAt: input.claimedAt,
        claimReceipt: receipt
      }).where(eq(dueJobs.id, job.id));
      if(!manualRelicProductionEnabled())await tx.insert(dueJobs).values({
        id: randomUUID(),
        kind: "relic_production",
        entityId: structure.id,
        actorId: input.actorId,
        dueAt: new Date(input.claimedAt.getTime() + RELIC_PRODUCTION_INTERVAL_MS),
        status: "scheduled"
      });
      await appendGameEvent(tx, toGameEventEnvelope({
        id: createGameEventId(),
        type: "planet.changed",
        entityId: planet.id,
        eventVersion: "planet-changed-1",
        payload: { planetId: planet.id }
      }));
      const envelope = RelicProductionClaimEnvelopeSchema.parse({ receipt, appliedNow: true });
      await tx.insert(processedCommands).values({
        idempotencyKey: input.idempotencyKey,
        actorId: input.actorId,
        responseVersion: "relic-production-claim-1",
        response: { requestFingerprint: claimFingerprint(input.jobId), result: envelope }
      });
      return { kind: "claimed", envelope };
    });
  } catch (cause) {
    if (postgresCode(cause) === "55P03") conflict("RELIC_PRODUCTION_RETRY");
    throw cause;
  }
  if (result.kind === "invalidated") conflict("RELIC_PRODUCTION_INVALIDATED");
  return result.envelope;
}
