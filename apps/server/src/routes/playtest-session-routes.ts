import {
  acknowledgePlaytestRecovery,
  authenticatePlaytestPassword,
  completePlaytestRecovery,
  createPlaytestAccount,
  establishPlaytestPassword,
  issuePlaytestGrant,
  normalizePlayerNameKey,
  players,
  PlaytestIdentityError,
  resolvePlaytestHandle,
  rotatePlaytestRecovery,
  startPlaytestRecovery,
  type Database,
  type ResolvedPlaytestHandle
} from "@gofa/persistence";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  disableIdentityCaching,
  readSignedSessionToken,
  sessionCookieName,
  sessionCookieOptions
} from "../auth.js";

type RouteOptions = {
  db: Database;
  nodeEnv: string;
  now(): Date;
  recoveryRateLimit?: { maxAttempts: number; windowMs: number };
  loginRateLimit?: { maxAttempts: number; windowMs: number };
  startRecovery?: typeof startPlaytestRecovery;
  disconnectPlayer(playerId: string): void;
};

const GrantBody = z.strictObject({ purpose: z.enum(["enrollment", "recovery"]) });
const EnrollmentBody = z.strictObject({
  commanderName: z.string().trim().min(1).max(24),
  password: z.string().min(12).max(128),
  species: z.enum(["terran", "nivelian", "vossk"])
});
const LoginBody = z.strictObject({
  commanderName: z.string().min(1).max(64),
  password: z.string().min(1).max(128)
});
const PasswordBody = z.strictObject({ password: z.string().min(12).max(128) });
const RecoveryStartBody = z.strictObject({ recoveryCode: z.string().min(1).max(80) });
const RotateBody = z.strictObject({ expectedRecoveryVersion: z.number().int().nonnegative() });
const AcknowledgeBody = z.strictObject({ recoveryVersion: z.number().int().positive() });
const RECOVERY_FAILED = { code: "RECOVERY_FAILED", message: "Recovery failed" } as const;

function invalidRequest(reply: FastifyReply) {
  return reply.code(400).send({ code: "INVALID_REQUEST", message: "Invalid request" });
}

function identityError(reply: FastifyReply, error: unknown) {
  if (!(error instanceof PlaytestIdentityError)) throw error;
  switch (error.code) {
    case "COMMANDER_NAME_TAKEN":
      return reply.code(409).send({ code: error.code, message: "Commander name is taken" });
    case "PLAYTEST_FULL":
      return reply.code(409).send({ code: error.code, message: "Playtest is full" });
    case "ENROLLMENT_ALREADY_USED":
      return reply.code(409).send({ code: error.code, message: "Enrollment was already used" });
    case "ENROLLMENT_GRANT_INVALID":
      return reply.code(401).send({ code: error.code, message: "Enrollment grant is invalid" });
    case "ENROLLMENT_INPUT_INVALID":
    case "PASSWORD_INPUT_INVALID":
      return invalidRequest(reply);
    case "AUTHENTICATION_FAILED":
      return reply.code(401).send({
        code: "AUTHENTICATION_FAILED",
        message: "Authentication failed"
      });
    case "PASSWORD_SETUP_FAILED":
      return reply.code(401).send({ code: "AUTH_REQUIRED", message: "Authentication required" });
    case "RECOVERY_VERSION_STALE":
      return reply.code(409).send({ code: error.code, message: "Recovery version is stale" });
    case "RECOVERY_ACKNOWLEDGEMENT_FAILED":
      return reply.code(409).send({
        code: error.code,
        message: "Recovery acknowledgement failed"
      });
    case "RECOVERY_FAILED":
      return reply.code(401).send(RECOVERY_FAILED);
  }
}

async function sessionPayload(
  db: Database,
  handleToken: string,
  now: Date,
  resolved?: ResolvedPlaytestHandle
) {
  const identity = resolved ?? await resolvePlaytestHandle(db, handleToken, { now });
  if (!identity?.player || identity.state !== "authenticated") return null;
  const [player] = await db.orm.select().from(players).where(eq(players.id, identity.player.id));
  if (!player) return null;
  return {
    player,
    passwordConfigured: identity.passwordConfigured,
    recoveryVersion: identity.recoveryVersion,
    recoveryAcknowledgedVersion: identity.recoveryAcknowledgedVersion,
    recoverySetupRequired: identity.recoverySetupRequired
  };
}

function currentHandle(request: FastifyRequest, nodeEnv: string): string | null {
  const token = readSignedSessionToken(request, nodeEnv);
  return token && token.length <= 80 ? token : null;
}

type RateBucket = { startedAt: number; attempts: number };

class RecoveryRateLimiter {
  private readonly buckets = new Map<string, RateBucket>();

  public constructor(private readonly config: { maxAttempts: number; windowMs: number }) {}

  public allow(ip: string, recoveryCode: string, now: Date): boolean {
    const selector = /^([A-Za-z0-9_-]{22})\./.exec(recoveryCode)?.[1] ?? "invalid";
    const timestamp = now.getTime();
    const keys = [`ip:${ip}`, `selector:${selector}`];
    for (const key of keys) {
      const current = this.buckets.get(key);
      if (current && timestamp - current.startedAt < this.config.windowMs
        && current.attempts >= this.config.maxAttempts) {
        return false;
      }
    }

    for (const key of keys) {
      const current = this.buckets.get(key);
      if (!current || timestamp - current.startedAt >= this.config.windowMs) {
        this.buckets.set(key, { startedAt: timestamp, attempts: 1 });
      } else {
        current.attempts += 1;
      }
    }
    if (this.buckets.size >= 10_000) {
      for (const [key, bucket] of this.buckets) {
        if (timestamp - bucket.startedAt >= this.config.windowMs) this.buckets.delete(key);
      }
      while (this.buckets.size >= 10_000) this.buckets.delete(this.buckets.keys().next().value!);
    }
    return true;
  }
}

class LoginRateLimiter {
  private readonly buckets = new Map<string, RateBucket>();

  public constructor(private readonly config: { maxAttempts: number; windowMs: number }) {}

  public allow(ip: string, commanderName: string, now: Date): boolean {
    const timestamp = now.getTime();
    const nameKey = normalizePlayerNameKey(commanderName).slice(0, 64) || "invalid";
    const keys = [`ip:${ip}`, `account:${nameKey}`];
    for (const key of keys) {
      const current = this.buckets.get(key);
      if (current && timestamp - current.startedAt < this.config.windowMs
        && current.attempts >= this.config.maxAttempts) {
        return false;
      }
    }
    for (const key of keys) {
      const current = this.buckets.get(key);
      if (!current || timestamp - current.startedAt >= this.config.windowMs) {
        this.buckets.set(key, { startedAt: timestamp, attempts: 1 });
      } else {
        current.attempts += 1;
      }
    }
    if (this.buckets.size >= 10_000) {
      for (const [key, bucket] of this.buckets) {
        if (timestamp - bucket.startedAt >= this.config.windowMs) this.buckets.delete(key);
      }
      while (this.buckets.size >= 10_000) this.buckets.delete(this.buckets.keys().next().value!);
    }
    return true;
  }
}

export function registerPlaytestSessionRoutes(app: FastifyInstance, options: RouteOptions): void {
  const rateLimit = options.recoveryRateLimit ?? { maxAttempts: 5, windowMs: 15 * 60 * 1000 };
  const loginRateLimit = options.loginRateLimit ?? { maxAttempts: 5, windowMs: 15 * 60 * 1000 };
  if (!Number.isInteger(rateLimit.maxAttempts) || rateLimit.maxAttempts < 1
    || !Number.isFinite(rateLimit.windowMs) || rateLimit.windowMs < 1) {
    throw new Error("Invalid recovery rate limit configuration");
  }
  if (!Number.isInteger(loginRateLimit.maxAttempts) || loginRateLimit.maxAttempts < 1
    || !Number.isFinite(loginRateLimit.windowMs) || loginRateLimit.windowMs < 1) {
    throw new Error("Invalid login rate limit configuration");
  }
  const limiter = new RecoveryRateLimiter(rateLimit);
  const loginLimiter = new LoginRateLimiter(loginRateLimit);

  app.post("/api/auth/register", async (request, reply) => {
    disableIdentityCaching(reply);
    const body = EnrollmentBody.safeParse(request.body);
    if (!body.success) return invalidRequest(reply);
    const now = options.now();
    const handleToken = await issuePlaytestGrant(options.db, "enrollment", { now });
    try {
      await createPlaytestAccount(options.db, handleToken, body.data, { now });
      const rotation = await rotatePlaytestRecovery(options.db, handleToken, 0, { now });
      const session = await sessionPayload(options.db, handleToken, now);
      if (!session) throw new PlaytestIdentityError("ENROLLMENT_GRANT_INVALID");
      reply.setCookie(
        sessionCookieName(options.nodeEnv),
        handleToken,
        sessionCookieOptions(options.nodeEnv)
      );
      return {
        session,
        recoveryCode: rotation.recoveryCode,
        recoveryVersion: rotation.version
      };
    } catch (error) {
      return identityError(reply, error);
    }
  });

  app.post("/api/auth/login", async (request, reply) => {
    disableIdentityCaching(reply);
    const body = LoginBody.safeParse(request.body);
    if (!body.success) {
      return reply.code(401).send({
        code: "AUTHENTICATION_FAILED",
        message: "Authentication failed"
      });
    }
    const now = options.now();
    if (!loginLimiter.allow(request.ip, body.data.commanderName, now)) {
      return reply.code(429).send({
        code: "AUTHENTICATION_RATE_LIMITED",
        message: "Authentication rate limit exceeded"
      });
    }
    try {
      const handleToken = await authenticatePlaytestPassword(options.db, body.data, { now });
      const session = await sessionPayload(options.db, handleToken, now);
      if (!session) throw new PlaytestIdentityError("AUTHENTICATION_FAILED");
      reply.setCookie(
        sessionCookieName(options.nodeEnv),
        handleToken,
        sessionCookieOptions(options.nodeEnv)
      );
      return session;
    } catch (error) {
      if (error instanceof PlaytestIdentityError) {
        return reply.code(401).send({
          code: "AUTHENTICATION_FAILED",
          message: "Authentication failed"
        });
      }
      throw error;
    }
  });

  app.post("/api/auth/password", async (request, reply) => {
    disableIdentityCaching(reply);
    const body = PasswordBody.safeParse(request.body);
    if (!body.success) return invalidRequest(reply);
    const handleToken = currentHandle(request, options.nodeEnv);
    if (!handleToken) {
      return reply.code(401).send({ code: "AUTH_REQUIRED", message: "Authentication required" });
    }
    const now = options.now();
    try {
      const resolved = await establishPlaytestPassword(
        options.db,
        handleToken,
        body.data.password,
        { now }
      );
      const session = await sessionPayload(options.db, handleToken, now, resolved);
      return session ?? reply.code(401).send({
        code: "AUTH_REQUIRED",
        message: "Authentication required"
      });
    } catch (error) {
      return identityError(reply, error);
    }
  });

  app.post("/api/auth/grant", async (request, reply) => {
    disableIdentityCaching(reply);
    const body = GrantBody.safeParse(request.body);
    if (!body.success) return invalidRequest(reply);
    const handleToken = await issuePlaytestGrant(options.db, body.data.purpose, {
      now: options.now()
    });
    reply.setCookie(
      sessionCookieName(options.nodeEnv),
      handleToken,
      sessionCookieOptions(options.nodeEnv)
    );
    return reply.code(204).send();
  });

  app.post("/api/playtest/enroll", async (request, reply) => {
    disableIdentityCaching(reply);
    const body = EnrollmentBody.safeParse(request.body);
    if (!body.success) return invalidRequest(reply);
    const handleToken = currentHandle(request, options.nodeEnv);
    if (!handleToken) {
      return reply.code(401).send({
        code: "ENROLLMENT_GRANT_INVALID",
        message: "Enrollment grant is invalid"
      });
    }
    const now = options.now();
    try {
      await createPlaytestAccount(options.db, handleToken, body.data, { now });
      const session = await sessionPayload(options.db, handleToken, now);
      if (!session) throw new PlaytestIdentityError("ENROLLMENT_GRANT_INVALID");
      return session;
    } catch (error) {
      return identityError(reply, error);
    }
  });

  app.post("/api/recovery/start", async (request, reply) => {
    disableIdentityCaching(reply);
    const body = RecoveryStartBody.safeParse(request.body);
    if (!body.success) return reply.code(401).send(RECOVERY_FAILED);
    if (!limiter.allow(request.ip, body.data.recoveryCode, options.now())) {
      return reply.code(429).send({
        code: "RECOVERY_RATE_LIMITED",
        message: "Recovery rate limit exceeded"
      });
    }
    const handleToken = currentHandle(request, options.nodeEnv);
    if (!handleToken) return reply.code(401).send(RECOVERY_FAILED);
    try {
      await (options.startRecovery ?? startPlaytestRecovery)(
        options.db,
        handleToken,
        body.data.recoveryCode,
        {
        now: options.now()
        }
      );
      return reply.code(204).send();
    } catch (error) {
      if (error instanceof PlaytestIdentityError) return reply.code(401).send(RECOVERY_FAILED);
      throw error;
    }
  });

  app.post("/api/recovery/complete", async (request, reply) => {
    disableIdentityCaching(reply);
    const handleToken = currentHandle(request, options.nodeEnv);
    if (!handleToken) return reply.code(401).send(RECOVERY_FAILED);
    const now = options.now();
    try {
      const resolved = await completePlaytestRecovery(options.db, handleToken, { now });
      if (resolved.player) options.disconnectPlayer(resolved.player.id);
      const session = await sessionPayload(options.db, handleToken, now, resolved);
      return session ?? reply.code(401).send(RECOVERY_FAILED);
    } catch (error) {
      if (error instanceof PlaytestIdentityError) return reply.code(401).send(RECOVERY_FAILED);
      throw error;
    }
  });

  app.post("/api/recovery/rotate", async (request, reply) => {
    disableIdentityCaching(reply);
    const body = RotateBody.safeParse(request.body);
    if (!body.success) return invalidRequest(reply);
    const handleToken = currentHandle(request, options.nodeEnv);
    if (!handleToken) {
      return reply.code(401).send({ code: "AUTH_REQUIRED", message: "Authentication required" });
    }
    try {
      const result = await rotatePlaytestRecovery(
        options.db,
        handleToken,
        body.data.expectedRecoveryVersion,
        { now: options.now() }
      );
      return { recoveryCode: result.recoveryCode, recoveryVersion: result.version };
    } catch (error) {
      if (error instanceof PlaytestIdentityError && error.code === "RECOVERY_FAILED") {
        return reply.code(401).send({ code: "AUTH_REQUIRED", message: "Authentication required" });
      }
      return identityError(reply, error);
    }
  });

  app.post("/api/recovery/acknowledge", async (request, reply) => {
    disableIdentityCaching(reply);
    const body = AcknowledgeBody.safeParse(request.body);
    if (!body.success) return invalidRequest(reply);
    const handleToken = currentHandle(request, options.nodeEnv);
    if (!handleToken) {
      return reply.code(401).send({ code: "AUTH_REQUIRED", message: "Authentication required" });
    }
    const now = options.now();
    try {
      const resolved = await acknowledgePlaytestRecovery(
        options.db,
        handleToken,
        body.data.recoveryVersion,
        { now }
      );
      const session = await sessionPayload(options.db, handleToken, now, resolved);
      return session ?? reply.code(401).send({
        code: "AUTH_REQUIRED",
        message: "Authentication required"
      });
    } catch (error) {
      return identityError(reply, error);
    }
  });
}
