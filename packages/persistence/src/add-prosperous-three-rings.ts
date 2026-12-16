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

export const PROSPEROUS_THREE_RINGS_VERSION = "prosperous-three-rings-624-v1";
export const PROSPEROUS_THREE_RINGS_PREFIX = "prosperous-three-v1-";
export const PROSPEROUS_THREE_RINGS_SYSTEMS = 624;
const RINGS = [{ count: 200, radius: 4_900 }, { count: 208, radius: 5_100 }, { count: 216, radius: 5_300 }] as const;
const RADIAL_JITTER = 40;
const MINIMUM_SEPARATION = 130;
const CONNECTION_DISTANCE = 350;
const ECONOMY_VERSION = "slice-economy-3" as const;
const REQUIRED_MARKERS = [
  "live-galaxy-720-filled-circle-v1", "void-fortress-2",
  "high-value-ring-96-v1", "high-value-transition-belt-749-v1",
  "prosperous-ring-192-v1", "prosperous-ring-connected-192-v1"
];
type SystemRow = typeof systems.$inferSelect;
type PlanetRow = typeof planets.$inferSelect;
type Metadata = typeof sectorMetadata.$inferSelect;
type Point = Pick<SystemRow, "x" | "y">;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const roll = (id: string, field: string, count: number) =>
  Number.parseInt(hash(`${PROSPEROUS_THREE_RINGS_VERSION}:${id}:${field}`).slice(0, 8), 16) % count;

function chooseNames(existing: readonly SystemRow[]): string[] {
  const used = new Set(existing.map(system => system.name.toLowerCase()));
  const names: string[] = [];
  for (const suffix of ["", ..."BCDEFGHIJKLMNOPQRSTUVWXYZ"]) {
    for (const base of SHORT_STAR_NAMES) {
      const name = `${base}${suffix}`;
      if (name.length > 8 || used.has(name.toLowerCase())) continue;
      used.add(name.toLowerCase());
      names.push(name);
      if (names.length === PROSPEROUS_THREE_RINGS_SYSTEMS) return names;
    }
  }
  throw new Error("PROSPEROUS_THREE_RINGS_NAME_CATALOG_EXHAUSTED");
}

function positions(existing: readonly SystemRow[]): Point[] {
  const added: Point[] = [];
  for (const ring of RINGS) {
    const inner = [...existing.filter(s => s.mapRegion === "main"), ...added];
    const obstacles = [...existing, ...added];
    const step = Math.PI * 2 / ring.count;
    type Candidate = Point & { angle: number; cost: number; previous: number; total: number };
    const layers: Candidate[][] = [];
    // Layered shortest path keeps the ring evenly spaced while locally avoiding
    // the three occupied systems beyond the prior ring. No old coordinate moves.
    for (let index = 0; index < ring.count; index += 1) {
      const candidates: Candidate[] = [];
      for (const radial of [0, -20, 20, -RADIAL_JITTER, RADIAL_JITTER]) {
        for (let angular = -6; angular <= 6; angular += 1) {
          if (index === 0 && (radial !== 0 || angular !== 0)) continue;
          const angle = (index + angular / 10) * step;
          const radius = ring.radius + radial;
          const point = { x: Math.round(Math.cos(angle) * radius * 1_000) / 1_000,
            y: Math.round(Math.sin(angle) * radius * 1_000) / 1_000 };
          if (obstacles.some(old => distance(point, old) < MINIMUM_SEPARATION)
            || !inner.some(old => distance(point, old) <= CONNECTION_DISTANCE)) continue;
          const cost = (radial / 20) ** 2 + (angular / 2) ** 2;
          const candidate = { ...point, angle, cost, previous: -1, total: index === 0 ? cost : Infinity };
          const prior = layers[index - 1];
          prior?.forEach((old, previous) => {
            if (old.angle < angle && distance(point, old) >= MINIMUM_SEPARATION
              && old.total + cost < candidate.total) {
              candidate.previous = previous; candidate.total = old.total + cost;
            }
          });
          candidates.push(candidate);
        }
      }
      if (!candidates.some(c => Number.isFinite(c.total))) {
        throw new Error(`PROSPEROUS_THREE_RINGS_NO_LAYOUT:${ring.radius}:${index}`);
      }
      layers.push(candidates);
    }
    const first = layers[0]![0]!;
    const last = layers.at(-1)!;
    let best = -1;
    last.forEach((candidate, index) => {
      if (distance(first, candidate) >= MINIMUM_SEPARATION && Number.isFinite(candidate.total)
        && (best === -1 || candidate.total < last[best]!.total)) best = index;
    });
    if (best === -1) throw new Error("PROSPEROUS_THREE_RINGS_CYCLE_CONFLICT");
    const points: Point[] = [];
    for (let layer = layers.length - 1; layer >= 0; layer -= 1) {
      const candidate = layers[layer]![best]!;
      points.unshift({ x: candidate.x, y: candidate.y }); best = candidate.previous;
    }
    added.push(...points);
  }
  return added;
}

function validateGeometry(existing: readonly SystemRow[], added: readonly SystemRow[], checkOriginalRadii = true) {
  let minimumSeparation = Infinity;
  let minimumVoidDistance = Infinity;
  const all = [...existing, ...added];
  for (const system of added) {
    for (const other of all) {
      if (system.id === other.id) continue;
      minimumSeparation = Math.min(minimumSeparation, distance(system, other));
      if (other.mapRegion === "voidFortress") minimumVoidDistance = Math.min(minimumVoidDistance, distance(system, other));
    }
  }
  if (minimumSeparation < MINIMUM_SEPARATION || minimumVoidDistance < 500) {
    throw new Error("PROSPEROUS_THREE_RINGS_GEOMETRY_CONFLICT");
  }
  const main = all.filter(s => s.mapRegion === "main");
  const seen = new Set([main[0]!.id]);
  const queue = [main[0]!];
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    for (const other of main) {
      if (!seen.has(other.id) && distance(queue[cursor]!, other) <= CONNECTION_DISTANCE) {
        seen.add(other.id); queue.push(other);
      }
    }
  }
  if (seen.size !== main.length) throw new Error("PROSPEROUS_THREE_RINGS_DISCONNECTED");
  let offset = 0;
  const rings = RINGS.map(ring => {
    const points = added.slice(offset, offset + ring.count); offset += ring.count;
    const radii = points.map(p => Math.hypot(p.x, p.y));
    if (points.length !== ring.count || (checkOriginalRadii && radii.some(r => r < ring.radius - RADIAL_JITTER - 0.001 || r > ring.radius + RADIAL_JITTER + 0.001))) {
      throw new Error("PROSPEROUS_THREE_RINGS_RADIAL_RANGE_INVALID");
    }
    return { systemCount: ring.count, referenceRadius: ring.radius,
      minimumRadius: Math.min(...radii), maximumRadius: Math.max(...radii) };
  });
  return { rings, minimumSeparation, minimumVoidDistance, connectedMainSystems: seen.size, connectionDistance: CONNECTION_DISTANCE };
}

function validateSystems(addedSystems: readonly SystemRow[], addedPlanets: readonly PlanetRow[]): void {
  for (const system of addedSystems) {
    const systemPlanets = addedPlanets.filter(planet => planet.systemId === system.id);
    if (systemPlanets.length < 6 || systemPlanets.length > 8) throw new Error("PROSPEROUS_THREE_RINGS_PLANET_COUNT_INVALID");
    StarSystemSchema.parse({ ...system, planets: systemPlanets.map(planet => ({
      ...planet, speciesBonus: { species: planet.speciesBonusSpecies, value: planet.speciesBonusValue },
      abundance: { metal: planet.abundanceMetal, gas: planet.abundanceGas, crystal: planet.abundanceCrystal }
    })) });
  }
}

export function planProsperousThreeRings(metadata: Metadata, oldSystems: SystemRow[], oldPlanets: PlanetRow[]) {
  const markers = metadata.contentVersion.split("+");
  if (!REQUIRED_MARKERS.every(marker => markers.includes(marker)) || markers.includes(PROSPEROUS_THREE_RINGS_VERSION)
    || oldSystems.filter(s => s.mapRegion === "main").length !== 1_757
    || oldSystems.filter(s => s.mapRegion === "voidFortress").length !== 7
    || oldPlanets.length !== 10_796
    || oldSystems.some(s => s.id.startsWith(PROSPEROUS_THREE_RINGS_PREFIX))
    || oldPlanets.some(p => p.id.startsWith(PROSPEROUS_THREE_RINGS_PREFIX))) {
    throw new Error("PROSPEROUS_THREE_RINGS_REQUIRES_INTACT_1757_MAIN_WORLD");
  }
  const generated = generateSectorStaticFields({
    ...sectorConfig, seed: `${metadata.seed}:${PROSPEROUS_THREE_RINGS_VERSION}`, contentVersion: PROSPEROUS_THREE_RINGS_VERSION,
    publicSystemCount: PROSPEROUS_THREE_RINGS_SYSTEMS, publicSystemNames: chooseNames(oldSystems),
    publicPlanetCountWeights: [0, 0, 0, 0, 0, 1, 1, 1], citadels: { red: 0, blue: 0, yellow: 0 }
  }).systems.filter(s => s.kind === "public");
  const points = positions(oldSystems);
  const addedSystems: SystemRow[] = [];
  const addedPlanets: PlanetRow[] = [];
  generated.forEach((system, index) => {
    const id = `${PROSPEROUS_THREE_RINGS_PREFIX}${String(index + 1).padStart(3, "0")}`;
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
  if (selected.length !== targetCitadels) throw new Error("PROSPEROUS_THREE_RINGS_CITADEL_CAPACITY_EXCEEDED");
  selected.forEach((planet, index) => {
    planet.planetType = "citadel"; planet.speciesBonusSpecies = "all"; planet.speciesBonusValue = 0.1;
    planet.citadelType = (["red", "blue", "yellow"] as const)[index % 3]!;
  });
  validateSystems(addedSystems, addedPlanets);
  const geometry = validateGeometry(oldSystems, addedSystems);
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
    ...geometry,
    minimumExistingDistance: Math.min(...addedSystems.map(s => Math.min(...oldSystems.map(old => distance(s, old))))),
    minimumVoidDistance: Math.min(...addedSystems.map(s => Math.min(...oldSystems.filter(old => old.mapRegion === "voidFortress").map(old => distance(s, old))))),
    minimumNewDistance: Math.min(...addedSystems.slice(1).map((s, i) => Math.min(...addedSystems.slice(0, i + 1).map(old => distance(s, old)))))
  } };
}

export async function addProsperousThreeRings(db: Database, options: { apply?: boolean; expectedPlanHash?: string } = {}) {
  return db.orm.transaction(async tx => {
    await tx.execute(sql`set local lock_timeout = '5s'`);
    await tx.execute(sql`set local statement_timeout = '30s'`);
    if (options.apply) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gofa:playtest-registration-placement'))`);
    const query = tx.select().from(sectorMetadata).where(eq(sectorMetadata.id, "active"));
    const [metadata] = options.apply ? await query.for("update") : await query;
    if (!metadata) throw new Error("SECTOR_NOT_READY");
    const oldSystems = await tx.select().from(systems).orderBy(asc(systems.id));
    const oldPlanets = await tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id));
    if (metadata.contentVersion.split("+").includes(PROSPEROUS_THREE_RINGS_VERSION)) {
      const addedSystems = oldSystems.filter(s => s.id.startsWith(PROSPEROUS_THREE_RINGS_PREFIX));
      const addedPlanets = oldPlanets.filter(p => p.systemId.startsWith(PROSPEROUS_THREE_RINGS_PREFIX));
      if (addedSystems.length !== PROSPEROUS_THREE_RINGS_SYSTEMS) throw new Error("PROSPEROUS_THREE_RINGS_VERSION_COUNT_MISMATCH");
      validateSystems(addedSystems, addedPlanets);
      validateGeometry(oldSystems.filter(s => !s.id.startsWith(PROSPEROUS_THREE_RINGS_PREFIX)), addedSystems,
        !metadata.contentVersion.split("+").includes("prosperous-three-scattered-v1"));
      const economies = await tx.select({ id: planetEconomies.planetId }).from(planetEconomies)
        .where(inArray(planetEconomies.planetId, addedPlanets.map(p => p.id)));
      if (economies.length !== addedPlanets.length) throw new Error("PROSPEROUS_THREE_RINGS_ECONOMY_COUNT_MISMATCH");
      return { status: "already-applied" as const, addedSystemCount: 0, addedPlanetCount: 0 };
    }
    const plan = planProsperousThreeRings(metadata, oldSystems, oldPlanets);
    if (options.apply) {
      if (options.expectedPlanHash !== plan.summary.planHash) throw new Error("PLAN_CHANGED: run --dry-run and review again");
      await tx.insert(systems).values(plan.addedSystems);
      const capacity = calculateStoredPlanetCapacity([], {}, 1_000_000, ECONOMY_VERSION);
      const now = new Date();
      // Bound parameter count below PostgreSQL's 65535 limit. All batches and
      // the cache version publish still commit atomically in this transaction.
      for (let offset = 0; offset < plan.addedPlanets.length; offset += 300) {
        const batch = plan.addedPlanets.slice(offset, offset + 300);
        await tx.insert(planets).values(batch);
        await tx.insert(planetEconomies).values(batch.map(planet => {
          const rates = calculateStoredPlanetRates({ planet, ownerSpecies: null, structures: [], ruleVersion: ECONOMY_VERSION });
          return { planetId: planet.id, ownerId: null, economyRuleVersion: ECONOMY_VERSION,
            inventoryMetal: STARTING_PLANET_RESOURCE_AMOUNT, inventoryGas: STARTING_PLANET_RESOURCE_AMOUNT,
            inventoryCrystal: STARTING_PLANET_RESOURCE_AMOUNT, capacityMetal: capacity.metal,
            capacityGas: capacity.gas, capacityCrystal: capacity.crystal,
            perHourMetal: rates.metal, perHourGas: rates.gas, perHourCrystal: rates.crystal, lastAccruedAt: now };
        }));
      }
      await tx.update(sectorMetadata).set({ contentVersion: `${metadata.contentVersion}+${PROSPEROUS_THREE_RINGS_VERSION}` })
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
    throw new Error("Usage: tsx src/add-prosperous-three-rings.ts --dry-run | --apply <reviewed-plan-hash>");
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const db = createDatabase(process.env.DATABASE_URL, { max: 1 });
  try { console.log(JSON.stringify(await addProsperousThreeRings(db, { apply: mode === "--apply", expectedPlanHash }), null, 2)); }
  finally { await db.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
