import cookie from "@fastify/cookie";
import { createHash, timingSafeEqual } from "node:crypto";
import {registerTopbarRoutes} from './routes/topbar-routes.js';
import {registerAllianceRoutes} from './routes/alliance-routes.js';
import type { Database } from "@gofa/persistence";
import Fastify, { type FastifyInstance } from "fastify";
import { registerCommanderSkillRoutes } from "./routes/commander-skill-routes.js";
import { registerLegacyInviteLoginRoute } from "./routes/demo-login-routes.js";
import { registerSessionRoutes } from "./routes/session-routes.js";
import { registerPlaytestSessionRoutes } from "./routes/playtest-session-routes.js";
import { registerOfflineDesktopSessionRoute } from "./routes/offline-desktop-session-routes.js";
import { registerSeasonEconomyRoutes } from "./routes/season-economy-routes.js";
import { registerFleetRoutes } from "./routes/fleet-routes.js";
import { registerCoordinatedAttackRoutes } from "./routes/coordinated-attack-routes.js";
import { registerFleetMovementRoutes } from "./routes/fleet-movement-routes.js";
import { registerEspionageRoutes } from "./routes/espionage-routes.js";
import { registerGalaxyMapRoutes } from "./routes/galaxy-map-routes.js";
import { registerMothershipRoutes } from "./routes/mothership-routes.js";
import { registerPlanetStructureRoutes } from "./routes/planet-structure-routes.js";
import { registerReadRoutes } from "./routes/read-routes.js";
import { registerReportRoutes } from "./routes/report-routes.js";
import {
  createReadinessProbe,
  registerHealthRoutes,
  type ReadinessResult
} from "./routes/health-routes.js";
import {
  createJsonAuditLogger,
  type AuditLogger
} from "./observability.js";
import { registerNotifications } from "./notifications.js";
import { resolveAuthMode, resolvePlayerId, type AuthMode } from "./auth.js";
import { createHttpMetrics, deriveOpsMetricsToken, registerHttpMetrics } from "./http-metrics.js";
import {
  createReadRequestCoalescer,
  type ReadRequestCoalescer
} from "./read-request-coalescer.js";

export type CreateAppOptions = {
  db: Database;
  nodeEnv?: string;
  authMode?: AuthMode;
  sessionSecret?: string;
  autoLoginPlayerId?: string;
  now?: () => Date;
  espionageTravelDurationMs?: number;
  notificationPollIntervalMs?: number | false;
  readinessProbe?: () => Promise<ReadinessResult>;
  workerHealthUrl?: string;
  trustedProxyHops?: number;
  auditLogger?: AuditLogger;
  publicOrigin?: string;
  publicOrigins?: readonly string[];
  recoveryRateLimit?: { maxAttempts: number; windowMs: number };
  loginRateLimit?: { maxAttempts: number; windowMs: number };
  startPlaytestRecovery?: typeof import("@gofa/persistence").startPlaytestRecovery;
  opsMetricsToken?: string;
  readRequestCacheTtlMs?: number;
  readRequestCoalescer?: ReadRequestCoalescer;
  offlineDesktop?: {
    playerId: string;
    internalProxyToken: string;
  };
};

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  if (normalized === "localhost" || normalized.endsWith(".localhost")) return true;
  if (normalized === "[::1]" || normalized === "::1") return true;
  const octets = normalized.split(".");
  return octets.length === 4
    && octets[0] === "127"
    && octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255);
}

function equalSecret(left: string, right: string): boolean {
  const leftHash = createHash("sha256").update(left).digest();
  const rightHash = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftHash, rightHash);
}

export function createApp(options: CreateAppOptions): FastifyInstance {
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? "development";
  const authMode = resolveAuthMode({ authMode: options.authMode, nodeEnv });
  const sessionSecret = options.sessionSecret ?? process.env.SESSION_SECRET;
  const autoLoginPlayerId = options.autoLoginPlayerId ?? process.env.DEMO_AUTO_LOGIN_PLAYER_ID;
  const primaryPublicOrigin = options.publicOrigin ?? process.env.PUBLIC_ORIGIN;
  const configuredPublicOrigins = options.publicOrigins ?? (() => {
    const configured = process.env.PUBLIC_ORIGINS;
    const additionalPublicOrigins = configured === undefined || configured === ""
      ? []
      : configured.split(",").map((origin) => origin.trim());
    if (additionalPublicOrigins.some((origin) => origin.length === 0)) {
      throw new Error("PUBLIC_ORIGINS must be a comma-separated list of absolute origins");
    }
    return [
      ...(primaryPublicOrigin ? [primaryPublicOrigin] : []),
      ...additionalPublicOrigins
    ];
  })();
  const publicOrigins = new Set<string>();
  const trustedProxyHops = options.trustedProxyHops
    ?? Number(process.env.TRUST_PROXY_HOPS ?? "0");
  if (!Number.isInteger(trustedProxyHops) || trustedProxyHops < 0 || trustedProxyHops > 2) {
    throw new Error("TRUST_PROXY_HOPS must be an integer between 0 and 2");
  }
  if (!sessionSecret || sessionSecret.length < 32) {
    throw new Error("SESSION_SECRET must contain at least 32 characters");
  }
  if (autoLoginPlayerId !== undefined && authMode !== "local-demo") {
    throw new Error("DEMO_AUTO_LOGIN_PLAYER_ID requires AUTH_MODE=local-demo");
  }
  if (authMode === "offline-desktop") {
    if (!options.offlineDesktop?.playerId) {
      throw new Error("offlineDesktop.playerId is required in offline-desktop mode");
    }
    if (!options.offlineDesktop.internalProxyToken
      || options.offlineDesktop.internalProxyToken.length < 32) {
      throw new Error("offlineDesktop.internalProxyToken must contain at least 32 characters");
    }
  } else if (options.offlineDesktop !== undefined) {
    throw new Error("offlineDesktop configuration requires AUTH_MODE=offline-desktop");
  }
  for (const publicOrigin of configuredPublicOrigins) {
    let parsed: URL;
    try {
      parsed = new URL(publicOrigin);
    } catch {
      throw new Error("PUBLIC_ORIGIN must be an absolute origin");
    }
    if (parsed.origin !== publicOrigin || !["http:", "https:"].includes(parsed.protocol)) {
      throw new Error("PUBLIC_ORIGIN must be an absolute origin");
    }
    const isLoopbackHttp = parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname);
    if (nodeEnv === "production" && parsed.protocol !== "https:" && !isLoopbackHttp) {
      throw new Error("PUBLIC_ORIGIN must use HTTPS in production");
    }
    publicOrigins.add(publicOrigin);
  }
  if (nodeEnv === "production" && authMode === "playtest" && publicOrigins.size === 0) {
    throw new Error("PUBLIC_ORIGIN is required in production playtest");
  }
  if (authMode === "offline-desktop") {
    const [offlineOrigin] = [...publicOrigins];
    const parsed = offlineOrigin ? new URL(offlineOrigin) : null;
    if (publicOrigins.size !== 1 || parsed?.protocol !== "http:"
      || !isLoopbackHostname(parsed.hostname)) {
      throw new Error("offline-desktop requires exactly one loopback HTTP PUBLIC_ORIGIN");
    }
  }

  const app = Fastify({
    logger: false,
    bodyLimit: authMode === "playtest" || authMode === "offline-desktop" ? 8 * 1024 : 1_048_576,
    trustProxy: trustedProxyHops
  });
  const readRequestCoalescer = options.readRequestCoalescer ?? createReadRequestCoalescer({
    // A notification burst can make several tabs request the same private
    // snapshot a few milliseconds apart. Reuse that already-validated result
    // briefly; successful commands and worker events invalidate it before
    // clients are told to refresh.
    // Keep bursty private snapshots for one second. Commands and outbox
    // events invalidate the actor/domain entries, so this only coalesces
    // duplicate reads while PostgreSQL is under load.
    successTtlMs: options.readRequestCacheTtlMs ?? 1_000,
    maxEntries: 512
  });
  if (authMode === "offline-desktop") {
    const internalProxyToken = options.offlineDesktop!.internalProxyToken;
    app.addHook("onRequest", async (request, reply) => {
      const supplied = request.headers["x-gofa-offline-proxy"];
      if (typeof supplied === "string" && equalSecret(supplied, internalProxyToken)) return;
      return reply.code(403).send({
        code: "DESKTOP_PROXY_REQUIRED",
        message: "Desktop proxy authentication required"
      });
    });
  }
  app.addHook("onSend", async (request, reply, payload) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)
      && reply.statusCode >= 200 && reply.statusCode < 400) {
      try {
        const playerId = await resolvePlayerId(request, { authMode, db: options.db, nodeEnv });
        if (playerId) readRequestCoalescer.invalidate({ playerId });
      } catch {
        // A completed command must still reach its caller if a second identity
        // lookup fails. The 500 ms TTL bounds any cache staleness in this rare
        // path, and the outbox event will perform domain invalidation.
      }
    }
    return payload;
  });
  const configuredOpsMetricsToken = options.opsMetricsToken ?? process.env.OPS_METRICS_TOKEN;
  if (configuredOpsMetricsToken !== undefined && configuredOpsMetricsToken.trim().length === 0) {
    throw new Error("OPS_METRICS_TOKEN must not be empty");
  }
  const opsMetricsToken = configuredOpsMetricsToken ?? deriveOpsMetricsToken(sessionSecret);
  app.setErrorHandler((error, request, reply) => {
    const errorFields = error !== null && typeof error === "object"
      ? error as Record<string, unknown>
      : {};
    const errorCode = typeof errorFields.code === "string" ? errorFields.code : "UNKNOWN";
    const statusCode = typeof errorFields.statusCode === "number" ? errorFields.statusCode : 500;
    if(errorCode==='FST_ERR_CTP_BODY_TOO_LARGE')return reply.header('Cache-Control','no-store').code(413).send({code:'PAYLOAD_TOO_LARGE',message:'提交内容过大，请减少本次选择的数量或消息长度后重试'});
    if (nodeEnv === "production") {
      const fastifyClientError = statusCode >= 400
        && statusCode < 500
        && errorCode.startsWith("FST_ERR_");
      const responseStatus = fastifyClientError ? statusCode : 500;
      console.error(JSON.stringify({
        event: "http_unhandled_error",
        requestId: request.id,
        method: request.method,
        route: request.routeOptions.url,
        errorName: error instanceof Error ? error.name : "UnknownError",
        errorCode
      }));
      reply.header("Cache-Control", "no-store");
      return reply.code(responseStatus).send({
        code: fastifyClientError ? "REQUEST_REJECTED" : "INTERNAL_SERVER_ERROR",
        message: fastifyClientError ? "请求无法处理" : "服务器暂时不可用"
      });
    }
    return reply.code(statusCode).send({
      statusCode,
      error: error instanceof Error ? error.name : "UnknownError",
      message: error instanceof Error ? error.message : "Unknown error"
    });
  });
  // Keep the small default for auth and ordinary commands. Fleet bulk routes
  // have no game-layer fleet-count ceiling, but retain a finite transport
  // budget so unauthenticated JSON parsing cannot consume unbounded memory.
  // The nginx edge uses the same 16 MiB ceiling.
  app.addHook('onRoute',route=>{
    if(route.method==='POST'&&route.url==='/api/fleet-order-batches')route.bodyLimit=16*1024*1024;
    if(route.method==='POST'&&['/api/fleet-loadouts/preview','/api/fleet-loadouts/preview-v2','/api/fleet-loadouts/batch'].includes(route.url))route.bodyLimit=16*1024*1024;
    if((route.method==='POST'&&route.url==='/api/fleet-groups')
      ||(route.method==='PUT'&&['/api/fleet-groups/:groupId','/api/fleet-group-memberships'].includes(route.url)))route.bodyLimit=512*1024;
    if(route.method==='POST'&&['/api/player-mails','/api/alliance-conversations','/api/alliance-commands','/api/alliance-log-read'].includes(route.url))route.bodyLimit=128*1024;
  });
  const auditLogger = options.auditLogger ?? (
    nodeEnv === "test" ? () => undefined : createJsonAuditLogger()
  );
  app.register(cookie, { secret: sessionSecret });
  if (authMode === "playtest" || authMode === "offline-desktop") {
    app.addHook("onRequest", async (request, reply) => {
      const isWebApiRequest = authMode === "playtest" && request.url.startsWith("/api/")
        && request.headers["x-gofa-client"] === "web";
      if (isWebApiRequest && request.headers["x-gofa-client-version"] !== "1") {
        reply.header("Clear-Site-Data", '"storage", "executionContexts"');
      }
      if (/^\/api\/(?:auth\/|playtest\/|recovery\/|session$|logout$)/.test(request.url)) {
        reply.header("Cache-Control", "no-store");
      }
      if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) return;
      if (typeof request.headers.origin !== "string" || !publicOrigins.has(request.headers.origin)) {
        return reply.code(403).send({ code: "ORIGIN_REJECTED", message: "Origin rejected" });
      }
      const contentType = request.headers["content-type"];
      const contentLength = Number(request.headers["content-length"] ?? 0);
      const hasBody = contentLength > 0 || request.headers["transfer-encoding"] !== undefined;
      if (request.headers["x-gofa-client"] !== "web"
        || request.headers["x-requested-with"] !== "gofa-web"
        || (hasBody && (typeof contentType !== "string"
          || !/^application\/json(?:\s*;|$)/i.test(contentType)))) {
        return reply.code(403).send({ code: "CLIENT_REJECTED", message: "Client rejected" });
      }
    });
  }
  const notificationHub = registerNotifications(app, {
    db: options.db,
    authMode,
    nodeEnv,
    publicOrigins,
    pollIntervalMs: options.notificationPollIntervalMs ?? (nodeEnv === "test" ? false : 500),
    invalidateReads: (events) => {
      const scopes = new Set<string>();
      for (const event of events) {
        if (event.type === "fleet.changed") {
          scopes.add("fleets");
          scopes.add("fleets-page");
          scopes.add("fleet-groups");
          scopes.add("fleet-avoidance");
          scopes.add("fleet-movements");
          scopes.add("planet-overview");
          scopes.add("planet-base");
        } else if (event.type === "planet.changed") {
          scopes.add("planet-overview");
          scopes.add("planet-base");
        } else if (event.type === "scan.changed") {
          scopes.add("scan-missions");
        } else if (event.type === "mothership.changed") {
          // Shield/refit state is projected into incoming movement protection.
          scopes.add("fleet-movements");
        } else if (event.type === "report.created") {
          scopes.add("reports-read-state");
        }
      }
      if (scopes.size > 0) readRequestCoalescer.invalidate({ scopes: [...scopes] });
    }
  });
  // @fastify/websocket must be registered before ordinary HTTP routes so its
  // upgrade handler is installed in time. Metrics intentionally starts after
  // the long-lived notification socket and covers the HTTP API below.
  registerHttpMetrics(app, { metrics: createHttpMetrics(), token: opsMetricsToken });
  registerHealthRoutes(app, {
    probe: options.readinessProbe ?? createReadinessProbe(options.db),
    workerProbe: async () => {
      const url = options.workerHealthUrl ?? process.env.WORKER_HEALTH_URL;
      if (!url) return false;
      const response = await fetch(`${url.replace(/\/$/, "")}/health/ready`, {
        signal: AbortSignal.timeout(1500)
      });
      return response.ok;
    }
  });
  registerSessionRoutes(app, {
    db: options.db,
    authMode,
    nodeEnv,
    autoLoginPlayerId,
    disconnectPlayer: (playerId) => notificationHub.disconnectPlayer(playerId)
  });
  if (authMode === "offline-desktop") {
    registerOfflineDesktopSessionRoute(app, {
      db: options.db,
      nodeEnv,
      playerId: options.offlineDesktop!.playerId
    });
  }
  if (authMode === "playtest") {
    registerPlaytestSessionRoutes(app, {
      db: options.db,
      nodeEnv,
      now: options.now ?? (() => new Date()),
      recoveryRateLimit: options.recoveryRateLimit,
      loginRateLimit: options.loginRateLimit,
      startRecovery: options.startPlaytestRecovery,
      disconnectPlayer: (playerId) => notificationHub.disconnectPlayer(playerId)
    });
  }
  if (authMode === "test" || authMode === "local-demo") {
    registerLegacyInviteLoginRoute(app, { db: options.db, nodeEnv });
  }
  registerReadRoutes(app, {
    db: options.db,
    authMode,
    nodeEnv,
    now: options.now ?? (() => new Date()),
    readRequestCoalescer
  });
  registerTopbarRoutes(app, {db:options.db,authMode,nodeEnv});
  registerSocialRoutes(app,{db:options.db,authMode,nodeEnv,now:options.now??(()=>new Date())});
  registerCommanderSkillRoutes(app, { db: options.db, authMode, nodeEnv });
  registerSeasonEconomyRoutes(app, {
    db: options.db,
    authMode,
    nodeEnv,
    now: options.now ?? (() => new Date())
  });
  registerGalaxyMapRoutes(app, { db: options.db, authMode, nodeEnv });
  registerReportRoutes(app, { db: options.db, authMode, nodeEnv, readRequestCoalescer });
  registerAllianceRoutes(app,{db:options.db,authMode,nodeEnv,now:options.now??(()=>new Date())});
  registerFleetMovementRoutes(app, {
    db: options.db,
    authMode,
    nodeEnv,
    now: options.now ?? (() => new Date()),
    readRequestCoalescer
  });
  registerFleetRoutes(app, {
    db: options.db,
    authMode,
    nodeEnv,
    now: options.now ?? (() => new Date()),
    auditLogger,
    readRequestCoalescer
  });
  if (authMode !== "playtest") {
    registerCoordinatedAttackRoutes(app, {
      db: options.db,
      authMode,
      nodeEnv,
      now: options.now ?? (() => new Date())
    });
  }
  registerMothershipRoutes(app, {
    db: options.db,
    authMode,
    nodeEnv,
    now: options.now ?? (() => new Date()),
    auditLogger
  });
  registerPlanetStructureRoutes(app, {
    db: options.db,
    authMode,
    nodeEnv,
    now: options.now ?? (() => new Date()),
    auditLogger,
    readRequestCoalescer
  });
  registerEspionageRoutes(app, {
    db: options.db,
    authMode,
    nodeEnv,
    now: options.now ?? (() => new Date()),
    travelDurationMs: options.espionageTravelDurationMs ?? 5 * 1000,
    auditLogger
  });
  return app;
}
import {registerSocialRoutes} from './routes/social-routes.js';
