import { EspionageOrderRequestSchema } from "@gofa/contracts";
import { currentEspionageRules } from "@gofa/content/espionage-rules";
import {
  createEspionageOrder,
  EspionageCommandError,
  listEspionageSources,
  type Database
} from "@gofa/persistence";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolvePlayerId, type AuthMode } from "../auth.js";
import { startCommandAudit, type AuditLogger } from "../observability.js";

type RouteOptions = {
  db: Database;
  authMode: AuthMode;
  nodeEnv: string;
  now(): Date;
  travelDurationMs: number;
  auditLogger: AuditLogger;
};

function bodyString(body: unknown, key: string): string {
  if (!body || typeof body !== "object") return "unknown";
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : "unknown";
}

async function requirePlayerId(
  request: FastifyRequest,
  reply: FastifyReply,
  options: RouteOptions
): Promise<string | null> {
  const playerId = await resolvePlayerId(request, options);
  if (!playerId) {
    void reply.code(401).send({ code: "AUTH_REQUIRED", message: "Authentication required" });
    return null;
  }
  return playerId;
}

export function registerEspionageRoutes(app: FastifyInstance, options: RouteOptions): void {
  app.get<{ Querystring: { targetPlanetId?: string } }>(
    "/api/espionage/sources",
    async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      if (!actorId) return reply;
      const targetPlanetId = request.query.targetPlanetId;
      if (!targetPlanetId) {
        return reply.code(400).send({
          code: "INVALID_REQUEST",
          message: "Target planet is required"
        });
      }
      try {
        return await listEspionageSources(options.db, actorId, targetPlanetId);
      } catch (cause) {
        if (cause instanceof EspionageCommandError) {
          return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message });
        }
        throw cause;
      }
    }
  );

  app.post("/api/espionage-orders", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    const audit = startCommandAudit(options.auditLogger, {
      requestId: String(request.id),
      actorId: actorId ?? "anonymous",
      commandType: "espionage.dispatch",
      entityId: bodyString(request.body, "targetPlanetId"),
      idempotencyKey: bodyString(request.body, "idempotencyKey"),
      ruleVersion: currentEspionageRules.ruleVersion
    });
    if (!actorId) {
      audit.finish("rejected:AUTH_REQUIRED");
      return reply;
    }
    const parsed = EspionageOrderRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      audit.finish("rejected:INVALID_REQUEST");
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "Invalid espionage order" });
    }

    try {
      const result = await createEspionageOrder(options.db, {
        actorId,
        request: parsed.data,
        submittedAt: options.now(),
        travelDurationMs: options.travelDurationMs
      });
      audit.finish(result.replayed ? "replayed" : "accepted");
      return reply.code(result.replayed ? 200 : 201).send(result.order);
    } catch (cause) {
      if (cause instanceof EspionageCommandError) {
        audit.finish(`rejected:${cause.code}`);
        return reply.code(cause.statusCode).send({ code: cause.code, message: cause.message });
      }
      audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
      throw cause;
    }
  });
}
