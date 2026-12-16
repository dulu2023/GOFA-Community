import { GameEventEnvelopeSchema, type GameEventEnvelope } from "@gofa/contracts";
import { eq } from "drizzle-orm";
import type { Database } from "./db.js";
import { chunksByBindBudget, textArrayIncludes } from "./postgres-bulk.js";
import { outboxEvents } from "./schema.js";

type Transaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];
export type AppendedGameEvent = typeof outboxEvents.$inferSelect;
export type LegacyOutboxEventInput = {
  id: string;
  type: string;
  entityId: string;
  eventVersion: string;
  payload: Record<string, unknown>;
  createdAt?: Date | null;
};

export { createTimeOrderedId as createGameEventId } from "./time-ordered-id.js";

export function toGameEventEnvelope(input: LegacyOutboxEventInput): GameEventEnvelope {
  const separator = input.type.indexOf(".");
  const aggregateType = separator > 0 ? input.type.slice(0, separator) : "planet";
  const action = separator > 0 ? input.type.slice(separator + 1) : input.type;
  if (!["planet", "building", "fleet", "battle", "scan", "mothership", "report"].includes(aggregateType)) {
    throw new Error(`Unsupported legacy outbox aggregate: ${aggregateType}`);
  }
  return GameEventEnvelopeSchema.parse({
    eventId: input.id,
    aggregateType,
    aggregateId: input.entityId,
    action,
    phase: "completed",
    ruleVersion: input.eventVersion,
    requestId: input.id,
    occurredAt: (input.createdAt ?? new Date()).toISOString(),
    payload: input.payload
  });
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function sameEvent(left: AppendedGameEvent, right: GameEventEnvelope): boolean {
  return left.type === `${right.aggregateType}.${right.action}`
    && left.entityId === right.aggregateId
    && left.eventVersion === right.ruleVersion
    && left.phase === right.phase
    && left.requestId === right.requestId
    && left.ruleVersion === right.ruleVersion
    && stableJson(left.payload) === stableJson(right.payload);
}

export async function appendGameEvent(
  tx: Transaction,
  event: GameEventEnvelope | LegacyOutboxEventInput
): Promise<AppendedGameEvent> {
  const parsed = "aggregateType" in event
    ? GameEventEnvelopeSchema.parse(event)
    : toGameEventEnvelope(event);
  const row = {
    id: parsed.eventId,
    type: `${parsed.aggregateType}.${parsed.action}`,
    entityId: parsed.aggregateId,
    eventVersion: parsed.ruleVersion,
    phase: parsed.phase,
    requestId: parsed.requestId,
    ruleVersion: parsed.ruleVersion,
    payload: parsed.payload,
    createdAt: new Date(parsed.occurredAt)
  };
  await tx.insert(outboxEvents).values(row).onConflictDoNothing();
  const [existing] = await tx.select().from(outboxEvents).where(eq(outboxEvents.id, parsed.eventId));
  if (!existing) throw new Error(`Game event was not persisted: ${parsed.eventId}`);
  if (!sameEvent(existing, parsed)) {
    throw new Error(`Conflicting reuse of game event id: ${parsed.eventId}`);
  }
  return existing;
}

export async function appendGameEvents(
  tx: Transaction,
  events: readonly (GameEventEnvelope | LegacyOutboxEventInput)[]
): Promise<void> {
  if (events.length === 0) return;
  const parsed = events.map((event) => "aggregateType" in event
    ? GameEventEnvelopeSchema.parse(event)
    : toGameEventEnvelope(event));
  const rows = parsed.map((event) => ({
    id: event.eventId,
    type: `${event.aggregateType}.${event.action}`,
    entityId: event.aggregateId,
    eventVersion: event.ruleVersion,
    phase: event.phase,
    requestId: event.requestId,
    ruleVersion: event.ruleVersion,
    payload: event.payload,
    createdAt: new Date(event.occurredAt)
  }));
  for (const batch of chunksByBindBudget(rows, 9, 2_000)) {
    await tx.insert(outboxEvents).values(batch).onConflictDoNothing();
  }
  const stored = await tx.select().from(outboxEvents)
    .where(textArrayIncludes(outboxEvents.id, parsed.map((event) => event.eventId)));
  const storedById = new Map(stored.map((event) => [event.id, event]));
  for (const event of parsed) {
    const existing = storedById.get(event.eventId);
    if (!existing) throw new Error(`Game event was not persisted: ${event.eventId}`);
    if (!sameEvent(existing, event)) {
      throw new Error(`Conflicting reuse of game event id: ${event.eventId}`);
    }
  }
}
