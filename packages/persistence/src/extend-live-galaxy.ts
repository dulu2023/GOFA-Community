import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { SHORT_STAR_NAMES, sectorConfig } from "@gofa/content";
import { createRandom, generateSectorStaticFields } from "@gofa/domain";
import { stableJson } from "@gofa/contracts";
import { asc, eq, sql } from "drizzle-orm";
import { createDatabase, type Database } from "./db.js";
import {
  calculateStoredPlanetCapacity, calculateStoredPlanetRates, configuredPlanetEconomyRuleVersion,
  STARTING_PLANET_RESOURCE_AMOUNT
} from "./planet-economy.js";
import { planetEconomies, planets, sectorMetadata, systems } from "./schema.js";

/** Additive map publication after live-galaxy-300-v1. Existing coordinates never move. */
export const CIRCULAR_GALAXY_VERSION = "live-galaxy-360-circular-v1";
export const CIRCULAR_TARGET_SYSTEMS = 360;
const SOURCE_GALAXY_VERSION = "live-galaxy-citadels-eighth-v1-species-bonus-v2";
const MIN_NEW_SYSTEM_DISTANCE = 130;
const OUTER_RADIUS_MIN = 2_500;
const OUTER_RADIUS_MAX = 3_150;

type SystemRow = typeof systems.$inferSelect;
type PlanetRow = typeof planets.$inferSelect;
type Rename = { id: string; from: string; to: string };

function chooseNames(oldSystems: readonly SystemRow[], count: number): string[] {
  const used = new Set(oldSystems.map(system => system.name));
  const names = SHORT_STAR_NAMES.filter(name => !used.has(name));
  if (names.length < count) throw new Error("SHORT_NAME_CATALOG_EXHAUSTED");
  return names.slice(0, count);
}

/** Deterministic outer ring that rounds the existing rectangular 300-system map. */
export function circularPositions(seed: string, existing: readonly Pick<SystemRow, "x" | "y">[], count: number) {
  const random = createRandom(`${seed}:circular-layout-v1`);
  const positions = existing.map(({ x, y }) => ({ x, y }));
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const added: Array<{ x: number; y: number }> = [];
  for (let index = 0; index < count; index += 1) {
    let position: { x: number; y: number } | undefined;
    for (let attempt = 0; attempt < 10_000; attempt += 1) {
      const angle = index * goldenAngle + (random.next() - 0.5) * 0.22 + attempt * 0.0007;
      const radius = OUTER_RADIUS_MIN + random.next() * (OUTER_RADIUS_MAX - OUTER_RADIUS_MIN);
      const candidate = { x: Math.round(Math.cos(angle) * radius), y: Math.round(Math.sin(angle) * radius) };
      if (positions.every(point => Math.hypot(point.x - candidate.x, point.y - candidate.y) >= MIN_NEW_SYSTEM_DISTANCE)) {
        position = candidate;
        break;
      }
    }
    if (!position) throw new Error("CIRCULAR_LAYOUT_EXHAUSTED");
    positions.push(position);
    added.push(position);
  }
  return added;
}

function planCircularExtension(metadata: typeof sectorMetadata.$inferSelect, oldSystems: SystemRow[], oldPlanets: PlanetRow[]) {
  if (metadata.contentVersion !== SOURCE_GALAXY_VERSION) {
    throw new Error(`CIRCULAR_EXTENSION_REQUIRES_${SOURCE_GALAXY_VERSION}`);
  }
  if (oldSystems.length !== 300 || oldSystems.some(system => system.id.startsWith("expansion-v2-"))) {
    throw new Error("CIRCULAR_EXTENSION_REQUIRES_INTACT_300_SYSTEM_WORLD");
  }
  const count = CIRCULAR_TARGET_SYSTEMS - oldSystems.length;
  const names = chooseNames(oldSystems, count);
  const generated = generateSectorStaticFields({
    ...sectorConfig, seed: `${metadata.seed}:circular-v1`, contentVersion: CIRCULAR_GALAXY_VERSION,
    publicSystemCount: count, publicSystemNames: names,
    publicPlanetCountWeights: [0, 0, 0, 1, 1, 1, 1, 1], citadels: { red: 0, blue: 0, yellow: 0 }
  }).systems.filter(system => system.kind === "public");
  const positions = circularPositions(metadata.seed, oldSystems, count);
  const addedSystems: SystemRow[] = [];
  const addedPlanets: PlanetRow[] = [];
  generated.forEach((system, index) => {
    const id = `expansion-v2-${String(index + 1).padStart(3, "0")}`;
    const position = positions[index]!;
    addedSystems.push({ id, name: system.name, kind: "public", mapRegion: "main", x: position.x, y: position.y });
    system.planets.forEach((planet, orbit) => addedPlanets.push({
      id: `${id}-planet-${orbit + 1}`, systemId: id, name: `${system.name}${orbit + 1}`,
      ownerId: null, ownerAcquiredAt: null, planetType: planet.planetType,
      speciesBonusSpecies: planet.speciesBonus.species, speciesBonusValue: planet.speciesBonus.value,
      slots: planet.slots, efficiency: planet.efficiency,
      abundanceMetal: planet.abundance.metal, abundanceGas: planet.abundance.gas,
      abundanceCrystal: planet.abundance.crystal, citadelType: null
    }));
  });
  // Preserve the existing 1/8 citadel proportion instead of concentrating new
  // fortresses in the first systems. One fortress maximum per new system.
  const oldCitadels = oldPlanets.filter(planet => planet.citadelType !== null).length;
  const targetCitadels = Math.round((oldCitadels / Math.max(1, oldPlanets.length)) * (oldPlanets.length + addedPlanets.length));
  const addCitadels = Math.max(0, Math.min(addedSystems.length, targetCitadels - oldCitadels));
  for (let index = 0; index < addCitadels; index += 1) {
    const systemIndex = Math.floor(index * addedSystems.length / addCitadels);
    const system = addedSystems[systemIndex]!;
    const planet = addedPlanets.find(candidate => candidate.systemId === system.id)!;
    const type = (["red", "blue", "yellow"] as const)[index % 3]!;
    planet.planetType = "citadel";
    planet.speciesBonusSpecies = "all";
    planet.speciesBonusValue = 0.1;
    planet.citadelType = type;
  }
  const economyRuleVersion = configuredPlanetEconomyRuleVersion();
  const source = { metadata, systems: oldSystems,
    planets: oldPlanets.map(({ownerId: _owner, ownerAcquiredAt: _acquired, ...staticFields}) => staticFields) };
  const planHash = createHash("sha256").update(stableJson({ source, economyRuleVersion, addedSystems, addedPlanets })).digest("hex");
  return {
    planHash, economyRuleVersion, addedSystems, addedPlanets,
    totalSystems: oldSystems.length + addedSystems.length, totalPlanets: oldPlanets.length + addedPlanets.length,
    addedCitadels: addCitadels, systemRenames: [] as Rename[], planetRenames: [] as Rename[]
  };
}

export async function extendLiveGalaxy(db: Database, options: { apply?: boolean; expectedPlanHash?: string } = {}) {
  return db.orm.transaction(async tx => {
    await tx.execute(sql`set local lock_timeout = '5s'`);
    if (options.apply) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gofa:playtest-registration-placement'))`);
    const [metadata] = options.apply
      ? await tx.select().from(sectorMetadata).where(eq(sectorMetadata.id, "active")).for("update")
      : await tx.select().from(sectorMetadata).where(eq(sectorMetadata.id, "active"));
    if (!metadata) throw new Error("SECTOR_NOT_READY");
    if (metadata.contentVersion === CIRCULAR_GALAXY_VERSION) {
      const rows = await tx.select({ id: systems.id }).from(systems);
      if (rows.length !== CIRCULAR_TARGET_SYSTEMS) throw new Error("CIRCULAR_WORLD_COUNT_MISMATCH");
      return { status: "already-applied" as const, totalSystems: rows.length, addedSystems: 0, addedPlanets: 0, planHash: null };
    }
    const oldSystems = options.apply
      ? await tx.select().from(systems).orderBy(asc(systems.id)).for("no key update")
      : await tx.select().from(systems).orderBy(asc(systems.id));
    const oldPlanets = options.apply
      ? await tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id)).for("update")
      : await tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id));
    const plan = planCircularExtension(metadata, oldSystems, oldPlanets);
    if (options.apply) {
      if (options.expectedPlanHash !== plan.planHash) throw new Error("PLAN_CHANGED: run --dry-run and review again");
      await tx.insert(systems).values(plan.addedSystems);
      await tx.insert(planets).values(plan.addedPlanets);
      const capacity = calculateStoredPlanetCapacity([], {}, 1_000_000, plan.economyRuleVersion);
      const now = new Date();
      await tx.insert(planetEconomies).values(plan.addedPlanets.map(planet => {
        const rates = calculateStoredPlanetRates({ planet, ownerSpecies: null, structures: [], ruleVersion: plan.economyRuleVersion });
        return {
          planetId: planet.id, ownerId: null, economyRuleVersion: plan.economyRuleVersion,
          inventoryMetal: STARTING_PLANET_RESOURCE_AMOUNT, inventoryGas: STARTING_PLANET_RESOURCE_AMOUNT,
          inventoryCrystal: STARTING_PLANET_RESOURCE_AMOUNT,
          capacityMetal: capacity.metal, capacityGas: capacity.gas, capacityCrystal: capacity.crystal,
          perHourMetal: rates.metal, perHourGas: rates.gas, perHourCrystal: rates.crystal, lastAccruedAt: now
        };
      }));
      await tx.update(sectorMetadata).set({ contentVersion: CIRCULAR_GALAXY_VERSION }).where(eq(sectorMetadata.id, "active"));
    }
    return { status: options.apply ? "applied" as const : "planned" as const, ...plan };
  }, { isolationLevel: "repeatable read" });
}

async function main() {
  const [mode, expectedPlanHash, ...extra] = process.argv.slice(2);
  if (extra.length || (mode !== "--dry-run" && mode !== "--apply")
    || (mode === "--apply" && !/^[a-f0-9]{64}$/.test(expectedPlanHash ?? ""))
    || (mode === "--dry-run" && expectedPlanHash)) throw new Error("Usage: extend-live-galaxy.ts --dry-run | --apply <reviewed-plan-hash>");
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const db = createDatabase(process.env.DATABASE_URL);
  try { console.log(JSON.stringify(await extendLiveGalaxy(db, { apply: mode === "--apply", expectedPlanHash }), null, 2)); }
  finally { await db.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error); process.exitCode = 1; });
