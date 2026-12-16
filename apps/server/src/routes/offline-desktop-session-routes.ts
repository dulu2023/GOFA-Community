import { players, type Database } from "@gofa/persistence";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  disableIdentityCaching,
  sessionCookieName,
  sessionCookieOptions
} from "../auth.js";

type OfflineDesktopSessionRouteOptions = {
  db: Database;
  nodeEnv: string;
  playerId: string;
};

export function registerOfflineDesktopSessionRoute(
  app: FastifyInstance,
  options: OfflineDesktopSessionRouteOptions
): void {
  app.post("/__desktop/session", async (_request, reply) => {
    disableIdentityCaching(reply);
    const [player] = await options.db.orm
      .select({ id: players.id })
      .from(players)
      .where(eq(players.id, options.playerId));
    if (!player) throw new Error(`Configured offline player does not exist: ${options.playerId}`);
    reply.setCookie(
      sessionCookieName(options.nodeEnv, "offline-desktop"),
      player.id,
      sessionCookieOptions(options.nodeEnv, "offline-desktop")
    );
    return reply.code(204).send();
  });
}
