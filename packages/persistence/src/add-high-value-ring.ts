import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { SHORT_STAR_NAMES, sectorConfig } from "@gofa/content";
import { generateSectorStaticFields } from "@gofa/domain";
import { stableJson } from "@gofa/contracts";
import { asc, eq, sql } from "drizzle-orm";
import { createDatabase, type Database } from "./db.js";
import {
  calculateStoredPlanetCapacity,
  calculateStoredPlanetRates,
  STARTING_PLANET_RESOURCE_AMOUNT
} from "./planet-economy.js";
import { planetEconomies, planets, sectorMetadata, systems } from "./schema.js";

export const HIGH_VALUE_RING_VERSION = "high-value-ring-96-v1";
export const HIGH_VALUE_RING_SYSTEMS = 96;
export const HIGH_VALUE_RING_RADIUS = 4_500;
export const HIGH_VALUE_RING_RADIAL_JITTER = 25;
export const HIGH_VALUE_RING_OLD_MAP_MIN_DISTANCE = 500;
export const HIGH_VALUE_RING_INTERNAL_MIN_DISTANCE = 130;
export const HIGH_VALUE_RING_CITADEL_BPS = 2_500;
// New map content must use the economy rules deployed by the live game even
// when this one-off admin script is run outside a Server/Worker container.
const NEW_MAP_ECONOMY_RULE_VERSION = "slice-economy-3" as const;
const REQUIRED_MAIN_VERSION = "live-galaxy-720-filled-circle-v1";
const REQUIRED_VOID_VERSION = "void-fortress-2";

type SystemRow = typeof systems.$inferSelect;
type PlanetRow = typeof planets.$inferSelect;
type Point = Pick<SystemRow, "x" | "y">;

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function chooseNames(existing: readonly SystemRow[]): string[] {
  const used = new Set(existing.map(system => system.name.toLocaleLowerCase("en")));
  const names: string[] = [];
  for (const suffix of ["", ..."BCDEFGHIJKLMNOPQRSTUVWXYZ"]) {
    for (const base of SHORT_STAR_NAMES) {
      const name = `${base}${suffix}`;
      const key = name.toLocaleLowerCase("en");
      if (name.length > 8 || used.has(key)) continue;
      used.add(key);
      names.push(name);
      if (names.length === HIGH_VALUE_RING_SYSTEMS) return names;
    }
  }
  throw new Error("HIGH_VALUE_RING_NAME_CATALOG_EXHAUSTED");
}

export function highValueRingPositions(existing: readonly Point[], count = HIGH_VALUE_RING_SYSTEMS): Point[] {
  if (!Number.isInteger(count) || count < 1) throw new RangeError("Ring system count must be positive");
  const points: Point[] = [];
  for (let index = 0; index < count; index += 1) {
    const angle = (index * Math.PI * 2) / count;
    const radius = HIGH_VALUE_RING_RADIUS + ((index % 5) - 2) * (HIGH_VALUE_RING_RADIAL_JITTER / 2);
    const point = {
      x: Math.round(Math.cos(angle) * radius * 1000) / 1000,
      y: Math.round(Math.sin(angle) * radius * 1000) / 1000
    };
    if (existing.some(other => distance(point, other) < HIGH_VALUE_RING_OLD_MAP_MIN_DISTANCE)
      || points.some(other => distance(point, other) < HIGH_VALUE_RING_INTERNAL_MIN_DISTANCE)) {
      throw new Error("HIGH_VALUE_RING_GEOMETRY_CONFLICT");
    }
    points.push(point);
  }
  return points;
}

function assignCitadels(addedSystems: SystemRow[], addedPlanets: Array<typeof planets.$inferInsert>) {
  const citadelCount = Math.round(addedPlanets.length * HIGH_VALUE_RING_CITADEL_BPS / 10_000);
  const ranked = [...addedPlanets].sort((a, b) =>
    createHash("sha256").update(`high-value-citadel:${a.id}`).digest("hex")
      .localeCompare(createHash("sha256").update(`high-value-citadel:${b.id}`).digest("hex"))
  );
  const counts = new Map(addedSystems.map(system => [system.id, 0]));
  const targets: typeof addedPlanets = [];
  for (const planet of ranked) {
    if (targets.length >= citadelCount) break;
    const count = counts.get(planet.systemId) ?? 0;
    if (count >= 2) continue;
    counts.set(planet.systemId, count + 1);
    targets.push(planet);
  }
  if (targets.length !== citadelCount) throw new Error("HIGH_VALUE_RING_CITADEL_CAPACITY_EXCEEDED");
  const colors = ["red", "blue", "yellow"] as const;
  targets.forEach((planet, index) => {
    planet.planetType = "citadel";
    planet.speciesBonusSpecies = "all";
    planet.speciesBonusValue = 0.1;
    planet.citadelType = colors[index % colors.length]!;
  });
  return citadelCount;
}

export function planHighValueRing(
  metadata: typeof sectorMetadata.$inferSelect,
  oldSystems: SystemRow[],
  oldPlanets: PlanetRow[]
) {
  const markers = metadata.contentVersion.split("+");
  if (!markers.includes(REQUIRED_MAIN_VERSION) || !markers.includes(REQUIRED_VOID_VERSION)) {
    throw new Error("HIGH_VALUE_RING_REQUIRES_LIVE_720_MAP_AND_VOID_FORTRESS");
  }
  if (oldSystems.filter(system => system.mapRegion === "main").length !== 720
    || oldSystems.filter(system => system.mapRegion === "voidFortress").length !== 7
    || oldSystems.some(system => system.id.startsWith("high-value-ring-v1-"))) {
    throw new Error("HIGH_VALUE_RING_REQUIRES_INTACT_SOURCE_WORLD");
  }
  const names = chooseNames(oldSystems);
  const generated = generateSectorStaticFields({
    ...sectorConfig,
    seed: `${metadata.seed}:high-value-ring-v1`,
    contentVersion: HIGH_VALUE_RING_VERSION,
    publicSystemCount: HIGH_VALUE_RING_SYSTEMS,
    publicSystemNames: names,
    publicPlanetCountWeights: [0, 0, 0, 1, 1, 1, 1, 1],
    citadels: { red: 0, blue: 0, yellow: 0 }
  }).systems.filter(system => system.kind === "public");
  const positions = highValueRingPositions(oldSystems);
  const addedSystems: SystemRow[] = [];
  const addedPlanets: Array<typeof planets.$inferInsert> = [];

  generated.forEach((system, index) => {
    const id = `high-value-ring-v1-${String(index + 1).padStart(3, "0")}`;
    const position = positions[index]!;
    addedSystems.push({ id, name: system.name, kind: "public", mapRegion: "main", ...position });
    system.planets.forEach((planet, orbit) => {
      const planetId = `${id}-planet-${orbit + 1}`;
      const slots = 9 + (Number.parseInt(createHash("sha256").update(`high-value-slots:${planetId}`).digest("hex").slice(0, 8), 16) % 4);
      addedPlanets.push({
        id: planetId, systemId: id, name: `${system.name}${orbit + 1}`,
        ownerId: null, ownerAcquiredAt: null,
        planetType: planet.planetType, speciesBonusSpecies: planet.speciesBonus.species,
        speciesBonusValue: planet.speciesBonus.value, slots, efficiency: planet.efficiency,
        abundanceMetal: planet.abundance.metal, abundanceGas: planet.abundance.gas,
        abundanceCrystal: planet.abundance.crystal, citadelType: null
      });
    });
  });
  const addedCitadels = assignCitadels(addedSystems, addedPlanets);
  const economyRuleVersion = NEW_MAP_ECONOMY_RULE_VERSION;
  const planHash = createHash("sha256").update(stableJson({
    metadata, oldSystems, oldPlanets, economyRuleVersion, addedSystems, addedPlanets
  })).digest("hex");
  return {
    planHash, economyRuleVersion, addedSystems, addedPlanets, addedCitadels,
    totalSystems: oldSystems.length + addedSystems.length,
    mainSystems: oldSystems.filter(system => system.mapRegion === "main").length + addedSystems.length,
    voidFortressSystems: oldSystems.filter(system => system.mapRegion === "voidFortress").length,
    totalPlanets: oldPlanets.length + addedPlanets.length,
    minimumOldMapDistance: Math.min(...addedSystems.flatMap(added => oldSystems.map(old => distance(added, old)))),
    minimumInternalDistance: Math.min(...addedSystems.flatMap((added, index) =>
      addedSystems.slice(0, index).map(old => distance(added, old))
    )),
    slotsMinimum: Math.min(...addedPlanets.map(planet => planet.slots)),
    slotsMaximum: Math.max(...addedPlanets.map(planet => planet.slots)),
    citadelBasisPoints: Math.round(addedCitadels * 10_000 / addedPlanets.length)
  };
}

export async function addHighValueRing(
  db: Database,
  options: { apply?: boolean; expectedPlanHash?: string } = {}
) {
  return db.orm.transaction(async tx => {
    await tx.execute(sql`set local lock_timeout = '5s'`);
    if (options.apply) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gofa:playtest-registration-placement'))`);
    const [metadata] = options.apply
      ? await tx.select().from(sectorMetadata).where(eq(sectorMetadata.id, "active")).for("update")
      : await tx.select().from(sectorMetadata).where(eq(sectorMetadata.id, "active"));
    if (!metadata) throw new Error("SECTOR_NOT_READY");
    if (metadata.contentVersion.split("+").includes(HIGH_VALUE_RING_VERSION)) {
      const rows = await tx.select({ id: systems.id }).from(systems).where(sql`${systems.id} like 'high-value-ring-v1-%'`);
      if (rows.length !== HIGH_VALUE_RING_SYSTEMS) throw new Error("HIGH_VALUE_RING_VERSION_COUNT_MISMATCH");
      const allRows = await tx.select({ id: systems.id }).from(systems);
      return { status: "already-applied" as const, totalSystems: allRows.length, addedSystems: 0, planHash: null };
    }
    const oldSystems = await tx.select().from(systems).orderBy(asc(systems.id));
    const oldPlanets = await tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id));
    const plan = planHighValueRing(metadata, oldSystems, oldPlanets);
    const economyRuleVersion = plan.economyRuleVersion;
    if (options.apply) {
      if (options.expectedPlanHash !== plan.planHash) throw new Error("PLAN_CHANGED: run --dry-run and review again");
      await tx.insert(systems).values(plan.addedSystems);
      await tx.insert(planets).values(plan.addedPlanets);
      const capacity = calculateStoredPlanetCapacity([], {}, 1_000_000, plan.economyRuleVersion);
      const now = new Date();
      await tx.insert(planetEconomies).values(plan.addedPlanets.map(planet => {
        const rates = calculateStoredPlanetRates({
          planet: planet as PlanetRow, ownerSpecies: null, structures: [], ruleVersion: plan.economyRuleVersion
        });
        return {
          planetId: planet.id, ownerId: null, economyRuleVersion,
          inventoryMetal: STARTING_PLANET_RESOURCE_AMOUNT,
          inventoryGas: STARTING_PLANET_RESOURCE_AMOUNT,
          inventoryCrystal: STARTING_PLANET_RESOURCE_AMOUNT,
          capacityMetal: capacity.metal, capacityGas: capacity.gas, capacityCrystal: capacity.crystal,
          perHourMetal: rates.metal, perHourGas: rates.gas, perHourCrystal: rates.crystal,
          lastAccruedAt: now
        };
      }));
      await tx.update(sectorMetadata).set({
        contentVersion: sql`${sectorMetadata.contentVersion} || ${`+${HIGH_VALUE_RING_VERSION}`}`
      }).where(eq(sectorMetadata.id, "active"));
    }
    return { status: options.apply ? "applied" as const : "planned" as const, ...plan };
  }, { isolationLevel: "repeatable read" });
}

async function main() {
  const [mode, expectedPlanHash] = process.argv.slice(2);
  if ((mode !== "--dry-run" && mode !== "--apply")
    || (mode === "--apply" && !/^[a-f0-9]{64}$/.test(expectedPlanHash ?? ""))
    || (mode === "--dry-run" && expectedPlanHash)) {
    throw new Error("Usage: tsx src/add-high-value-ring.ts --dry-run | --apply <reviewed-plan-hash>");
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const db = createDatabase(process.env.DATABASE_URL);
  try {
    const result = await addHighValueRing(db, { apply: mode === "--apply", expectedPlanHash });
    const output = result.status === "planned" ? {
      status: result.status,
      planHash: result.planHash,
      economyRuleVersion: result.economyRuleVersion,
      addedSystemCount: result.addedSystems.length,
      addedPlanetCount: result.addedPlanets.length,
      addedCitadelCount: result.addedCitadels,
      totalSystems: result.totalSystems,
      mainSystems: result.mainSystems,
      voidFortressSystems: result.voidFortressSystems,
      totalPlanets: result.totalPlanets,
      minimumOldMapDistance: result.minimumOldMapDistance,
      minimumInternalDistance: result.minimumInternalDistance,
      slotsMinimum: result.slotsMinimum,
      slotsMaximum: result.slotsMaximum,
      citadelBasisPoints: result.citadelBasisPoints
    } : result;
    console.log(JSON.stringify(output, null, 2));
  } finally { await db.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
