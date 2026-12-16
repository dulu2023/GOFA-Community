import {
  SectorDynamicStateSchema,
  StaticSectorSnapshotSchema,
  type SectorDynamicState,
  type SectorSnapshot,
  type StaticPlanet,
  type StaticSectorSnapshot,
  type StaticStarSystem
} from "@gofa/contracts";
import type { SectorConfig } from "@gofa/content";
import { PLAYER_SPECIES, speciesPlanetAffinity } from "@gofa/content/planet-base-rules";
import { createRandom, type RandomSource } from "./random.js";

const PLANET_TYPES = ["oceanic", "rocky", "icy", "jungle", "volcanic", "desert"] as const;

export type StaticPlanetSeedInput = {
  sectorSeed: string;
  contentVersion: string;
  systemIndex: number;
  planetIndex: number;
};

export function deriveStaticPlanetSeed(input: StaticPlanetSeedInput): string {
  if (!Number.isInteger(input.systemIndex) || input.systemIndex < 0) {
    throw new RangeError("System index must be a non-negative integer");
  }
  if (!Number.isInteger(input.planetIndex) || input.planetIndex < 0) {
    throw new RangeError("Planet index must be a non-negative integer");
  }
  return `static-map:${input.sectorSeed}:${input.contentVersion}:system-${input.systemIndex}:planet-${input.planetIndex}`;
}

function halfStep(random: RandomSource): number {
  return random.integer(2, 10) / 2;
}

function createStaticPlanet(
  random: RandomSource,
  systemId: string,
  index: number
): StaticPlanet {
  const planetType = random.pick(PLANET_TYPES);
  // Preserve the established sector seed sequence from the pre-split generator.
  random.next();
  random.next();
  const favoredSpecies = PLAYER_SPECIES.find((species) =>
    speciesPlanetAffinity(planetType, species).tier === 2
  );
  if (!favoredSpecies) throw new Error(`Planet type has no favored species: ${planetType}`);
  return {
    id: `${systemId}-planet-${index + 1}`,
    systemId,
    name: `${systemId.toUpperCase()}${index + 1}`,
    planetType,
    speciesBonus: { species: favoredSpecies, value: 0.2 },
    slots: random.integer(5, 12),
    efficiency: random.integer(1, 10),
    abundance: {
      metal: halfStep(random),
      gas: halfStep(random),
      crystal: halfStep(random)
    },
    citadelType: null
  };
}

function weightedPlanetCount(random: RandomSource, weights: readonly number[]): number {
  if (weights.length !== 8 || weights.some((weight) => !Number.isFinite(weight) || weight < 0)) {
    throw new RangeError("Public planet count weights require eight non-negative values");
  }
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) throw new RangeError("Public planet count weights must include a positive value");
  const target = random.next() * total;
  let cumulative = 0;
  for (let index = 0; index < weights.length; index += 1) {
    cumulative += weights[index]!;
    if (target < cumulative) return index + 1;
  }
  return 8;
}

function createStaticSystem(
  random: RandomSource,
  id: string,
  name: string,
  kind: "home" | "public",
  planetCount: number
): StaticStarSystem {
  return {
    id,
    name,
    kind,
    x: random.integer(-500, 500),
    y: random.integer(-300, 300),
    planets: Array.from({ length: planetCount }, (_, index) =>
      createStaticPlanet(random, id, index)
    )
  };
}

function validateConfig(config: SectorConfig): void {
  if (!Number.isInteger(config.publicSystemCount) || config.publicSystemCount < 1) {
    throw new RangeError("Public system count must be a positive integer");
  }
  const names = config.publicSystemNames.slice(0, config.publicSystemCount);
  if (
    names.length < config.publicSystemCount
    || names.some((name) => name.trim().length === 0)
    || new Set(names).size !== config.publicSystemCount
  ) {
    throw new RangeError("Public system names require one unique non-empty name per system");
  }
}

function assignCitadels(systems: StaticStarSystem[], config: SectorConfig): void {
  const publicPlanets = systems
    .filter((system) => system.kind === "public")
    .flatMap((system) => system.planets);
  const requested = Object.values(config.citadels).reduce((sum, count) => sum + count, 0);
  if (requested > publicPlanets.length) {
    throw new RangeError("Citadel count exceeds available public planets");
  }
  let cursor = 0;
  for (const type of ["red", "blue", "yellow"] as const) {
    const count = config.citadels[type];
    if (!Number.isInteger(count) || count < 0) throw new RangeError("Citadel counts must be non-negative integers");
    for (let index = 0; index < count; index += 1) {
      const planet = publicPlanets[cursor++];
      if (!planet) throw new RangeError("Citadel count exceeds available public planets");
      planet.planetType = "citadel";
      planet.citadelType = type;
      planet.speciesBonus = { species: "all", value: 0.1 };
    }
  }
}

export function generateSectorStaticFields(config: SectorConfig): StaticSectorSnapshot {
  validateConfig(config);
  const random = createRandom(`${config.seed}:${config.contentVersion}`);
  const systems: StaticStarSystem[] = [
    createStaticSystem(random, "home", "HOME", "home", 3)
  ];
  for (let index = 0; index < config.publicSystemCount; index += 1) {
    systems.push(createStaticSystem(
      random,
      `system-${index + 1}`,
      config.publicSystemNames[index]!,
      "public",
      weightedPlanetCount(random, config.publicPlanetCountWeights)
    ));
  }
  assignCitadels(systems, config);
  return StaticSectorSnapshotSchema.parse({
    seed: config.seed,
    contentVersion: config.contentVersion,
    systems
  });
}

export function splitSectorSnapshot(snapshot: SectorSnapshot): {
  static: StaticSectorSnapshot;
  dynamic: SectorDynamicState;
} {
  const staticSnapshot = StaticSectorSnapshotSchema.parse({
    seed: snapshot.seed,
    contentVersion: snapshot.contentVersion,
    systems: snapshot.systems.map((system) => ({
      ...system,
      // StaticSectorSnapshotSchema strips the dynamic overlay fields here.
      planets: system.planets
    }))
  });
  const dynamic = SectorDynamicStateSchema.parse({
    seed: snapshot.seed,
    contentVersion: snapshot.contentVersion,
    planets: snapshot.systems.flatMap((system) => system.planets.map((planet) => ({
      planetId: planet.id,
      ownerId: planet.ownerId,
      ...(planet.protection === undefined ? {} : { protection: planet.protection })
    })))
  });
  return { static: staticSnapshot, dynamic };
}
