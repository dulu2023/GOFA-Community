import { eq, sql } from "drizzle-orm";
import type { AlliedTechEventConfig } from "@gofa/domain";
import type { Database } from "./db.js";
import { alliedTechEventConfig } from "./schema.js";

type Reader = Pick<Database["orm"], "select">;

export async function readAlliedTechEventConfig(reader: Reader): Promise<AlliedTechEventConfig & { revision: number }> {
  const [row] = await reader.select().from(alliedTechEventConfig)
    .where(eq(alliedTechEventConfig.id, "allied-tech"));
  if (!row) throw new Error("Allied tech activity configuration is missing");
  return { enabled: row.enabled, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString(), revision: row.revision };
}

function scheduleDate(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error("Activity timestamps must be ISO dates with an explicit timezone");
  }
  return new Date(value);
}

export async function setAlliedTechEventConfig(database: Database, input: AlliedTechEventConfig) {
  const startsAt = scheduleDate(input.startsAt);
  const endsAt = scheduleDate(input.endsAt);
  if (typeof input.enabled !== "boolean" || endsAt <= startsAt) throw new Error("Invalid activity configuration");
  const [row] = await database.orm.update(alliedTechEventConfig).set({
    enabled: input.enabled, startsAt, endsAt, updatedAt: new Date(),
    revision: sql`${alliedTechEventConfig.revision} + 1`
  }).where(eq(alliedTechEventConfig.id, "allied-tech")).returning();
  if (!row) throw new Error("Allied tech activity configuration is missing");
  return { enabled: row.enabled, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString(), revision: row.revision };
}
