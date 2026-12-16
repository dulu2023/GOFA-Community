import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SHORT_STAR_NAMES, sectorConfig } from "@gofa/content";
import { StarSystemSchema, stableJson } from "@gofa/contracts";
import { generateSectorStaticFields } from "@gofa/domain";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { createDatabase, type Database } from "./db.js";
import {
  calculateStoredPlanetCapacity, calculateStoredPlanetRates, STARTING_PLANET_RESOURCE_AMOUNT
} from "./planet-economy.js";
import { planetEconomies, planets, sectorMetadata, systems } from "./schema.js";

export const PROSPEROUS_RING_VERSION = "prosperous-ring-192-v1";
export const PROSPEROUS_RING_PREFIX = "prosperous-ring-v1-";
export const PROSPEROUS_RING_SYSTEMS = 192;
const RADIUS = 5_000;
const RADIAL_JITTER = 40;
const MINIMUM_SEPARATION = 130;
const ECONOMY_VERSION = "slice-economy-3" as const;
const REQUIRED_MARKERS = [
  "live-galaxy-720-filled-circle-v1", "void-fortress-2",
  "high-value-ring-96-v1", "high-value-transition-belt-749-v1"
];
type SystemRow = typeof systems.$inferSelect;
type PlanetRow = typeof planets.$inferSelect;
type Metadata = typeof sectorMetadata.$inferSelect;
type Point = Pick<SystemRow, "x" | "y">;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const roll = (id: string, field: string, count: number) =>
  Number.parseInt(hash(`${PROSPEROUS_RING_VERSION}:${id}:${field}`).slice(0, 8), 16) % count;

function chooseNames(existing: readonly SystemRow[]): string[] {
  const used = new Set(existing.map(system => system.name.toLowerCase()));
  const names: string[] = [];
  for (const suffix of ["", ..."BCDEFGHIJKLMNOPQRSTUVWXYZ"]) {
    for (const base of SHORT_STAR_NAMES) {
      const name = `${base}${suffix}`;
      if (name.length > 8 || used.has(name.toLowerCase())) continue;
      used.add(name.toLowerCase());
      names.push(name);
      if (names.length === PROSPEROUS_RING_SYSTEMS) return names;
    }
  }
  throw new Error("PROSPEROUS_RING_NAME_CATALOG_EXHAUSTED");
}

function positions(existing: readonly SystemRow[]): Point[] {
  const mainOuterRadius = Math.max(...existing.filter(s => s.mapRegion === "main").map(s => Math.hypot(s.x, s.y)));
  const voidInnerRadius = Math.min(...existing.filter(s => s.mapRegion === "voidFortress").map(s => Math.hypot(s.x, s.y)));
  if (RADIUS - RADIAL_JITTER - mainOuterRadius < 300 || voidInnerRadius - RADIUS - RADIAL_JITTER < 500) {
    throw new Error("PROSPEROUS_RING_RADIAL_GAP_CONFLICT");
  }
  const added: Point[] = [];
  for (let index = 0; index < PROSPEROUS_RING_SYSTEMS; index += 1) {
    const angle = index * Math.PI * 2 / PROSPEROUS_RING_SYSTEMS;
    const radius = RADIUS + (index % 5 - 2) * RADIAL_JITTER / 2;
    const point = { x: Math.round(Math.cos(angle) * radius * 1_000) / 1_000,
      y: Math.round(Math.sin(angle) * radius * 1_000) / 1_000 };
    if ([...existing, ...added].some(old => distance(point, old) < MINIMUM_SEPARATION)) {
      throw new Error("PROSPEROUS_RING_GEOMETRY_CONFLICT");
    }
    added.push(point);
  }
  return added;
}

function validateSystems(addedSystems: readonly SystemRow[], addedPlanets: readonly PlanetRow[]): void {
  for (const system of addedSystems) {
    const systemPlanets = addedPlanets.filter(planet => planet.systemId === system.id);
    if (systemPlanets.length < 6 || systemPlanets.length > 8) throw new Error("PROSPEROUS_RING_PLANET_COUNT_INVALID");
    StarSystemSchema.parse({ ...system, planets: systemPlanets.map(planet => ({
      ...planet, speciesBonus: { species: planet.speciesBonusSpecies, value: planet.speciesBonusValue },
      abundance: { metal: planet.abundanceMetal, gas: planet.abundanceGas, crystal: planet.abundanceCrystal }
    })) });
  }
}

export function planProsperousRing(metadata: Metadata, oldSystems: SystemRow[], oldPlanets: PlanetRow[]) {
  const markers = metadata.contentVersion.split("+");
  if (!REQUIRED_MARKERS.every(marker => markers.includes(marker)) || markers.includes(PROSPEROUS_RING_VERSION)
    || oldSystems.filter(s => s.mapRegion === "main").length !== 1_565
    || oldSystems.filter(s => s.mapRegion === "voidFortress").length !== 7
    || oldSystems.some(s => s.id.startsWith(PROSPEROUS_RING_PREFIX))
    || oldPlanets.some(p => p.id.startsWith(PROSPEROUS_RING_PREFIX))) {
    throw new Error("PROSPEROUS_RING_REQUIRES_INTACT_1565_MAIN_WORLD");
  }
  const generated = generateSectorStaticFields({
    ...sectorConfig, seed: `${metadata.seed}:${PROSPEROUS_RING_VERSION}`, contentVersion: PROSPEROUS_RING_VERSION,
    publicSystemCount: PROSPEROUS_RING_SYSTEMS, publicSystemNames: chooseNames(oldSystems),
    publicPlanetCountWeights: [0, 0, 0, 0, 0, 1, 1, 1], citadels: { red: 0, blue: 0, yellow: 0 }
  }).systems.filter(s => s.kind === "public");
  const points = positions(oldSystems);
  const addedSystems: SystemRow[] = [];
  const addedPlanets: PlanetRow[] = [];
  generated.forEach((system, index) => {
    const id = `${PROSPEROUS_RING_PREFIX}${String(index + 1).padStart(3, "0")}`;
    addedSystems.push({ id, name: system.name, kind: "public", mapRegion: "main", ...points[index]! });
    system.planets.forEach((planet, orbit) => {
      const planetId = `${id}-planet-${orbit + 1}`;
      addedPlanets.push({
        id: planetId, systemId: id, name: `${system.name}${orbit + 1}`, ownerId: null, ownerAcquiredAt: null,
        planetType: planet.planetType, speciesBonusSpecies: planet.speciesBonus.species,
        speciesBonusValue: planet.speciesBonus.value, citadelType: null,
        slots: 10 + roll(planetId, "slots", 3), efficiency: 7 + roll(planetId, "efficiency", 4),
        abundanceMetal: 3.5 + roll(planetId, "metal", 4) / 2,
        abundanceGas: 3.5 + roll(planetId, "gas", 4) / 2,
        abundanceCrystal: 3.5 + roll(planetId, "crystal", 4) / 2
      });
    });
  });
  const targetCitadels = Math.round(addedPlanets.length / 4);
  const ranked = [...addedPlanets].sort((a, b) => hash(`citadel:${a.id}`).localeCompare(hash(`citadel:${b.id}`)));
  const counts = new Map<string, number>();
  const selected: PlanetRow[] = [];
  // At least one, at most two citadels per system; distribute the remaining quarter globally.
  for (const planet of ranked) {
    if (counts.has(planet.systemId)) continue;
    counts.set(planet.systemId, 1);
    selected.push(planet);
  }
  for (const planet of ranked) {
    if (selected.length === targetCitadels) break;
    if (selected.includes(planet) || counts.get(planet.systemId)! >= 2) continue;
    counts.set(planet.systemId, counts.get(planet.systemId)! + 1);
    selected.push(planet);
  }
  if (selected.length !== targetCitadels) throw new Error("PROSPEROUS_RING_CITADEL_CAPACITY_EXCEEDED");
  selected.forEach((planet, index) => {
    planet.planetType = "citadel"; planet.speciesBonusSpecies = "all"; planet.speciesBonusValue = 0.1;
    planet.citadelType = (["red", "blue", "yellow"] as const)[index % 3]!;
  });
  validateSystems(addedSystems, addedPlanets);
  // Ownership and acquisition dates are live state and do not affect this additive plan.
  const source = { metadata, systems: oldSystems,
    planets: oldPlanets.map(({ ownerId: _owner, ownerAcquiredAt: _at, ...staticFields }) => staticFields) };
  const planHash = hash(stableJson({ source, economyRuleVersion: ECONOMY_VERSION, addedSystems, addedPlanets }));
  const average = (field: (planet: PlanetRow) => number) => addedPlanets.reduce((sum, p) => sum + field(p), 0) / addedPlanets.length;
  return { addedSystems, addedPlanets, summary: {
    planHash, economyRuleVersion: ECONOMY_VERSION,
    addedSystemCount: addedSystems.length, addedPlanetCount: addedPlanets.length, addedCitadelCount: selected.length,
    totalSystemCount: oldSystems.length + addedSystems.length, totalPlanetCount: oldPlanets.length + addedPlanets.length,
    planetsPerSystem: { minimum: 6, maximum: 8 }, slots: { minimum: 10, maximum: 12, average: average(p => p.slots) },
    efficiency: { minimum: 7, maximum: 10, average: average(p => p.efficiency) },
    abundance: { minimum: 3.5, maximum: 5, metalAverage: average(p => p.abundanceMetal),
      gasAverage: average(p => p.abundanceGas), crystalAverage: average(p => p.abundanceCrystal) },
    radius: { minimum: RADIUS - RADIAL_JITTER, maximum: RADIUS + RADIAL_JITTER },
    minimumExistingDistance: Math.min(...addedSystems.map(s => Math.min(...oldSystems.map(old => distance(s, old))))),
    minimumVoidDistance: Math.min(...addedSystems.map(s => Math.min(...oldSystems.filter(old => old.mapRegion === "voidFortress").map(old => distance(s, old))))),
    minimumNewDistance: Math.min(...addedSystems.slice(1).map((s, i) => Math.min(...addedSystems.slice(0, i + 1).map(old => distance(s, old)))))
  } };
}

export async function addProsperousRing(db: Database, options: { apply?: boolean; expectedPlanHash?: string } = {}) {
  return db.orm.transaction(async tx => {
    await tx.execute(sql`set local lock_timeout = '5s'`);
    await tx.execute(sql`set local statement_timeout = '30s'`);
    if (options.apply) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gofa:playtest-registration-placement'))`);
    const query = tx.select().from(sectorMetadata).where(eq(sectorMetadata.id, "active"));
    const [metadata] = options.apply ? await query.for("update") : await query;
    if (!metadata) throw new Error("SECTOR_NOT_READY");
    const oldSystems = await tx.select().from(systems).orderBy(asc(systems.id));
    const oldPlanets = await tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id));
    if (metadata.contentVersion.split("+").includes(PROSPEROUS_RING_VERSION)) {
      const addedSystems = oldSystems.filter(s => s.id.startsWith(PROSPEROUS_RING_PREFIX));
      const addedPlanets = oldPlanets.filter(p => p.systemId.startsWith(PROSPEROUS_RING_PREFIX));
      if (addedSystems.length !== PROSPEROUS_RING_SYSTEMS) throw new Error("PROSPEROUS_RING_VERSION_COUNT_MISMATCH");
      validateSystems(addedSystems, addedPlanets);
      const economies = await tx.select({ id: planetEconomies.planetId }).from(planetEconomies)
        .where(inArray(planetEconomies.planetId, addedPlanets.map(p => p.id)));
      if (economies.length !== addedPlanets.length) throw new Error("PROSPEROUS_RING_ECONOMY_COUNT_MISMATCH");
      return { status: "already-applied" as const, addedSystemCount: 0, addedPlanetCount: 0 };
    }
    const plan = planProsperousRing(metadata, oldSystems, oldPlanets);
    if (options.apply) {
      if (options.expectedPlanHash !== plan.summary.planHash) throw new Error("PLAN_CHANGED: run --dry-run and review again");
      await tx.insert(systems).values(plan.addedSystems);
      await tx.insert(planets).values(plan.addedPlanets);
      const capacity = calculateStoredPlanetCapacity([], {}, 1_000_000, ECONOMY_VERSION);
      const now = new Date();
      await tx.insert(planetEconomies).values(plan.addedPlanets.map(planet => {
        const rates = calculateStoredPlanetRates({ planet, ownerSpecies: null, structures: [], ruleVersion: ECONOMY_VERSION });
        return { planetId: planet.id, ownerId: null, economyRuleVersion: ECONOMY_VERSION,
          inventoryMetal: STARTING_PLANET_RESOURCE_AMOUNT, inventoryGas: STARTING_PLANET_RESOURCE_AMOUNT,
          inventoryCrystal: STARTING_PLANET_RESOURCE_AMOUNT, capacityMetal: capacity.metal,
          capacityGas: capacity.gas, capacityCrystal: capacity.crystal,
          perHourMetal: rates.metal, perHourGas: rates.gas, perHourCrystal: rates.crystal, lastAccruedAt: now };
      }));
      await tx.update(sectorMetadata).set({ contentVersion: `${metadata.contentVersion}+${PROSPEROUS_RING_VERSION}` })
        .where(eq(sectorMetadata.id, "active"));
    }
    return { status: options.apply ? "applied" as const : "planned" as const, ...plan.summary };
  }, { isolationLevel: "repeatable read", accessMode: options.apply ? "read write" : "read only" });
}

async function main() {
  const [mode, expectedPlanHash, ...extra] = process.argv.slice(2);
  if (extra.length || (mode !== "--dry-run" && mode !== "--apply")
    || (mode === "--apply" && !/^[a-f0-9]{64}$/.test(expectedPlanHash ?? ""))
    || (mode === "--dry-run" && expectedPlanHash)) {
    throw new Error("Usage: tsx src/add-prosperous-ring.ts --dry-run | --apply <reviewed-plan-hash>");
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const db = createDatabase(process.env.DATABASE_URL);
  try { console.log(JSON.stringify(await addProsperousRing(db, { apply: mode === "--apply", expectedPlanHash }), null, 2)); }
  finally { await db.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
