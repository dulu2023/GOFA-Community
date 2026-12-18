import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { buildFleetOrderRowsInsert } from "./fleet-orders.js";

const orderRows = [
  {
    id: "order-1",
    fleetId: "fleet-1",
    actorId: "player-1",
    kind: "transport",
    originPlanetId: null,
    targetPlanetId: "planet-1",
    submittedAt: new Date("2026-12-18T00:00:00.000Z"),
    dueAt: new Date("2026-12-18T00:01:00.000Z"),
    status: "scheduled",
    idempotencyKey: "key-1",
    battleRuleVersion: "battle-1",
    travelRuleVersion: "travel-1",
    seed: "seed-1"
  },
  {
    id: "order-2",
    fleetId: "fleet-2",
    actorId: "player-1",
    kind: "transport",
    originPlanetId: "planet-2",
    targetPlanetId: "planet-1",
    submittedAt: new Date("2026-12-18T00:00:00.000Z"),
    dueAt: new Date("2026-12-18T00:02:00.000Z"),
    status: "scheduled",
    idempotencyKey: "key-2",
    battleRuleVersion: "battle-1",
    travelRuleVersion: "travel-1",
    seed: "seed-2"
  }
] as unknown as Parameters<typeof buildFleetOrderRowsInsert>[0];

describe("buildFleetOrderRowsInsert", () => {
  it("uses one unnest insert with one array per column", () => {
    const query = new PgDialect().sqlToQuery(buildFleetOrderRowsInsert(orderRows));

    expect(query.sql).toMatch(/insert into "fleet_orders"/);
    expect(query.sql.match(/unnest\(/g)).toHaveLength(1);
    expect(query.sql).not.toMatch(/values \(/i);
    expect(query.params).toHaveLength(13);
    expect(query.params[0]).toEqual(["order-1", "order-2"]);
    expect(query.params[4]).toEqual([null, "planet-2"]);
  });
});
