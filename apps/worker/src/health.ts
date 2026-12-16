import { createServer, type Server } from "node:http";
import { performance } from "node:perf_hooks";

export type WorkerHealth = {
  markPollSucceeded(atMs: number): void;
  markPollFailed(atMs: number): void;
  isReady(atMs: number): boolean;
};

export function monotonicProcessNow(): number {
  return performance.now();
}

export function createWorkerHealth(options: { staleAfterMs: number }): WorkerHealth {
  if (!Number.isFinite(options.staleAfterMs) || options.staleAfterMs <= 0) {
    throw new Error("staleAfterMs must be finite and greater than zero");
  }
  let latestPoll: { succeeded: boolean; atMs: number } | null = null;
  return {
    markPollSucceeded(atMs) {
      latestPoll = { succeeded: true, atMs };
    },
    markPollFailed(atMs) {
      latestPoll = { succeeded: false, atMs };
    },
    isReady(atMs) {
      if (!latestPoll?.succeeded) return false;
      const ageMs = atMs - latestPoll.atMs;
      return ageMs >= 0 && ageMs <= options.staleAfterMs;
    }
  };
}

export function createWorkerHealthServer(input: {
  health: WorkerHealth;
  now?: () => number;
}): {
  listen(options: { host: string; port: number }): Promise<string>;
  close(): Promise<void>;
} {
  const now = input.now ?? monotonicProcessNow;
  let server: Server | undefined;
  return {
    listen(options) {
      if (server) throw new Error("Worker health server is already listening");
      server = createServer((request, response) => {
        const live = request.url === "/health/live";
        const ready = request.url === "/health/ready";
        const statusCode = live ? 200 : ready && input.health.isReady(now()) ? 200 : 503;
        response.writeHead(statusCode, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ status: live ? "live" : statusCode === 200 ? "ready" : "unavailable" }));
      });
      return new Promise((resolvePromise, reject) => {
        server!.once("error", reject);
        server!.listen(options.port, options.host, () => {
          server!.removeListener("error", reject);
          const address = server!.address();
          if (!address || typeof address === "string") {
            reject(new Error("Worker health server did not expose a TCP address"));
            return;
          }
          resolvePromise(`http://${options.host}:${address.port}`);
        });
      });
    },
    close() {
      if (!server) return Promise.resolve();
      const current = server;
      server = undefined;
      return new Promise((resolvePromise, reject) => {
        current.close((error) => error ? reject(error) : resolvePromise());
      });
    }
  };
}
