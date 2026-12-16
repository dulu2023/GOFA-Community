import {
  CoordinatedAttackInviteRequestSchema,
  CoordinatedAttackJoinRequestSchema,
  CoordinatedAttackMutationRequestSchema,
  CoordinatedAttackSchema,
  CreateCoordinatedAttackRequestSchema
} from "@gofa/contracts";
import {
  cancelCoordinatedAttack,
  createCoordinatedAttack,
  inviteCoordinatedAttack,
  joinCoordinatedAttack,
  leaveCoordinatedAttack,
  listCoordinatedAttack,
  FleetCommandError,
  type Database
} from "@gofa/persistence";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolvePlayerId, type AuthMode } from "../auth.js";

type RouteOptions = { db: Database; authMode: AuthMode; nodeEnv: string; now(): Date };
async function actor(request: FastifyRequest, reply: FastifyReply, options: RouteOptions): Promise<string | null> {
  const id = await resolvePlayerId(request, options);
  if (!id) { await reply.code(401).send({ code: "AUTH_REQUIRED", message: "Authentication required" }); return null; }
  return id;
}
function failure(reply: FastifyReply, cause: unknown) {
  if (cause instanceof FleetCommandError) return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message, ...cause.details });
  throw cause;
}

export function registerCoordinatedAttackRoutes(app: FastifyInstance, options: RouteOptions): void {
  app.post("/api/coordinated-attacks", async (request, reply) => {
    const actorId = await actor(request, reply, options); if (!actorId) return reply;
    const parsed = CreateCoordinatedAttackRequestSchema.safeParse(request.body); if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST", message: "Invalid coordinated attack" });
    try { return reply.code(201).send(CoordinatedAttackSchema.parse((await createCoordinatedAttack(options.db, { actorId, targetPlanetId: parsed.data.targetPlanetId, combatAt: new Date(parsed.data.combatAt), idempotencyKey: parsed.data.idempotencyKey, now: options.now() })).attack)); } catch (cause) { return failure(reply, cause); }
  });
  app.get<{ Params: { attackId: string } }>("/api/coordinated-attacks/:attackId", async (request, reply) => {
    const actorId = await actor(request, reply, options); if (!actorId) return reply;
    try { return reply.send(CoordinatedAttackSchema.parse(await listCoordinatedAttack(options.db, { actorId, attackId: request.params.attackId }))); } catch (cause) { return failure(reply, cause); }
  });
  app.post<{ Params: { attackId: string } }>("/api/coordinated-attacks/:attackId/invites", async (request, reply) => {
    const actorId = await actor(request, reply, options); if (!actorId) return reply;
    const parsed = CoordinatedAttackInviteRequestSchema.safeParse(request.body); if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST", message: "Invalid invite" });
    try { return reply.send(CoordinatedAttackSchema.parse(await inviteCoordinatedAttack(options.db, { actorId, attackId: request.params.attackId, playerId: parsed.data.playerId, idempotencyKey: parsed.data.idempotencyKey }))); } catch (cause) { return failure(reply, cause); }
  });
  app.post<{ Params: { attackId: string } }>("/api/coordinated-attacks/:attackId/join", async (request, reply) => {
    const actorId = await actor(request, reply, options); if (!actorId) return reply;
    const parsed = CoordinatedAttackJoinRequestSchema.safeParse(request.body); if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST", message: "Invalid join" });
    try { return reply.send(CoordinatedAttackSchema.parse(await joinCoordinatedAttack(options.db, { actorId, attackId: request.params.attackId, fleetId: parsed.data.fleetId, idempotencyKey: parsed.data.idempotencyKey, now: options.now() }))); } catch (cause) { return failure(reply, cause); }
  });
  app.post<{ Params: { attackId: string; fleetId: string } }>("/api/coordinated-attacks/:attackId/entries/:fleetId/leave", async (request, reply) => {
    const actorId = await actor(request, reply, options); if (!actorId) return reply;
    try { return reply.send(CoordinatedAttackSchema.parse(await leaveCoordinatedAttack(options.db, { actorId, attackId: request.params.attackId, fleetId: request.params.fleetId, now: options.now() }))); } catch (cause) { return failure(reply, cause); }
  });
  app.post<{ Params: { attackId: string } }>("/api/coordinated-attacks/:attackId/cancel", async (request, reply) => {
    const actorId = await actor(request, reply, options); if (!actorId) return reply;
    const parsed = CoordinatedAttackMutationRequestSchema.safeParse(request.body); if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST", message: "Invalid cancel" });
    try { return reply.send(CoordinatedAttackSchema.parse(await cancelCoordinatedAttack(options.db, { actorId, attackId: request.params.attackId, now: options.now() }))); } catch (cause) { return failure(reply, cause); }
  });
}
