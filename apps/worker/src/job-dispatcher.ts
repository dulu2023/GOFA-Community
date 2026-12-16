import type { DueJob } from "@gofa/persistence";

export type JobHandlerResult = {
  status: "resolved" | "rescheduled" | "failed";
  nextDueAt?: Date;
  failureCode?: string;
  transient?: boolean;
};

export type JobHandler = (job: DueJob, serverNow: Date) => Promise<JobHandlerResult>;

type DispatcherInput = {
  handlers: Readonly<Record<string, JobHandler>>;
  maxAttempts: number;
  concurrency?: number;
  serializeBy?: (job: DueJob) => string | null | undefined;
  executionClock?: () => Date;
  refreshLease?: (job: DueJob, now: Date) => Promise<DueJob | null>;
  claim?: (now: Date, limit: number) => Promise<DueJob[]>;
  transition?: (job: DueJob, result: JobHandlerResult, serverNow: Date) => Promise<void>;
};

function retryAt(now: Date, attempts: number): Date {
  const delayMs = Math.min(5 * 60_000, 1_000 * 2 ** Math.max(0, attempts - 1));
  return new Date(now.getTime() + delayMs);
}

export function sanitizeFailureCode(cause: unknown): string {
  const candidate = cause && typeof cause === "object" && "code" in cause
    ? (cause as { code?: unknown }).code
    : undefined;
  const raw = typeof candidate === "string" && candidate.length > 0
    ? candidate
    : cause instanceof Error ? cause.name : "UNKNOWN_ERROR";
  return raw.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 64) || "UNKNOWN_ERROR";
}

export function createJobDispatcher(input: DispatcherInput): {
  dispatchOnce(now: Date, limit?: number): Promise<{ resolved: number; rescheduled: number; failed: number }>;
} {
  if (!Number.isInteger(input.maxAttempts) || input.maxAttempts < 1) {
    throw new RangeError("maxAttempts must be a positive integer");
  }
  const concurrency = input.concurrency ?? 1;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) {
    throw new RangeError("concurrency must be an integer between 1 and 32");
  }
  return {
    async dispatchOnce(now, limit = 25) {
      if (!input.claim) throw new Error("Job dispatcher requires a claim function");
      const jobs = await input.claim(now, limit);
      const counts = { resolved: 0, rescheduled: 0, failed: 0 };
      const transitionFailures: unknown[] = [];
      const processJob = async (job: DueJob, serverNow: Date, refreshLease: boolean) => {
        let currentJob = job;
        let result: JobHandlerResult;
        try {
          if (refreshLease && input.refreshLease) {
            const refreshed = await input.refreshLease(job, serverNow);
            // Another authoritative transaction may already have completed a
            // queued job (for example, one battle-window admission settling
            // every attack for the target). A failed lease CAS is a fence, not
            // permission to execute with the stale lease.
            if (!refreshed) return;
            currentJob = refreshed;
          }
          const handler = input.handlers[currentJob.kind];
          result = handler
            ? await handler(currentJob, serverNow)
            : { status: "failed", failureCode: "UNSUPPORTED_JOB_KIND" };
        } catch (cause) {
          result = {
            status: currentJob.attempts >= input.maxAttempts ? "failed" : "rescheduled",
            failureCode: sanitizeFailureCode(cause)
          };
        }
        if (result.status === "rescheduled" && currentJob.attempts >= input.maxAttempts && !result.transient) {
          result = { ...result, status: "failed" };
        } else if (result.status === "rescheduled" && !result.nextDueAt) {
          const finishedAt = input.executionClock?.() ?? serverNow;
          const retryBase = finishedAt > serverNow ? finishedAt : serverNow;
          result = { ...result, nextDueAt: retryAt(retryBase, currentJob.attempts) };
        }
        try {
          await input.transition?.(currentJob, result, serverNow);
          counts[result.status] += 1;
        } catch (cause) {
          transitionFailures.push(cause);
        }
      };
      const queues: DueJob[][] = [];
      const keyedQueues = new Map<string, DueJob[]>();
      for (const job of jobs) {
        const key = input.serializeBy?.(job);
        if (key === null || key === undefined) {
          queues.push([job]);
          continue;
        }
        const existing = keyedQueues.get(key);
        if (existing) {
          existing.push(job);
          continue;
        }
        const queue = [job];
        keyedQueues.set(key, queue);
        queues.push(queue);
      }
      let nextIndex = 0;
      const worker = async () => {
        for (;;) {
          const index = nextIndex++;
          if (index >= queues.length) return;
          const queue = queues[index]!;
          for (let position = 0; position < queue.length; position += 1) {
            const serverNow = position === 0 ? now : input.executionClock?.() ?? now;
            await processJob(queue[position]!, serverNow, position > 0);
          }
        }
      };
      await Promise.all(Array.from(
        { length: Math.min(concurrency, queues.length) },
        () => worker()
      ));
      if (transitionFailures.length) {
        throw new AggregateError(transitionFailures, "Due-job transitions failed");
      }
      return counts;
    }
  };
}
