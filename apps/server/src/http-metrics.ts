import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";

type StartedRequest = {
  method: string;
  route: string;
  startedAt: number;
  inflight: number;
  finished: boolean;
};

type Sample = {
  at: number;
  method: string;
  route: string;
  durationMs: number;
  statusCode: number;
  responseBytes: number;
  inflight: number;
};

export type HttpMetricRoute = {
  method: string;
  route: string;
  count: number;
  inflightCurrent: number;
  inflightMax: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  totalMs: number;
  status4xx: number;
  status5xx: number;
  responseBytes: number;
};

export type HttpMetricsSnapshot = {
  generatedAt: string;
  inflightCurrent: number;
  windows: readonly {
    windowMs: number;
    routes: readonly HttpMetricRoute[];
  }[];
};

export type HttpMetrics = ReturnType<typeof createHttpMetrics>;

const DEFAULT_WINDOWS = [60_000, 5 * 60_000, 15 * 60_000] as const;
const OPS_METRICS_TOKEN_CONTEXT = "gofa/ops/http-metrics/v1";

export function deriveOpsMetricsToken(sessionSecret: string): string {
  return createHmac("sha256", sessionSecret)
    .update(OPS_METRICS_TOKEN_CONTEXT)
    .digest("base64url");
}

function rounded(value: number): number {
  return Number(value.toFixed(2));
}

function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.max(0, Math.ceil(sorted.length * fraction) - 1);
  return sorted[Math.min(index, sorted.length - 1)]!;
}

export function createHttpMetrics(options: {
  now?: () => number;
  retentionMs?: number;
  windows?: readonly number[];
  maxSamples?: number;
} = {}) {
  const now = options.now ?? (() => performance.now());
  const retentionMs = options.retentionMs ?? 15 * 60_000;
  const windows = options.windows ?? DEFAULT_WINDOWS;
  const maxSamples = options.maxSamples ?? 100_000;
  const samples: Sample[] = [];
  const inflightByRoute = new Map<string, number>();
  let inflightCurrent = 0;

  const routeKey = (method: string, route: string) => `${method} ${route}`;
  const prune = (at: number) => {
    const cutoff = at - retentionMs;
    let remove = 0;
    while (remove < samples.length && samples[remove]!.at < cutoff) remove += 1;
    if (remove > 0) samples.splice(0, remove);
  };

  return {
    start(method: string, route: string): StartedRequest {
      const startedAt = now();
      prune(startedAt);
      const key = routeKey(method, route);
      const routeInflight = (inflightByRoute.get(key) ?? 0) + 1;
      inflightByRoute.set(key, routeInflight);
      inflightCurrent += 1;
      return { method, route, startedAt, inflight: routeInflight, finished: false };
    },
    finish(started: StartedRequest, statusCode: number, responseBytes: number): void {
      if (started.finished) return;
      started.finished = true;
      const finishedAt = now();
      const key = routeKey(started.method, started.route);
      const remaining = Math.max(0, (inflightByRoute.get(key) ?? 1) - 1);
      if (remaining === 0) inflightByRoute.delete(key);
      else inflightByRoute.set(key, remaining);
      inflightCurrent = Math.max(0, inflightCurrent - 1);
      samples.push({
        at: finishedAt,
        method: started.method,
        route: started.route,
        durationMs: Math.max(0, finishedAt - started.startedAt),
        statusCode,
        responseBytes: Math.max(0, responseBytes),
        inflight: started.inflight
      });
      if (samples.length > maxSamples) samples.splice(0, samples.length - maxSamples);
      prune(finishedAt);
    },
    snapshot(): HttpMetricsSnapshot {
      const at = now();
      prune(at);
      return {
        generatedAt: new Date(Date.now()).toISOString(),
        inflightCurrent,
        windows: windows.map(windowMs => {
          const groups = new Map<string, Sample[]>();
          for (const sample of samples) {
            if (sample.at < at - windowMs) continue;
            const key = routeKey(sample.method, sample.route);
            const group = groups.get(key) ?? [];
            group.push(sample);
            groups.set(key, group);
          }
          const routes = [...groups.values()].map(group => {
            const durations = group.map(sample => sample.durationMs).sort((a, b) => a - b);
            const totalMs = durations.reduce((sum, value) => sum + value, 0);
            const first = group[0]!;
            const key = routeKey(first.method, first.route);
            return {
              method: first.method,
              route: first.route,
              count: group.length,
              inflightCurrent: inflightByRoute.get(key) ?? 0,
              inflightMax: Math.max(...group.map(sample => sample.inflight)),
              avgMs: rounded(totalMs / group.length),
              p50Ms: rounded(percentile(durations, 0.5)),
              p95Ms: rounded(percentile(durations, 0.95)),
              p99Ms: rounded(percentile(durations, 0.99)),
              maxMs: rounded(durations.at(-1) ?? 0),
              totalMs: rounded(totalMs),
              status4xx: group.filter(sample => sample.statusCode >= 400 && sample.statusCode < 500).length,
              status5xx: group.filter(sample => sample.statusCode >= 500).length,
              responseBytes: group.reduce((sum, sample) => sum + sample.responseBytes, 0)
            } satisfies HttpMetricRoute;
          }).sort((left, right) => right.totalMs - left.totalMs || right.count - left.count);
          return { windowMs, routes };
        })
      };
    }
  };
}

function tokenMatches(actual: string | undefined, expected: string): boolean {
  if (!actual?.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(actual.slice("Bearer ".length));
  const wanted = Buffer.from(expected);
  return supplied.length === wanted.length && timingSafeEqual(supplied, wanted);
}

function responseBytes(request: FastifyRequest, contentLength: unknown): number {
  const value = typeof contentLength === "number" ? contentLength : Number(contentLength ?? 0);
  if (Number.isFinite(value) && value >= 0) return value;
  const requestLength = Number(request.headers["content-length"] ?? 0);
  return Number.isFinite(requestLength) ? Math.max(0, requestLength) : 0;
}

export function registerHttpMetrics(app: FastifyInstance, options: {
  metrics: HttpMetrics;
  token: string;
}): void {
  if (options.token.trim().length === 0) {
    throw new Error("HTTP metrics token must not be empty");
  }
  const started = new WeakMap<object, StartedRequest>();
  const finish = (request: FastifyRequest, statusCode: number, bytes = 0) => {
    const entry = started.get(request);
    if (!entry) return;
    started.delete(request);
    options.metrics.finish(entry, statusCode, bytes);
  };
  app.addHook("onRequest", async (request, reply) => {
    if (request.routeOptions.url === "/health/metrics/http"
      || request.routeOptions.url === "/api/notifications") return;
    started.set(request, options.metrics.start(request.method, request.routeOptions.url ?? "unmatched"));
    // A client can close after its request body arrived, before onResponse.
    // onRequestAbort covers an incomplete request body only. Account for the
    // disconnected response as well, without double-counting normal completion.
    reply.raw.once("close", () => {
      if (!reply.raw.writableFinished) finish(request, 499);
    });
  });
  app.addHook("onResponse", async (request, reply) => {
    finish(request, reply.statusCode, responseBytes(request, reply.getHeader("content-length")));
  });
  app.addHook("onRequestAbort", async request => { finish(request, 499); });
  app.get("/health/metrics/http", async (request, reply) => {
    if (!tokenMatches(request.headers.authorization, options.token)) {
      return reply.code(404).send({ code: "NOT_FOUND", message: "Not found" });
    }
    reply.header("Cache-Control", "no-store");
    return options.metrics.snapshot();
  });
}
