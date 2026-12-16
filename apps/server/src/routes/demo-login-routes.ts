import { and, eq, isNull } from "drizzle-orm";
import { verify } from "argon2";
import { inviteSelectorFromCode, invites, players, type Database } from "@gofa/persistence";
import type { FastifyInstance } from "fastify";
import {
  disableIdentityCaching,
  sessionCookieName,
  sessionCookieOptions
} from "../auth.js";

type LegacyInviteRouteOptions = {
  db: Database;
  nodeEnv: string;
};

export function registerLegacyInviteLoginRoute(
  app: FastifyInstance,
  options: LegacyInviteRouteOptions
): void {
  app.post<{ Body: { code?: unknown } }>("/api/demo-login", async (request, reply) => {
    disableIdentityCaching(reply);
    const code = request.body?.code;
    if (typeof code !== "string" || code.length === 0) {
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "Invite code is required" });
    }
    const selector = inviteSelectorFromCode(code);
    if (!selector) {
      return reply.code(401).send({ code: "INVALID_INVITE", message: "Invite code is invalid" });
    }

    const result = await options.db.orm.transaction(async (tx) => {
      const [matched] = await tx
        .select()
        .from(invites)
        .where(eq(invites.selector, selector))
        .for("update");
      if (!matched) return { status: "invalid" as const };
      if (!(await verify(matched.codeHash, code))) return { status: "invalid" as const };
      if (matched.consumedAt) return { status: "used" as const };

      const [consumed] = await tx
        .update(invites)
        .set({ consumedAt: new Date() })
        .where(and(eq(invites.id, matched.id), isNull(invites.consumedAt)))
        .returning({ playerId: invites.playerId });
      if (!consumed) return { status: "used" as const };

      const [player] = await tx.select().from(players).where(eq(players.id, consumed.playerId));
      if (!player) throw new Error(`Invite references missing player ${consumed.playerId}`);
      return { status: "ok" as const, player };
    });

    if (result.status === "invalid") {
      return reply.code(401).send({ code: "INVALID_INVITE", message: "Invite code is invalid" });
    }
    if (result.status === "used") {
      return reply.code(409).send({ code: "INVITE_USED", message: "Invite code was already used" });
    }

    reply.setCookie(sessionCookieName(options.nodeEnv), result.player.id, sessionCookieOptions(options.nodeEnv));
    return { player: result.player };
  });
}
