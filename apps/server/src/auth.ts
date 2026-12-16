import {
  resolvePlaytestHandle,
  type Database,
  type ResolvedPlaytestHandle
} from "@gofa/persistence";
import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { createReadRequestCoalescer, type ReadRequestCoalescer } from "./read-request-coalescer.js";

export const SESSION_COOKIE = "gofa_session";
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export type AuthMode = "playtest" | "test" | "local-demo" | "offline-desktop";

export type AuthOptions = {
  authMode: AuthMode;
  db: Database;
  nodeEnv: string;
};

const playtestIdentityByRequest = new WeakMap<
  FastifyRequest,
  Promise<ResolvedPlaytestHandle | null>
>();
const playtestIdentityReadsByDatabase = new WeakMap<Database, ReadRequestCoalescer>();

function playtestIdentityReads(database: Database): ReadRequestCoalescer {
  const existing = playtestIdentityReadsByDatabase.get(database);
  if (existing) return existing;
  const created = createReadRequestCoalescer({ successTtlMs: 0, maxEntries: 512 });
  playtestIdentityReadsByDatabase.set(database, created);
  return created;
}

export function resolveAuthMode(input: {
  authMode?: AuthMode;
  nodeEnv: string;
}): AuthMode {
  const configuredMode = input.authMode ?? process.env.AUTH_MODE;
  if (input.nodeEnv === "production") {
    if (!configuredMode) {
      throw new Error("AUTH_MODE must be explicitly set to playtest or offline-desktop in production");
    }
    if (configuredMode !== "playtest" && configuredMode !== "offline-desktop") {
      throw new Error("AUTH_MODE must be playtest or offline-desktop in production");
    }
    return configuredMode;
  }

  if (!configuredMode) {
    if (input.nodeEnv === "test") return "test";
    throw new Error("AUTH_MODE must be explicitly set outside test environments");
  }
  if (configuredMode !== "playtest" && configuredMode !== "test"
    && configuredMode !== "local-demo" && configuredMode !== "offline-desktop") {
    throw new Error("AUTH_MODE must be playtest, test, local-demo, or offline-desktop");
  }
  return configuredMode;
}

export const sessionCookieName = (nodeEnv: string, authMode?: AuthMode): string => (
  authMode === "offline-desktop"
    ? "gofa_offline_session"
    : nodeEnv === "production" ? "__Host-gofa_session" : SESSION_COOKIE
);

export const sessionCookieOptions = (nodeEnv: string, authMode?: AuthMode) => ({
  path: "/",
  httpOnly: true,
  sameSite: "strict" as const,
  secure: nodeEnv === "production" && authMode !== "offline-desktop",
  signed: true,
  maxAge: SESSION_MAX_AGE_SECONDS
});

export function disableIdentityCaching(reply: FastifyReply): void {
  reply.header("Cache-Control", "no-store");
}

export function readSignedSessionToken(
  request: FastifyRequest,
  nodeEnv: string,
  authMode?: AuthMode
): string | null {
  const cookies = request.cookies ?? request.server.parseCookie(request.headers.cookie ?? "");
  const cookie = cookies[sessionCookieName(nodeEnv, authMode)];
  if (!cookie) return null;
  const result = request.unsignCookie(cookie);
  return result.valid && result.value ? result.value : null;
}

export function resolvePlaytestIdentity(
  request: FastifyRequest,
  options: AuthOptions
): Promise<ResolvedPlaytestHandle | null> {
  if (options.authMode !== "playtest") return Promise.resolve(null);
  const cached = playtestIdentityByRequest.get(request);
  if (cached) return cached;
  const token = readSignedSessionToken(request, options.nodeEnv, options.authMode);
  const resolved = token
    ? playtestIdentityReads(options.db).run(
        createHash("sha256").update(token).digest("base64url"),
        () => resolvePlaytestHandle(options.db, token)
      )
    : Promise.resolve(null);
  playtestIdentityByRequest.set(request, resolved);
  return resolved;
}

export async function resolvePlayerId(
  request: FastifyRequest,
  options: AuthOptions
): Promise<string | null> {
  if (options.authMode === "test") {
    const testPlayer = request.headers["x-test-player"];
    if (typeof testPlayer === "string" && testPlayer.length > 0) return testPlayer;
  }

  if (options.authMode === "playtest") {
    const identity = await resolvePlaytestIdentity(request, options);
    return identity?.state === "authenticated" ? identity.player?.id ?? null : null;
  }
  return readSignedSessionToken(request, options.nodeEnv, options.authMode);
}
