const DEFAULT_DISPATCH_CONCURRENCY = 8;
const DEFAULT_MAX_DISPATCH_BATCHES_PER_POLL = 8;

function boundedInteger(value: string | undefined, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : fallback;
}

export function configuredDispatchConcurrency(
  environment: NodeJS.ProcessEnv = process.env
): number {
  return boundedInteger(
    environment.WORKER_DISPATCH_CONCURRENCY,
    DEFAULT_DISPATCH_CONCURRENCY,
    1,
    32
  );
}

export function configuredWorkerDatabasePoolSize(
  environment: NodeJS.ProcessEnv = process.env
): number {
  const dispatchConcurrency = configuredDispatchConcurrency(environment);
  return boundedInteger(
    environment.WORKER_DB_POOL_MAX,
    Math.max(12, dispatchConcurrency + 4),
    dispatchConcurrency,
    128
  );
}

export function configuredMaxDispatchBatchesPerPoll(
  environment: NodeJS.ProcessEnv = process.env
): number {
  return boundedInteger(
    environment.WORKER_MAX_DISPATCH_BATCHES_PER_POLL,
    DEFAULT_MAX_DISPATCH_BATCHES_PER_POLL,
    1,
    64
  );
}
