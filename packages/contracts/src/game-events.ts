import { z } from "zod";

export const GAME_EVENT_PHASES = [
  "started", "completed", "rejected", "cancelled", "failed"
] as const;

export const GameEventEnvelopeSchema = z.object({
  eventId: z.string().min(1),
  aggregateType: z.enum(["planet", "building", "fleet", "battle", "scan", "mothership", "report"]),
  aggregateId: z.string().min(1),
  action: z.string().min(1),
  phase: z.enum(GAME_EVENT_PHASES),
  ruleVersion: z.string().min(1),
  requestId: z.string().min(1),
  occurredAt: z.string().datetime(),
  payload: z.record(z.string(), z.unknown())
}).strict();

export type GameEventPhase = (typeof GAME_EVENT_PHASES)[number];
export type GameEventEnvelope = z.infer<typeof GameEventEnvelopeSchema>;

function hash(value: string): string {
  let result = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16_777_619);
  }
  return (result >>> 0).toString(16).padStart(8, "0");
}

export function deriveGameEventId(input: {
  requestId: string;
  idempotencyKey: string;
}): string {
  if (input.requestId.length === 0 || input.idempotencyKey.length === 0) {
    throw new RangeError("Game event identity inputs must not be empty");
  }
  return `game-event-${hash(`${input.requestId}\u0000${input.idempotencyKey}`)}`;
}
