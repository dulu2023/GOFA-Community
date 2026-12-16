import { FleetMovementSnapshotSchema } from "@gofa/contracts";
import { listFleetMovements, type Database } from "@gofa/persistence";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolvePlayerId, type AuthMode } from "../auth.js";
import type { ReadRequestCoalescer } from "../read-request-coalescer.js";

type RouteOptions = {
  db: Database;
  authMode: AuthMode;
  nodeEnv: string;
  now(): Date;
  readRequestCoalescer: ReadRequestCoalescer;
};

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

export function registerFleetMovementRoutes(app: FastifyInstance, options: RouteOptions): void {
  app.get("/api/fleet-movements", async (request, reply) => {
    const playerId = await requirePlayerId(request, reply, options);
    if (!playerId) return reply;
    return options.readRequestCoalescer.run(
      JSON.stringify(["fleet-movements", playerId]),
      async () => FleetMovementSnapshotSchema.parse(
        await listFleetMovements(options.db, playerId, options.now(), {
          // Migration 0100 is complete in production and every dispatch write
          // now persists normalized membership. A normalized miss therefore
          // means "not in a batch" rather than "scan the legacy JSON table".
          legacyBatchFallback: false
        })
      )
    );
  });
}
