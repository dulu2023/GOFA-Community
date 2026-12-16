import { players, revokePlaytestHandle, type Database } from "@gofa/persistence";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  disableIdentityCaching,
  readSignedSessionToken,
  resolvePlaytestIdentity,
  resolvePlayerId,
  sessionCookieName,
  sessionCookieOptions,
  type AuthMode
} from "../auth.js";

type RouteOptions = {
  db: Database;
  authMode: AuthMode;
  nodeEnv: string;
  autoLoginPlayerId?: string;
  disconnectPlayer(playerId: string): void;
};

export function registerSessionRoutes(app: FastifyInstance, options: RouteOptions): void {
  app.post("/api/logout", async (request, reply) => {
    disableIdentityCaching(reply);
    if (options.authMode === "playtest") {
      const identity = await resolvePlaytestIdentity(request, options);
      const token = readSignedSessionToken(request, options.nodeEnv, options.authMode);
      if (token) await revokePlaytestHandle(options.db, token);
      if (identity?.state === "authenticated" && identity.player) {
        options.disconnectPlayer(identity.player.id);
      }
    }
    reply.clearCookie(
      sessionCookieName(options.nodeEnv, options.authMode),
      sessionCookieOptions(options.nodeEnv, options.authMode)
    );
    return reply.code(204).send();
  });

  app.get("/api/session", async (request, reply) => {
    disableIdentityCaching(reply);
    const authenticatedPlayerId = await resolvePlayerId(request, options);
    const autoLoginPlayerId = options.authMode === "local-demo"
      ? options.autoLoginPlayerId ?? null
      : null;
    let usesAutoLogin = authenticatedPlayerId === null && autoLoginPlayerId !== null;
    let playerId = authenticatedPlayerId ?? autoLoginPlayerId;
    if (!playerId) {
      return reply.code(401).send({ code: "AUTH_REQUIRED", message: "Authentication required" });
    }

    let [player] = await options.db.orm.select().from(players).where(eq(players.id, playerId));
    if (!player && autoLoginPlayerId !== null && playerId !== autoLoginPlayerId) {
      playerId = autoLoginPlayerId;
      usesAutoLogin = true;
      [player] = await options.db.orm.select().from(players).where(eq(players.id, playerId));
    }
    if (!player) {
      if (autoLoginPlayerId !== null) {
        throw new Error(`Configured demo player does not exist: ${playerId}`);
      }
      return reply.code(401).send({ code: "AUTH_REQUIRED", message: "Authentication required" });
    }
    if (usesAutoLogin) {
      reply.setCookie(
        sessionCookieName(options.nodeEnv, options.authMode),
        player.id,
        sessionCookieOptions(options.nodeEnv, options.authMode)
      );
    }
    if (options.authMode === "playtest") {
      const identity = await resolvePlaytestIdentity(request, options);
      if (!identity || identity.state !== "authenticated") {
        return reply.code(401).send({ code: "AUTH_REQUIRED", message: "Authentication required" });
      }
      return {
        player,
        passwordConfigured: identity.passwordConfigured,
        recoveryVersion: identity.recoveryVersion,
        recoveryAcknowledgedVersion: identity.recoveryAcknowledgedVersion,
        recoverySetupRequired: identity.recoverySetupRequired
      };
    }
    return { player };
  });
}
