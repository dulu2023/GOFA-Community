import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { PgDialect } from "drizzle-orm/pg-core";
import type { MigrationMeta } from "drizzle-orm/migrator";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import * as schema from "./schema.js";

type PostgresClient = ReturnType<typeof postgres>;
type PostgresOptions = NonNullable<Parameters<typeof postgres>[1]>;

type DatabaseOptions = Pick<PostgresOptions, "max" | "debug">;

export type DatabaseMigration = {
  readonly sql: readonly string[];
  readonly folderMillis: number;
  readonly hash: string;
  readonly bps: boolean;
};

export type MigrateDatabaseOptions =
  | { migrationsFolder?: string; migrations?: never }
  | { migrations: readonly DatabaseMigration[]; migrationsFolder?: never };

export type Database = {
  orm: PostgresJsDatabase<typeof schema>;
  client: PostgresClient;
  databaseName: string;
  close(): Promise<void>;
};

export function databaseNameFromUrl(url: string): string {
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  if (!name) throw new Error("Database URL must include a database name");
  return name;
}

export function createDatabase(url: string, options: DatabaseOptions = {}): Database {
  const client = postgres(url, {
    max: options.max ?? 10,
    debug: options.debug
  });
  return {
    orm: drizzle(client, { schema }),
    client,
    databaseName: databaseNameFromUrl(url),
    close: () => client.end()
  };
}

export async function migrateDatabase(
  database: Database,
  options: MigrateDatabaseOptions = {}
): Promise<void> {
  const hasMigrations = Object.prototype.hasOwnProperty.call(options, "migrations");
  const hasMigrationsFolder = Object.prototype.hasOwnProperty.call(options, "migrationsFolder");
  if (hasMigrations && hasMigrationsFolder) {
    throw new Error("migrations and migrationsFolder are mutually exclusive");
  }
  if (hasMigrations) {
    const migrations = validateInMemoryMigrations(options.migrations);
    const dialect = new PgDialect();
    await dialect.migrate(
      migrations,
      database.orm._.session as unknown as Parameters<PgDialect["migrate"]>[1],
      {
        migrationsFolder: "<in-memory>"
      }
    );
    return;
  }
  if (options.migrationsFolder !== undefined && !isAbsolute(options.migrationsFolder)) {
    throw new Error("migrationsFolder must be an absolute path");
  }
  const migrationsFolder = options.migrationsFolder
    ?? fileURLToPath(new URL("../drizzle", import.meta.url));
  await migrate(database.orm, { migrationsFolder });
}

function validateInMemoryMigrations(
  migrations: readonly DatabaseMigration[] | undefined
): MigrationMeta[] {
  if (!Array.isArray(migrations) || migrations.length === 0 || migrations.length > 10_000) {
    throw new Error("in-memory migrations are invalid");
  }
  let previousMillis = -1;
  return migrations.map((migration: DatabaseMigration) => {
    const keys = migration && typeof migration === "object"
      ? Object.keys(migration).sort()
      : [];
    if (
      keys.join(",") !== "bps,folderMillis,hash,sql"
      || !Array.isArray(migration.sql)
      || migration.sql.length === 0
      || !migration.sql.every((statement) => typeof statement === "string")
      || typeof migration.bps !== "boolean"
      || !Number.isSafeInteger(migration.folderMillis)
      || migration.folderMillis <= 0
      || migration.folderMillis <= previousMillis
      || !/^[0-9a-f]{64}$/.test(migration.hash)
    ) {
      throw new Error("in-memory migrations are invalid");
    }
    previousMillis = migration.folderMillis;
    return {
      sql: [...migration.sql],
      bps: migration.bps,
      folderMillis: migration.folderMillis,
      hash: migration.hash
    };
  });
}
