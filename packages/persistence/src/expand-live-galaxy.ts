import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SHORT_STAR_NAMES, sectorConfig } from "@gofa/content";
import { createRandom, generateSectorStaticFields, hashString } from "@gofa/domain";
import { stableJson } from "@gofa/contracts";
import { asc, eq, sql } from "drizzle-orm";
import { createDatabase, type Database } from "./db.js";
import {
  calculateStoredPlanetCapacity, calculateStoredPlanetRates, configuredPlanetEconomyRuleVersion, STARTING_PLANET_RESOURCE_AMOUNT
} from "./planet-economy.js";
import { planetEconomies, planets, sectorMetadata, systems } from "./schema.js";

export const EXPANDED_GALAXY_VERSION = "live-galaxy-300-v1";
const TARGET_SYSTEMS = 300;
const MIN_NEW_SYSTEM_DISTANCE = 130;
const existingNames: Readonly<Record<string, string>> = {
  home: "Sol", "system-1": "Vega", "system-2": "Sirius", "system-3": "Altair",
  "system-4": "Deneb", "system-5": "Rigel", "system-6": "Mizar", "system-7": "Alcor",
  "system-8": "Spica", "system-birth-a": "Antares", "system-birth-b": "Arcturus",
  "system-birth-c": "Pollux", "system-birth-d": "Capella"
};

type SystemRow = typeof systems.$inferSelect;
type PlanetRow = typeof planets.$inferSelect;
type Rename = { id: string; from: string; to: string };

function planExpansion(metadata: typeof sectorMetadata.$inferSelect, oldSystems: SystemRow[], oldPlanets: PlanetRow[]) {
  const economyRuleVersion = configuredPlanetEconomyRuleVersion();
  if (oldSystems.length >= TARGET_SYSTEMS) throw new Error("WORLD_ALREADY_AT_TARGET_OR_LARGER");
  if (oldSystems.some((row) => row.id.startsWith("expansion-v1-"))) throw new Error("PARTIAL_EXPANSION_REQUIRES_REVIEW");
  const used = new Set(Object.values(existingNames));
  const available = SHORT_STAR_NAMES.filter((name) => !used.has(name)).sort((a, b) =>
    a.length - b.length || hashString(`galaxy-name:${a}`) - hashString(`galaxy-name:${b}`) || a.localeCompare(b));
  const nextName = () => {
    const name = available.shift();
    if (!name) throw new Error("SHORT_NAME_CATALOG_EXHAUSTED");
    used.add(name);
    return name;
  };
  const renamedSystems = oldSystems.map((system) => ({
    ...system, name: existingNames[system.id] ?? nextName()
  }));
  const systemRenames: Rename[] = renamedSystems.filter((row, i) => row.name !== oldSystems[i]!.name)
    .map((row) => ({ id: row.id, from: oldSystems.find((old) => old.id === row.id)!.name, to: row.name }));
  const planetRenames: Rename[] = renamedSystems.flatMap((system) => oldPlanets
    .filter((planet) => planet.systemId === system.id)
    // Match the persisted ID ordering used by fleet travel and orbital scenes.
    .map((planet, index) => ({ id: planet.id, from: planet.name, to: `${system.name}${index + 1}` }))
    .filter((row) => row.from !== row.to));
  const count = TARGET_SYSTEMS - oldSystems.length;
  const generated = generateSectorStaticFields({
    ...sectorConfig, seed: `${metadata.seed}:expansion-v1`, contentVersion: EXPANDED_GALAXY_VERSION,
    publicSystemCount: count, publicSystemNames: Array.from({ length: count }, nextName),
    publicPlanetCountWeights: [0, 0, 0, 1, 1, 1, 1, 1], citadels: { red: 0, blue: 0, yellow: 0 }
  }).systems.filter((system) => system.kind === "public");
  const random = createRandom(`${metadata.seed}:expansion-layout-v1`);
  const positions = oldSystems.map(({ x, y }) => ({ x, y }));
  const addedSystems: SystemRow[] = [];
  const addedPlanets: PlanetRow[] = [];
  for (const [index, system] of generated.entries()) {
    let position: { x: number; y: number } | undefined;
    for (let attempt = 0; attempt < 50_000; attempt++) {
      const candidate = { x: random.integer(-2200, 2200), y: random.integer(-1500, 1500) };
      if (positions.every((point) => Math.hypot(point.x - candidate.x, point.y - candidate.y) >= MIN_NEW_SYSTEM_DISTANCE)) {
        position = candidate;
        break;
      }
    }
    if (!position) throw new Error("EXPANSION_LAYOUT_EXHAUSTED");
    positions.push(position);
    const id = `expansion-v1-${String(index + 1).padStart(3, "0")}`;
    addedSystems.push({ id, name: system.name, kind: "public", mapRegion: "main", ...position });
    for (const [orbit, planet] of system.planets.entries()) {
      // One citadel per sixteen new systems, cycling colors; never an entire fortress system.
      const citadelType = index % 16 === 14 && orbit === 0
        ? (["red", "blue", "yellow"] as const)[Math.floor(index / 16) % 3]!
        : null;
      addedPlanets.push({
        id: `${id}-planet-${orbit + 1}`, systemId: id, name: `${system.name}${orbit + 1}`,
        ownerId: null, ownerAcquiredAt: null, planetType: citadelType ? "citadel" : planet.planetType,
        speciesBonusSpecies: citadelType ? "all" : planet.speciesBonus.species,
        speciesBonusValue: citadelType ? 0.1 : planet.speciesBonus.value,
        slots: planet.slots, efficiency: planet.efficiency,
        abundanceMetal: planet.abundance.metal, abundanceGas: planet.abundance.gas,
        abundanceCrystal: planet.abundance.crystal, citadelType
      });
    }
  }
  const source = {
    metadata, systems: oldSystems,
    planets: oldPlanets.map(({ ownerId: _owner, ownerAcquiredAt: _acquired, ...staticFields }) => staticFields)
  };
  const planHash = createHash("sha256").update(stableJson({ source, economyRuleVersion, addedSystems, addedPlanets, systemRenames, planetRenames })).digest("hex");
  return { planHash, economyRuleVersion, addedSystems, addedPlanets, systemRenames, planetRenames };
}

export async function expandLiveGalaxy(db: Database, options: { apply?: boolean; expectedPlanHash?: string } = {}) {
  return db.orm.transaction(async (tx) => {
    await tx.execute(sql`set local lock_timeout = '5s'`);
    if (options.apply) {
      // Same placement lock as registration; never allocate a birth world mid-publication.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gofa:playtest-registration-placement'))`);
    }
    const metadataQuery = tx.select().from(sectorMetadata).where(eq(sectorMetadata.id, "active"));
    const [metadata] = options.apply ? await metadataQuery.for("update") : await metadataQuery;
    if (!metadata) throw new Error("SECTOR_NOT_READY");
    if (metadata.contentVersion === EXPANDED_GALAXY_VERSION) {
      const rows = await tx.select({ id: systems.id }).from(systems);
      if (rows.length !== TARGET_SYSTEMS) throw new Error("EXPANDED_WORLD_COUNT_MISMATCH");
      return { status: "already-applied" as const, totalSystems: rows.length, addedSystems: 0, addedPlanets: 0, planHash: null, systemRenames: [], planetRenames: [] };
    }
    const systemQuery = tx.select().from(systems).orderBy(asc(systems.id));
    const planetQuery = tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id));
    // Renames must not block fleet FK KEY SHARE locks; follow settlement's planet lock order.
    const oldSystems = options.apply ? await systemQuery.for("no key update") : await systemQuery;
    const oldPlanets = options.apply ? await planetQuery.for("update") : await planetQuery;
    const plan = planExpansion(metadata, oldSystems, oldPlanets);
    if (options.apply) {
      if (options.expectedPlanHash !== plan.planHash) throw new Error("PLAN_CHANGED: run --dry-run and review again");
      for (const row of plan.systemRenames) {
        await tx.update(systems).set({ name: row.to }).where(eq(systems.id, row.id));
      }
      for (const row of plan.planetRenames) {
        await tx.update(planets).set({ name: row.to }).where(eq(planets.id, row.id));
      }
      await tx.insert(systems).values(plan.addedSystems);
      await tx.insert(planets).values(plan.addedPlanets);
      const ruleVersion = plan.economyRuleVersion;
      const capacity = calculateStoredPlanetCapacity([], {}, 1_000_000, ruleVersion);
      const now = new Date();
      await tx.insert(planetEconomies).values(plan.addedPlanets.map((planet) => {
        const rates = calculateStoredPlanetRates({ planet, ownerSpecies: null, structures: [], ruleVersion });
        return {
          planetId: planet.id, ownerId: null, economyRuleVersion: ruleVersion,
          inventoryMetal: STARTING_PLANET_RESOURCE_AMOUNT, inventoryGas: STARTING_PLANET_RESOURCE_AMOUNT, inventoryCrystal: STARTING_PLANET_RESOURCE_AMOUNT,
          capacityMetal: capacity.metal, capacityGas: capacity.gas, capacityCrystal: capacity.crystal,
          perHourMetal: rates.metal, perHourGas: rates.gas, perHourCrystal: rates.crystal, lastAccruedAt: now
        };
      }));
      await tx.update(sectorMetadata).set({ contentVersion: EXPANDED_GALAXY_VERSION }).where(eq(sectorMetadata.id, "active"));
    }
    return {
      status: options.apply ? "applied" as const : "planned" as const,
      planHash: plan.planHash, previousVersion: metadata.contentVersion, contentVersion: EXPANDED_GALAXY_VERSION,
      totalSystems: oldSystems.length + plan.addedSystems.length,
      totalPlanets: oldPlanets.length + plan.addedPlanets.length,
      addedSystems: plan.addedSystems.length, addedPlanets: plan.addedPlanets.length,
      economyRuleVersion: plan.economyRuleVersion,
      unownedCapacity: calculateStoredPlanetCapacity([], {}, 1_000_000, plan.economyRuleVersion),
      addedCitadels: plan.addedPlanets.filter((planet) => planet.citadelType !== null).length,
      systemRenames: plan.systemRenames, planetRenames: plan.planetRenames,
      newSystemNames: plan.addedSystems.map(({ id, name }) => ({ id, name }))
    };
  }, { isolationLevel: "repeatable read" });
}

async function main() {
  const [mode, expectedPlanHash, ...extra] = process.argv.slice(2);
  if (extra.length || (mode !== "--dry-run" && mode !== "--apply")
    || (mode === "--apply" && !/^[a-f0-9]{64}$/.test(expectedPlanHash ?? ""))
    || (mode === "--dry-run" && expectedPlanHash)) {
    throw new Error("Usage: expand-live-galaxy.ts --dry-run | --apply <reviewed-plan-hash>");
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const db = createDatabase(process.env.DATABASE_URL);
  try {
    console.log(JSON.stringify(await expandLiveGalaxy(db, { apply: mode === "--apply", expectedPlanHash }), null, 2));
  } finally {
    await db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
