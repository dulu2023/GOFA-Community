import { readFile } from "node:fs/promises";
import type { Database } from "@gofa/persistence";
import type { FastifyInstance, FastifyReply } from "fastify";

export type ReadinessResult = {
  database: boolean;
  migrations: boolean;
  activeSeason: { valid: boolean };
  world: {
    metadata: boolean;
    systems: number;
    planets: number;
    valid: boolean;
  };
};

const unavailableWorld = { metadata: false, systems: 0, planets: 0, valid: false } as const;
const unavailableSeason = { valid: false } as const;

export async function checkDatabaseReadiness(
  db: Database,
  options: { expectedMigrationCount: number }
): Promise<ReadinessResult> {
  try {
    await db.client`select 1`;
  } catch {
    return {
      database: false,
      migrations: false,
      activeSeason: unavailableSeason,
      world: unavailableWorld
    };
  }

  try {
    const migrationRows = await db.client<{ count: number }[]>`
      select count(*)::int as count from drizzle.__drizzle_migrations
    `;
    const [activeSeason] = await db.client<{ valid: boolean }[]>`
      select coalesce(bool_or(
        status = 'active'
        and starts_at <= clock_timestamp()
        and ends_at > clock_timestamp()
        and starts_at < freezes_at
        and freezes_at < settles_at
      ), false) as valid
      from commander_seasons
    `;
    const [metadata] = await db.client<{ valid: boolean }[]>`
      select coalesce(bool_and(
        char_length(seed) > 0 and char_length(content_version) > 0
      ), false) as valid
      from sector_metadata
    `;
    const [world] = await db.client<{
      systems: number;
      planets: number;
      orphanPlanets: number;
      emptySystems: number;
    }[]>`
      select
        (select count(*)::int from systems) as systems,
        (select count(*)::int from planets) as planets,
        (select count(*)::int from planets p left join systems s on s.id = p.system_id where s.id is null) as "orphanPlanets",
        (select count(*)::int from systems s left join planets p on p.system_id = s.id where p.id is null) as "emptySystems"
    `;
    return {
      database: true,
      migrations: migrationRows[0]?.count === options.expectedMigrationCount,
      activeSeason: { valid: activeSeason?.valid === true },
      world: {
        metadata: metadata?.valid === true,
        systems: world?.systems ?? 0,
        planets: world?.planets ?? 0,
        valid: (metadata?.valid === true)
          && (world?.systems ?? 0) > 0
          && (world?.planets ?? 0) > 0
          && (world?.orphanPlanets ?? 1) === 0
          && (world?.emptySystems ?? 1) === 0
      }
    };
  } catch {
    return {
      database: true,
      migrations: false,
      activeSeason: unavailableSeason,
      world: unavailableWorld
    };
  }
}

export async function readLocalMigrationCount(
  journalUrl: string | URL = new URL(
    "../../../../packages/persistence/drizzle/meta/_journal.json",
    import.meta.url
  )
): Promise<number> {
  const journal: unknown = JSON.parse(await readFile(journalUrl, "utf8"));
  if (
    !journal ||
    typeof journal !== "object" ||
    !("entries" in journal) ||
    !Array.isArray(journal.entries)
  ) {
    throw new Error("Migration journal is invalid");
  }
  return journal.entries.length;
}

export function coalesceReadinessProbe(
  source: () => Promise<ReadinessResult>,
  options: { ttlMs: number; now?: () => number }
): () => Promise<ReadinessResult> {
  const now = options.now ?? Date.now;
  let cached: ReadinessResult | undefined;
  let expiresAt = Number.NEGATIVE_INFINITY;
  let inFlight: Promise<ReadinessResult> | undefined;
  return () => {
    if (cached !== undefined && now() < expiresAt) return Promise.resolve(cached);
    if (inFlight) return inFlight;
    const current = source().then((result) => {
      cached = result;
      expiresAt = now() + options.ttlMs;
      return result;
    }).finally(() => {
      if (inFlight === current) inFlight = undefined;
    });
    inFlight = current;
    return current;
  };
}

export function createReadinessProbe(
  db: Database,
  options: {
    journalUrl?: string | URL;
    expectedMigrationCount?: number;
  } = {}
): () => Promise<ReadinessResult> {
  const expectedMigrationCount = options.expectedMigrationCount === undefined
    ? readLocalMigrationCount(options.journalUrl)
    : Promise.resolve(options.expectedMigrationCount);
  return coalesceReadinessProbe(async () => checkDatabaseReadiness(db, {
    expectedMigrationCount: await expectedMigrationCount
  }), { ttlMs: 2_000 });
}

export function registerHealthRoutes(
  app: FastifyInstance,
  options: {
    probe(): Promise<ReadinessResult>;
    workerProbe?: () => Promise<boolean>;
  }
): void {
  app.get("/health/live", async () => ({ status: "live" }));
  const check = async (reply: FastifyReply, includeWorker: boolean) => {
    let result: ReadinessResult;
    try {
      result = await options.probe();
    } catch {
      return reply.code(503).send({ status: "not-ready", reason: "database" });
    }
    if (!result.database) {
      return reply.code(503).send({ status: "not-ready", reason: "database" });
    }
    if (!result.migrations) {
      return reply.code(503).send({ status: "not-ready", reason: "migrations" });
    }
    if (!result.activeSeason.valid) {
      return reply.code(503).send({ status: "not-ready", reason: "active-season" });
    }
    if (!result.world.valid) {
      return reply.code(503).send({ status: "not-ready", reason: "world" });
    }
    if (includeWorker && options.workerProbe) {
      let workerReady = false;
      try {
        workerReady = await options.workerProbe();
      } catch {
        workerReady = false;
      }
      if (!workerReady) return reply.code(503).send({ status: "not-ready", reason: "worker" });
    }
    return { status: "ready" };
  };
  app.get("/health/ready", async (_request, reply) => check(reply, false));
  app.get("/health/ready/full", async (_request, reply) => check(reply, true));
}
