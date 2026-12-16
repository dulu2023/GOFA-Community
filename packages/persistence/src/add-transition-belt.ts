import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { SHORT_STAR_NAMES, sectorConfig } from "@gofa/content";
import { createRandom, generateSectorStaticFields } from "@gofa/domain";
import { stableJson } from "@gofa/contracts";
import { asc, eq, sql } from "drizzle-orm";
import { createDatabase, type Database } from "./db.js";
import {
  calculateStoredPlanetCapacity, calculateStoredPlanetRates, STARTING_PLANET_RESOURCE_AMOUNT
} from "./planet-economy.js";
import { planetEconomies, planets, sectorMetadata, systems } from "./schema.js";

export const TRANSITION_BELT_VERSION = "high-value-transition-belt-749-v1";
// Keep offline expansion runs aligned with the economy version deployed in
// the live Server and Worker environments.
const NEW_MAP_ECONOMY_RULE_VERSION = "slice-economy-3" as const;
export const TRANSITION_BELT_SYSTEMS = 749;
const INNER_RADIUS = 3_150;
const OUTER_RADIUS = 4_475;
const POSITION_MIN_DISTANCE = 130;
const COVERAGE_LIMIT = 280;
const CONNECTION_DISTANCE = 350;
const MAIN_VERSION = "live-galaxy-720-filled-circle-v1";
const HIGH_VALUE_VERSION = "high-value-ring-96-v1";
const VOID_VERSION = "void-fortress-2";
type SystemRow = typeof systems.$inferSelect;
type PlanetRow = typeof planets.$inferSelect;
type Point = Pick<SystemRow, "x" | "y">;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function measureCoverage(points: readonly Point[]) {
  let maximumHole = 0;
  for (let y = -OUTER_RADIUS; y <= OUTER_RADIUS; y += 100) for (let x = -OUTER_RADIUS; x <= OUTER_RADIUS; x += 100) {
    const radius = Math.hypot(x, y);
    if (radius < INNER_RADIUS || radius > OUTER_RADIUS) continue;
    let nearestSquared = Number.POSITIVE_INFINITY;
    for (const point of points) nearestSquared = Math.min(nearestSquared, (x - point.x) ** 2 + (y - point.y) ** 2);
    maximumHole = Math.max(maximumHole, Math.sqrt(nearestSquared));
  }
  const indexed = points.map(point => ({ ...point }));
  const cell = CONNECTION_DISTANCE;
  const key = (x: number, y: number) => `${x}:${y}`;
  const grid = new Map<string, number[]>();
  indexed.forEach((point, index) => {
    const k = key(Math.floor(point.x / cell), Math.floor(point.y / cell));
    grid.set(k, [...(grid.get(k) ?? []), index]);
  });
  const visited = new Uint8Array(indexed.length);
  let components = 0;
  for (let start = 0; start < indexed.length; start += 1) {
    if (visited[start]) continue;
    components += 1;
    visited[start] = 1;
    const queue = [start];
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const point = indexed[queue[cursor]!]!;
      const gx = Math.floor(point.x / cell), gy = Math.floor(point.y / cell);
      for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) {
        for (const candidate of grid.get(key(gx + dx, gy + dy)) ?? []) {
          if (visited[candidate]) continue;
          if (distance(point, indexed[candidate]!) > CONNECTION_DISTANCE) continue;
          visited[candidate] = 1;
          queue.push(candidate);
        }
      }
    }
  }
  return { maximumHole: Math.round(maximumHole), components, connectionDistance: CONNECTION_DISTANCE };
}

function transitionPositions(existing: readonly Point[]) {
  const points: Point[] = [];
  const random = createRandom("gofa:transition-belt-layout-v1");
  // Deterministic area-uniform rejection sampling preserves the observed main-map
  // density while respecting the existing 130-unit minimum separation.
  for (let index = 0; index < TRANSITION_BELT_SYSTEMS; index += 1) {
    let point: Point | undefined;
    for (let attempt = 0; attempt < 100_000; attempt += 1) {
      const radius = Math.sqrt(INNER_RADIUS ** 2 + random.next() * (OUTER_RADIUS ** 2 - INNER_RADIUS ** 2));
      const angle = random.next() * Math.PI * 2;
      const candidate = { x: Math.round(Math.cos(angle) * radius * 1000) / 1000, y: Math.round(Math.sin(angle) * radius * 1000) / 1000 };
      if (existing.every(other => distance(candidate, other) >= POSITION_MIN_DISTANCE)
        && points.every(other => distance(candidate, other) >= POSITION_MIN_DISTANCE)) { point = candidate; break; }
    }
    if (!point) throw new Error("TRANSITION_BELT_LAYOUT_EXHAUSTED");
    points.push(point);
  }
  return points;
}

function chooseNames(existing: readonly SystemRow[]) {
  const used = new Set(existing.map(system => system.name.toLocaleLowerCase("en")));
  const names: string[] = [];
  for (const suffix of ["", ..."BCDEFGHIJKLMNOPQRSTUVWXYZ"]) for (const base of SHORT_STAR_NAMES) {
    const name = `${base}${suffix}`;
    if (name.length > 8 || used.has(name.toLocaleLowerCase("en"))) continue;
    used.add(name.toLocaleLowerCase("en")); names.push(name);
    if (names.length === TRANSITION_BELT_SYSTEMS) return names;
  }
  throw new Error("TRANSITION_BELT_NAME_CATALOG_EXHAUSTED");
}

export function planTransitionBelt(metadata: typeof sectorMetadata.$inferSelect, oldSystems: SystemRow[], oldPlanets: PlanetRow[]) {
  const markers = metadata.contentVersion.split("+");
  if (![MAIN_VERSION, HIGH_VALUE_VERSION, VOID_VERSION].every(marker => markers.includes(marker))) throw new Error("TRANSITION_BELT_REQUIRES_MAIN_HIGH_VALUE_AND_VOID_MAP");
  if (oldSystems.filter(system => system.mapRegion === "main").length !== 816
    || oldSystems.filter(system => system.mapRegion === "voidFortress").length !== 7
    || oldSystems.some(system => system.id.startsWith("transition-belt-v1-"))) throw new Error("TRANSITION_BELT_REQUIRES_INTACT_SOURCE_WORLD");
  const main = oldSystems.filter(system => system.mapRegion === "main");
  const highValue = main.filter(system => system.id.startsWith("high-value-ring-v1-"));
  if (highValue.length !== 96) throw new Error("TRANSITION_BELT_HIGH_VALUE_RING_MISMATCH");
  const names = chooseNames(oldSystems);
  const generated = generateSectorStaticFields({ ...sectorConfig, seed: `${metadata.seed}:transition-belt-v1`, contentVersion: TRANSITION_BELT_VERSION,
    publicSystemCount: TRANSITION_BELT_SYSTEMS, publicSystemNames: names,
    publicPlanetCountWeights: [0, 0, 0, 1, 1, 1, 1, 1], citadels: { red: 0, blue: 0, yellow: 0 }
  }).systems.filter(system => system.kind === "public");
  const positions = transitionPositions(oldSystems);
  const addedSystems: SystemRow[] = [];
  const addedPlanets: Array<typeof planets.$inferInsert> = [];
  generated.forEach((system, index) => {
    const id = `transition-belt-v1-${String(index + 1).padStart(3, "0")}`;
    const position = positions[index]!;
    addedSystems.push({ id, name: system.name, kind: "public", mapRegion: "main", ...position });
    system.planets.forEach((planet, orbit) => {
      const planetId = `${id}-planet-${orbit + 1}`;
      const hash = createHash("sha256").update(`transition-slots:${planetId}`).digest("hex");
      // Interpolate from the generator's ordinary 5–12 slot roll to the high-value
      // ring's 9–12 range. Stable dithering preserves a smooth expected value per radius.
      const radial = (Math.hypot(position.x, position.y) - INNER_RADIUS) / (OUTER_RADIUS - INNER_RADIUS);
      const premiumSlots = 9 + (parseInt(hash.slice(0, 8), 16) % 4);
      const interpolatedSlots = planet.slots + (premiumSlots - planet.slots) * radial;
      const slots = Math.floor(interpolatedSlots) + (parseInt(hash.slice(8, 16), 16) / 0xffffffff < interpolatedSlots % 1 ? 1 : 0);
      addedPlanets.push({ id: planetId, systemId: id, name: `${system.name}${orbit + 1}`, ownerId: null, ownerAcquiredAt: null,
        planetType: planet.planetType, speciesBonusSpecies: planet.speciesBonus.species, speciesBonusValue: planet.speciesBonus.value,
        slots, efficiency: planet.efficiency, abundanceMetal: planet.abundance.metal, abundanceGas: planet.abundance.gas,
        abundanceCrystal: planet.abundance.crystal, citadelType: null });
    });
  });
  const regularMainSystems = main.filter(system => !system.id.startsWith("high-value-ring-v1-"));
  const mainPlanets = oldPlanets.filter(planet => regularMainSystems.some(system => system.id === planet.systemId));
  const mainCitadelRate = mainPlanets.filter(planet => planet.citadelType !== null).length / mainPlanets.length;
  const highCitadelRate = oldPlanets.filter(planet => highValue.some(system => system.id === planet.systemId && planet.systemId === system.id) && planet.citadelType !== null).length
    / oldPlanets.filter(planet => highValue.some(system => system.id === planet.systemId)).length;
  const systemRadius = new Map(addedSystems.map(system => [system.id, Math.hypot(system.x, system.y)]));
  let assigned = 0;
  const planetsBySystem = new Map<string, typeof addedPlanets>();
  for (const planet of addedPlanets) planetsBySystem.set(planet.systemId, [...(planetsBySystem.get(planet.systemId) ?? []), planet]);
  for (const [systemId, systemPlanets] of planetsBySystem) {
    const t = (systemRadius.get(systemId)! - INNER_RADIUS) / (OUTER_RADIUS - INNER_RADIUS);
    const probability = mainCitadelRate + (highCitadelRate - mainCitadelRate) * t;
    const expectedCount = systemPlanets.length * probability;
    const wholeCount = Math.floor(expectedCount);
    const fractionalCount = expectedCount - wholeCount;
    const count = Math.min(2, wholeCount + (parseInt(createHash("sha256").update(`transition-citadel-count:${systemId}`).digest("hex").slice(0, 8), 16) / 0xffffffff < fractionalCount ? 1 : 0));
    const candidates = [...systemPlanets].sort((a, b) => createHash("sha256").update(`transition-citadel:${a.id}`).digest("hex")
      .localeCompare(createHash("sha256").update(`transition-citadel:${b.id}`).digest("hex")));
    for (const planet of candidates.slice(0, count)) {
      planet.planetType = "citadel";
      planet.speciesBonusSpecies = "all";
      planet.speciesBonusValue = 0.1;
      planet.citadelType = (["red", "blue", "yellow"] as const)[assigned++ % 3]!;
    }
  }
  const economyRuleVersion = NEW_MAP_ECONOMY_RULE_VERSION;
  const source = { metadata, systems: oldSystems, planets: oldPlanets.map(({ ownerId: _owner, ownerAcquiredAt: _acquired, ...staticFields }) => staticFields) };
  const planHash = createHash("sha256").update(stableJson({ source, economyRuleVersion, addedSystems, addedPlanets })).digest("hex");
  let minimumExistingDistance = Number.POSITIVE_INFINITY;
  for (const added of addedSystems) for (const old of oldSystems) minimumExistingDistance = Math.min(minimumExistingDistance, distance(added, old));
  let minimumNewDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < addedSystems.length; index += 1) for (const old of addedSystems.slice(0, index)) minimumNewDistance = Math.min(minimumNewDistance, distance(addedSystems[index]!, old));
  const mainSystems = [...main, ...addedSystems];
  const coverage = measureCoverage(mainSystems);
  if (coverage.maximumHole > COVERAGE_LIMIT || coverage.components !== 1) throw new Error("TRANSITION_BELT_COVERAGE_FAILED:" + JSON.stringify(coverage));
  const addedCitadelRate = assigned / addedPlanets.length;
  const addedAverageSlots = addedPlanets.reduce((sum, planet) => sum + Number(planet.slots), 0) / addedPlanets.length;
  const radialBands = Array.from({ length: 6 }, (_, band) => {
    const lower = INNER_RADIUS + (OUTER_RADIUS - INNER_RADIUS) * band / 6;
    const upper = INNER_RADIUS + (OUTER_RADIUS - INNER_RADIUS) * (band + 1) / 6;
    const bandSystems = addedSystems.filter(system => {
      const radius = Math.hypot(system.x, system.y);
      return radius >= lower && (band === 5 ? radius <= upper : radius < upper);
    });
    const ids = new Set(bandSystems.map(system => system.id));
    const bandPlanets = addedPlanets.filter(planet => ids.has(planet.systemId));
    return { innerRadius: Math.round(lower), outerRadius: Math.round(upper), systems: bandSystems.length, planets: bandPlanets.length,
      averageSlots: bandPlanets.reduce((sum, planet) => sum + Number(planet.slots), 0) / bandPlanets.length,
      citadelRate: bandPlanets.filter(planet => planet.citadelType !== null).length / bandPlanets.length };
  });
  for (let band = 1; band < radialBands.length; band += 1) {
    if (radialBands[band]!.averageSlots < radialBands[band - 1]!.averageSlots
      || radialBands[band]!.citadelRate < radialBands[band - 1]!.citadelRate) throw new Error("TRANSITION_BELT_GRADIENT_NOT_MONOTONIC");
  }
  return { planHash, economyRuleVersion, addedSystems, addedPlanets, addedCitadels: assigned,
    totalSystems: oldSystems.length + addedSystems.length, mainSystems: main.length + addedSystems.length,
    voidFortressSystems: oldSystems.filter(system => system.mapRegion === "voidFortress").length,
    totalPlanets: oldPlanets.length + addedPlanets.length,
    minimumExistingDistance, minimumNewDistance, coverage,
    slotsMinimum: Math.min(...addedPlanets.map(planet => planet.slots!),), slotsMaximum: Math.max(...addedPlanets.map(planet => planet.slots!)),
    mainCitadelRate, highCitadelRate, addedCitadelRate, mainAverageSlots: mainPlanets.reduce((sum, planet) => sum + planet.slots, 0) / mainPlanets.length, addedAverageSlots, radialBands,
    highAverageSlots: oldPlanets.filter(planet => highValue.some(system => system.id === planet.systemId)).reduce((sum, planet) => sum + planet.slots, 0)
      / oldPlanets.filter(planet => highValue.some(system => system.id === planet.systemId)).length };
}

export async function addTransitionBelt(db: Database, options: { apply?: boolean; expectedPlanHash?: string } = {}) {
  return db.orm.transaction(async tx => {
    await tx.execute(sql`set local lock_timeout = '5s'`);
    if (options.apply) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gofa:playtest-registration-placement'))`);
    const query = tx.select().from(sectorMetadata).where(eq(sectorMetadata.id, "active"));
    const [metadata] = options.apply ? await query.for("update") : await query;
    if (!metadata) throw new Error("SECTOR_NOT_READY");
    if (metadata.contentVersion.split("+").includes(TRANSITION_BELT_VERSION)) {
      const rows = await tx.select({ id: systems.id, mapRegion: systems.mapRegion }).from(systems);
      if (rows.filter(row => row.id.startsWith("transition-belt-v1-")).length !== TRANSITION_BELT_SYSTEMS) throw new Error("TRANSITION_BELT_VERSION_COUNT_MISMATCH");
      return { status: "already-applied" as const, totalSystems: rows.length,
        mainSystems: rows.filter(row => row.mapRegion === "main").length,
        voidFortressSystems: rows.filter(row => row.mapRegion === "voidFortress").length,
        addedSystems: 0, planHash: null };
    }
    const oldSystems = await tx.select().from(systems).orderBy(asc(systems.id));
    const oldPlanets = await tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id));
    const plan = planTransitionBelt(metadata, oldSystems, oldPlanets);
    if (options.apply) {
      if (options.expectedPlanHash !== plan.planHash) throw new Error("PLAN_CHANGED: run --dry-run and review again");
      await tx.insert(systems).values(plan.addedSystems);
      await tx.insert(planets).values(plan.addedPlanets);
      const capacity = calculateStoredPlanetCapacity([], {}, 1_000_000, plan.economyRuleVersion);
      const now = new Date();
      await tx.insert(planetEconomies).values(plan.addedPlanets.map(planet => {
        const rates = calculateStoredPlanetRates({ planet: planet as PlanetRow, ownerSpecies: null, structures: [], ruleVersion: plan.economyRuleVersion });
        return { planetId: planet.id, ownerId: null, economyRuleVersion: plan.economyRuleVersion,
          inventoryMetal: STARTING_PLANET_RESOURCE_AMOUNT, inventoryGas: STARTING_PLANET_RESOURCE_AMOUNT, inventoryCrystal: STARTING_PLANET_RESOURCE_AMOUNT,
          capacityMetal: capacity.metal, capacityGas: capacity.gas, capacityCrystal: capacity.crystal,
          perHourMetal: rates.metal, perHourGas: rates.gas, perHourCrystal: rates.crystal, lastAccruedAt: now };
      }));
      await tx.update(sectorMetadata).set({ contentVersion: sql`${sectorMetadata.contentVersion} || ${`+${TRANSITION_BELT_VERSION}`}` }).where(eq(sectorMetadata.id, "active"));
    }
    return { status: options.apply ? "applied" as const : "planned" as const, ...plan };
  }, { isolationLevel: "repeatable read" });
}

async function main() {
  const [mode, argument, outputPath] = process.argv.slice(2);
  const snapshotPath = (mode === "--dry-run" || mode === "--export-plan") && argument && argument !== "--" ? argument : undefined;
  const expectedHash = mode === "--apply" ? argument : undefined;
  if (!(["--dry-run", "--apply", "--export-plan"] as string[]).includes(mode ?? "")
    || (mode === "--apply" && !/^[a-f0-9]{64}$/.test(expectedHash ?? ""))
    || (mode === "--export-plan" && !snapshotPath)) throw new Error("Usage: tsx src/add-transition-belt.ts --dry-run [production-snapshot.json] | --export-plan <production-snapshot.json> <output.json> | --apply <reviewed-plan-hash>");
  if ((mode === "--dry-run" || mode === "--export-plan") && snapshotPath) {
    const snapshotText = await readFile(snapshotPath, "utf8");
    const raw = JSON.parse(snapshotText.replace(/^\uFEFF/, "")) as { metadata: Record<string, unknown>; systems: Array<Record<string, unknown>>; planets: Array<Record<string, unknown>> };
    const snapshot = {
      metadata: { id: raw.metadata.id as string, seed: raw.metadata.seed as string, contentVersion: raw.metadata.content_version as string },
      systems: raw.systems.map(row => ({ id: row.id as string, name: row.name as string, kind: row.kind as string, mapRegion: row.map_region as string, x: row.x as number, y: row.y as number })) as SystemRow[],
      planets: raw.planets.map(row => ({ id: row.id as string, systemId: row.system_id as string, name: row.name as string, ownerId: row.owner_id as string | null,
        ownerAcquiredAt: row.owner_acquired_at ? new Date(row.owner_acquired_at as string) : null, planetType: row.planet_type as PlanetRow["planetType"],
        speciesBonusSpecies: row.species_bonus_species as string, speciesBonusValue: row.species_bonus_value as number, slots: row.slots as number,
        efficiency: row.efficiency as number, abundanceMetal: row.abundance_metal as number, abundanceGas: row.abundance_gas as number,
        abundanceCrystal: row.abundance_crystal as number, citadelType: row.citadel_type as PlanetRow["citadelType"] })) as PlanetRow[]
    };
    const plan = planTransitionBelt(snapshot.metadata, snapshot.systems, snapshot.planets);
    if (mode === "--export-plan") {
      if (!outputPath) throw new Error("Output path required for --export-plan");
      const capacity = calculateStoredPlanetCapacity([], {}, 1_000_000, plan.economyRuleVersion);
      const now = new Date().toISOString();
      const economies = plan.addedPlanets.map(planet => {
        const rates = calculateStoredPlanetRates({ planet: planet as PlanetRow, ownerSpecies: null, structures: [], ruleVersion: plan.economyRuleVersion });
        return { planetId: planet.id, ownerId: null, economyRuleVersion: plan.economyRuleVersion,
          inventoryMetal: STARTING_PLANET_RESOURCE_AMOUNT, inventoryGas: STARTING_PLANET_RESOURCE_AMOUNT, inventoryCrystal: STARTING_PLANET_RESOURCE_AMOUNT,
          capacityMetal: capacity.metal, capacityGas: capacity.gas, capacityCrystal: capacity.crystal,
          perHourMetal: rates.metal, perHourGas: rates.gas, perHourCrystal: rates.crystal, lastAccruedAt: now };
      });
      await writeFile(outputPath, JSON.stringify({ planHash: plan.planHash, sourceVersion: snapshot.metadata.contentVersion,
        targetVersion: `${snapshot.metadata.contentVersion}+${TRANSITION_BELT_VERSION}`, systems: plan.addedSystems,
        planets: plan.addedPlanets, economies }, null, 2), { flag: "wx" });
      console.log(JSON.stringify({ status: "exported", planHash: plan.planHash, systems: plan.addedSystems.length, planets: plan.addedPlanets.length, outputPath }, null, 2));
      return;
    }
    console.log(JSON.stringify({ status: "planned", ...plan, addedSystems: plan.addedSystems.length, addedPlanets: plan.addedPlanets.length }, null, 2));
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const db = createDatabase(process.env.DATABASE_URL);
  try {
    const result = await addTransitionBelt(db, { apply: mode === "--apply", expectedPlanHash: expectedHash });
    console.log(JSON.stringify(result.status === "planned" ? { ...result, addedSystems: result.addedSystems.length, addedPlanets: result.addedPlanets.length } : result, null, 2));
  } finally { await db.close(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error); process.exitCode = 1; });
