import {
  PLANET_TYPES,
  PLAYER_SPECIES,
  slicePlanetBaseRules,
  speciesPlanetAffinity,
  type PlanetType,
  type PlayerSpecies,
  type StructureType
} from "@gofa/content/planet-base-rules";
import type { PlanetTechnologyType } from "@gofa/content/structure-function-rules";
import {
  calculateEconomyV2CandidateProduction,
  type EconomyV2ExtractorLevels,
  type EconomyV2ResourceVector
} from "@gofa/content/economy-v2-candidate";
import {
  calculateEconomyV3Capacity,
  calculateEconomyV3Production,
  resourceSpeciesBonusV3Ppm,
  resourceSpecialistMultiplierV3Ppm
} from "@gofa/content/economy-v3-rules";
import {
  accruePlanetEconomy,
  applyCommanderMultiplier,
  calculatePlanetProduction,
  calculatePlanetStructureProductionContributions,
  calculatePlanetStructureModifiers,
  calculateTradeCenterCapacity,
  commanderSkillModifiers
} from "@gofa/domain";
import { slicePlanetBaseV2Rules } from "@gofa/content/planet-base-rules-v2";
import { asc, eq, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { readCommanderSkillState } from "./commander-skill-modifiers.js";
import {
  planetEconomies,
  planetStructures,
  planetTechnologies,
  planets,
  players
} from "./schema.js";

export type PlanetEconomyTransaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];
type PlanetRow = typeof planets.$inferSelect;
export type PlanetEconomyRow = typeof planetEconomies.$inferSelect;

/**
 * Projects passive production for a read without settling it in PostgreSQL.
 * Commands remain responsible for locking and persisting the authoritative
 * economy before they validate or spend resources.
 */
export function projectPlanetEconomyAt(
  economy: PlanetEconomyRow,
  now: Date
): PlanetEconomyRow {
  const elapsedMs = Math.max(0, now.getTime() - economy.lastAccruedAt.getTime());
  if (elapsedMs === 0) return economy;
  const accrued = accruePlanetEconomy({
    inventory: {
      metal: economy.inventoryMetal,
      gas: economy.inventoryGas,
      crystal: economy.inventoryCrystal
    },
    remainderMilli: {
      metal: economy.remainderMetalMilli,
      gas: economy.remainderGasMilli,
      crystal: economy.remainderCrystalMilli
    },
    perHour: {
      metal: economy.perHourMetal,
      gas: economy.perHourGas,
      crystal: economy.perHourCrystal
    },
    capacity: {
      metal: Math.max(economy.capacityMetal, economy.inventoryMetal),
      gas: Math.max(economy.capacityGas, economy.inventoryGas),
      crystal: Math.max(economy.capacityCrystal, economy.inventoryCrystal)
    },
    elapsedMs
  });
  return {
    ...economy,
    inventoryMetal: accrued.inventory.metal,
    inventoryGas: accrued.inventory.gas,
    inventoryCrystal: accrued.inventory.crystal,
    remainderMetalMilli: accrued.remainderMilli.metal,
    remainderGasMilli: accrued.remainderMilli.gas,
    remainderCrystalMilli: accrued.remainderMilli.crystal,
    lastAccruedAt: now
  };
}
type StructureRow = typeof planetStructures.$inferSelect;

export type PlanetEconomyRuleVersion =
  | "slice-economy-1"
  | "slice-economy-2"
  | "economy-v2-candidate-1"
  | "slice-economy-3";

export function normalizePlanetEconomyRuleVersion(value: string | null | undefined): PlanetEconomyRuleVersion {
  if (value === null || value === undefined) return "slice-economy-1";
  if (value === "slice-economy-1" || value === "slice-economy-2"
    || value === "economy-v2-candidate-1" || value === "slice-economy-3") {
    return value;
  }
  throw new Error(`Unsupported planet economy rule version: ${value}`);
}

export function configuredPlanetEconomyRuleVersion(): PlanetEconomyRuleVersion {
  const selected = normalizePlanetEconomyRuleVersion(process.env.ECONOMY_RULE_VERSION);
  return selected === "economy-v2-candidate-1" ? "slice-economy-2" : selected;
}

function ownerSpeciesEfficiencyPpm(planet: PlanetRow, ownerSpecies: string | null): number {
  if (ownerSpecies === null) return 10_000;
  if (!PLANET_TYPES.includes(planet.planetType as PlanetType)
    || !PLAYER_SPECIES.includes(ownerSpecies as PlayerSpecies)) {
    return 10_000;
  }
  return speciesPlanetAffinity(
    planet.planetType as PlanetType,
    ownerSpecies as PlayerSpecies
  ).bonusPpm;
}

function calculateStoredPlanetRatesV1(input: {
  planet: PlanetRow;
  ownerSpecies: string | null;
  structures: readonly Pick<StructureRow, "id" | "type" | "level">[];
  technologies?: Partial<Record<PlanetTechnologyType, number>>;
  productionMultiplierPpm?: { metal: number; gas: number; crystal: number };
}) {
  const speciesPpm = ownerSpeciesEfficiencyPpm(input.planet, input.ownerSpecies);
  const production = calculatePlanetProduction({
    structures: input.structures.map((structure) => ({
      ...structure,
      type: structure.type as StructureType
    })),
    abundance: {
      metal: input.planet.abundanceMetal,
      gas: input.planet.abundanceGas,
      crystal: input.planet.abundanceCrystal
    },
    speciesEfficiencyPpm: { metal: speciesPpm, gas: speciesPpm, crystal: speciesPpm }
  });
  const modifiers = calculatePlanetStructureModifiers({
    structures: input.structures.map((structure) => ({
      type: structure.type as StructureType,
      level: structure.level
    })),
    technologies: input.technologies
  });
  return {
    metal: applyCommanderMultiplier(
      Math.floor(production.metal * modifiers.resourceProductionPpm.metal / 10_000),
      input.productionMultiplierPpm?.metal ?? 1_000_000
    ),
    gas: applyCommanderMultiplier(
      Math.floor(production.gas * modifiers.resourceProductionPpm.gas / 10_000),
      input.productionMultiplierPpm?.gas ?? 1_000_000
    ),
    crystal: applyCommanderMultiplier(
      Math.floor(production.crystal * modifiers.resourceProductionPpm.crystal / 10_000),
      input.productionMultiplierPpm?.crystal ?? 1_000_000
    )
  };
}

function calculateStoredPlanetRatesV2(input: {
  planet: PlanetRow;
  ownerSpecies: string;
  structures: readonly Pick<StructureRow, "id" | "type" | "level">[];
  technologies?: Partial<Record<PlanetTechnologyType, number>>;
  productionMultiplierPpm?: EconomyV2ResourceVector;
}): EconomyV2ResourceVector {
  const speciesPpm = ownerSpeciesEfficiencyPpm(input.planet, input.ownerSpecies);
  const structuresByResource: EconomyV2ExtractorLevels = {
    metal: input.structures.filter((structure) => structure.type === "metalExtractor").map((structure) => structure.level),
    gas: input.structures.filter((structure) => structure.type === "gasExtractor").map((structure) => structure.level),
    crystal: input.structures.filter((structure) => structure.type === "crystalExtractor").map((structure) => structure.level)
  };
  const hasExtractor = Object.values(structuresByResource).some((levels) => levels.length > 0);
  if (!hasExtractor) {
    return { metal: 0, gas: 0, crystal: 0 };
  }
  const technologies = input.technologies ?? {};
  const resourceTechnologyPpm: EconomyV2ResourceVector = {
    metal: 10_000 + (technologies.metalExtraction ?? 0) * 500,
    gas: 10_000 + (technologies.gasExtraction ?? 0) * 500,
    crystal: 10_000 + (technologies.crystalExtraction ?? 0) * 500
  };
  const neutralSiloProductionPpm: EconomyV2ResourceVector = {
    metal: 10_000,
    gas: 10_000,
    crystal: 10_000
  };
  return calculateEconomyV2CandidateProduction({
    resourceStars: {
      metal: input.planet.abundanceMetal,
      gas: input.planet.abundanceGas,
      crystal: input.planet.abundanceCrystal
    },
    extractorLevels: structuresByResource,
    speciesBonusPpm: { metal: speciesPpm, gas: speciesPpm, crystal: speciesPpm },
    resourceSkillPpm: input.productionMultiplierPpm ?? {
      metal: 1_000_000,
      gas: 1_000_000,
      crystal: 1_000_000
    },
    resourceTechnologyPpm,
    siloTechnologyPpm: neutralSiloProductionPpm
  });
}

function calculateStoredPlanetRatesV3(input: {
  planet: PlanetRow;
  ownerSpecies: string;
  structures: readonly Pick<StructureRow, "id" | "type" | "level">[];
  technologies?: Partial<Record<PlanetTechnologyType, number>>;
  productionMultiplierPpm?: EconomyV2ResourceVector;
  resourceSpecialistLevels?: Partial<Record<"metalSpecialist" | "gasSpecialist" | "crystalSpecialist", number>>;
}) {
  const speciesPpm = PLANET_TYPES.includes(input.planet.planetType as PlanetType)
    && PLAYER_SPECIES.includes(input.ownerSpecies as PlayerSpecies)
    ? resourceSpeciesBonusV3Ppm(
      input.planet.planetType as PlanetType,
      input.ownerSpecies as PlayerSpecies
    )
    : 10_000;
  const structuresByResource = {
    metal: input.structures.filter((structure) => structure.type === "metalExtractor").map((structure) => structure.level),
    gas: input.structures.filter((structure) => structure.type === "gasExtractor").map((structure) => structure.level),
    crystal: input.structures.filter((structure) => structure.type === "crystalExtractor").map((structure) => structure.level)
  } as const;
  const technologies = input.technologies ?? {};
  const resourceSkillLevels = input.resourceSpecialistLevels;
  const resourceSkillPpm = resourceSkillLevels
    ? {
        metal: resourceSpecialistMultiplierV3Ppm(resourceSkillLevels.metalSpecialist ?? 0),
        gas: resourceSpecialistMultiplierV3Ppm(resourceSkillLevels.gasSpecialist ?? 0),
        crystal: resourceSpecialistMultiplierV3Ppm(resourceSkillLevels.crystalSpecialist ?? 0)
      }
    : input.productionMultiplierPpm ?? {
        metal: 1_000_000,
        gas: 1_000_000,
        crystal: 1_000_000
      };
  return calculateEconomyV3Production({
    resourceStars: {
      metal: input.planet.abundanceMetal,
      gas: input.planet.abundanceGas,
      crystal: input.planet.abundanceCrystal
    },
    extractorLevels: structuresByResource,
    speciesBonusPpm: { metal: speciesPpm, gas: speciesPpm, crystal: speciesPpm },
    resourceSkillPpm,
    resourceTechnologyLevel: {
      metal: technologies.metalExtraction ?? 0,
      gas: technologies.gasExtraction ?? 0,
      crystal: technologies.crystalExtraction ?? 0
    }
  });
}

export function calculateStoredPlanetRates(input: {
  planet: PlanetRow;
  ownerSpecies: string | null;
  structures: readonly Pick<StructureRow, "id" | "type" | "level">[];
  technologies?: Partial<Record<PlanetTechnologyType, number>>;
  productionMultiplierPpm?: EconomyV2ResourceVector;
  resourceSpecialistLevels?: Partial<Record<"metalSpecialist" | "gasSpecialist" | "crystalSpecialist", number>>;
  ruleVersion?: PlanetEconomyRuleVersion;
}) {
  const ruleVersion = input.ruleVersion ?? configuredPlanetEconomyRuleVersion();
  if (ruleVersion === "slice-economy-3" && input.ownerSpecies !== null) {
    return calculateStoredPlanetRatesV3({
      ...input,
      ownerSpecies: input.ownerSpecies
    });
  }
  if ((ruleVersion === "slice-economy-2" || ruleVersion === "economy-v2-candidate-1")
    && input.ownerSpecies !== null) {
    return calculateStoredPlanetRatesV2({
      ...input,
      ownerSpecies: input.ownerSpecies
    });
  }
  return calculateStoredPlanetRatesV1(input);
}

export function calculateStoredPlanetProductionContributions(input: {
  planet: PlanetRow;
  ownerSpecies: string;
  structures: readonly Pick<StructureRow, "id" | "type" | "level">[];
  technologies?: Partial<Record<PlanetTechnologyType, number>>;
  productionMultiplierPpm?: EconomyV2ResourceVector;
  resourceSpecialistLevels?: Partial<Record<"metalSpecialist" | "gasSpecialist" | "crystalSpecialist", number>>;
  ruleVersion?: PlanetEconomyRuleVersion;
}) {
  const ruleVersion = input.ruleVersion ?? configuredPlanetEconomyRuleVersion();
  if (ruleVersion === "slice-economy-3" || ruleVersion === "slice-economy-2" || ruleVersion === "economy-v2-candidate-1") {
    const current = ruleVersion === "slice-economy-3"
      ? calculateStoredPlanetRatesV3(input)
      : calculateStoredPlanetRatesV2(input);
    return input.structures.flatMap((structure) => {
      const resource = structure.type === "metalExtractor"
        ? "metal" as const
        : structure.type === "gasExtractor"
          ? "gas" as const
          : structure.type === "crystalExtractor" ? "crystal" as const : null;
      if (!resource) return [];
      const without = ruleVersion === "slice-economy-3"
        ? calculateStoredPlanetRatesV3({
          ...input,
          structures: input.structures.filter((candidate) => candidate.id !== structure.id)
        })
        : calculateStoredPlanetRatesV2({
          ...input,
          structures: input.structures.filter((candidate) => candidate.id !== structure.id)
        });
      const next = structure.level >= 20
        ? null
        : ruleVersion === "slice-economy-3"
          ? calculateStoredPlanetRatesV3({
            ...input,
            structures: input.structures.map((candidate) => candidate.id === structure.id
              ? { ...candidate, level: candidate.level + 1 }
              : candidate)
          })
          : calculateStoredPlanetRatesV2({
            ...input,
            structures: input.structures.map((candidate) => candidate.id === structure.id
              ? { ...candidate, level: candidate.level + 1 }
              : candidate)
          });
      return [{
        structureId: structure.id,
        resource,
        currentPerHour: current[resource] - without[resource],
        nextLevelPerHour: next === null ? null : next[resource] - without[resource],
        currentPlanetPerHour: current[resource],
        nextPlanetPerHour: next?.[resource] ?? null
      }];
    });
  }
  const speciesPpm = ownerSpeciesEfficiencyPpm(input.planet, input.ownerSpecies);
  const structures = input.structures.map((structure) => ({
    ...structure,
    type: structure.type as StructureType
  }));
  const modifiers = calculatePlanetStructureModifiers({
    structures,
    technologies: input.technologies
  });
  return calculatePlanetStructureProductionContributions({
    structures,
    abundance: {
      metal: input.planet.abundanceMetal,
      gas: input.planet.abundanceGas,
      crystal: input.planet.abundanceCrystal
    },
    speciesEfficiencyPpm: { metal: speciesPpm, gas: speciesPpm, crystal: speciesPpm },
    productionPpm: modifiers.resourceProductionPpm
  });
}

export function calculateStoredPlanetCapacity(
  structures: readonly Pick<StructureRow, "type" | "level">[],
  technologies: Partial<Record<"planetaryStorage", number>> = {},
  storageMultiplierPpm = 1_000_000,
  ruleVersion: PlanetEconomyRuleVersion = "slice-economy-1",
  storageSpecialistLevel = 0
) {
  const tradeCenterLevels = structures
    .filter((structure) => structure.type === "storageTradeCenter")
    .map((structure) => structure.level);
  const storageLevels = tradeCenterLevels.reduce((sum, level) => sum + level, 0);
  if (ruleVersion === "slice-economy-3") {
    const headquartersLevel = structures
      .filter((structure) => structure.type === "headquarters")
      .reduce((maximum, structure) => Math.max(maximum, structure.level), 0);
    return calculateEconomyV3Capacity({
      headquartersLevel,
      tradeCenterLevels,
      storageTechnologyLevel: technologies.planetaryStorage ?? 0,
      storageSpecialistLevel
    });
  }
  if (ruleVersion === "slice-economy-2" || ruleVersion === "economy-v2-candidate-1") {
    const storageTechnologyLevel = Math.min(
      technologies.planetaryStorage ?? 0,
      slicePlanetBaseV2Rules.planetaryStorageCapacityPpmByLevel.length - 1
    );
    // Legacy playtest layouts can contain more than the candidate table's
    // supported 40 aggregate trade-center levels. Cap those layouts at the
    // highest published v2 row instead of failing the entire migration.
    const boundedStorageLevels = Math.min(
      storageLevels,
      slicePlanetBaseV2Rules.capacityByTotalTradeCenterLevel.length - 1
    );
    return calculateTradeCenterCapacity(
      boundedStorageLevels,
      storageTechnologyLevel,
      storageMultiplierPpm,
      slicePlanetBaseV2Rules
    );
  }
  const bonus = storageLevels * slicePlanetBaseRules.storageCapacityPerLevel
    + calculatePlanetStructureModifiers({
      structures: structures.map((structure) => ({
        type: structure.type as StructureType,
        level: structure.level
      })),
      technologies
    }).technologyCapacityBonus;
  return {
    metal: applyCommanderMultiplier(slicePlanetBaseRules.baseCapacity.metal + bonus, storageMultiplierPpm),
    gas: applyCommanderMultiplier(slicePlanetBaseRules.baseCapacity.gas + bonus, storageMultiplierPpm),
    crystal: applyCommanderMultiplier(slicePlanetBaseRules.baseCapacity.crystal + bonus, storageMultiplierPpm)
  };
}

export async function accrueLockedPlanetEconomy(
  tx: PlanetEconomyTransaction,
  planetId: string,
  now: Date
): Promise<PlanetEconomyRow> {
  const [economy] = await tx.select().from(planetEconomies)
    .where(eq(planetEconomies.planetId, planetId))
    .for("update");
  if (!economy) throw new Error(`Planet economy is missing: ${planetId}`);
  const accruedAt = now;
  const elapsedMs = Math.max(0, accruedAt.getTime() - economy.lastAccruedAt.getTime());
  if (elapsedMs === 0) return economy;

  const accrued = accruePlanetEconomy({
    inventory: {
      metal: economy.inventoryMetal,
      gas: economy.inventoryGas,
      crystal: economy.inventoryCrystal
    },
    remainderMilli: {
      metal: economy.remainderMetalMilli,
      gas: economy.remainderGasMilli,
      crystal: economy.remainderCrystalMilli
    },
    perHour: {
      metal: economy.perHourMetal,
      gas: economy.perHourGas,
      crystal: economy.perHourCrystal
    },
    capacity: {
      metal: Math.max(economy.capacityMetal, economy.inventoryMetal),
      gas: Math.max(economy.capacityGas, economy.inventoryGas),
      crystal: Math.max(economy.capacityCrystal, economy.inventoryCrystal)
    },
    elapsedMs
  });
  const [updated] = await tx.update(planetEconomies).set({
    inventoryMetal: accrued.inventory.metal,
    inventoryGas: accrued.inventory.gas,
    inventoryCrystal: accrued.inventory.crystal,
    remainderMetalMilli: accrued.remainderMilli.metal,
    remainderGasMilli: accrued.remainderMilli.gas,
    remainderCrystalMilli: accrued.remainderMilli.crystal,
    lastAccruedAt: accruedAt,
    stateVersion: sql`${planetEconomies.stateVersion} + 1`
  }).where(eq(planetEconomies.planetId, planetId)).returning();
  if (!updated) throw new Error(`Planet economy disappeared: ${planetId}`);
  return updated;
}

export async function refreshLockedPlanetEconomyRates(
  tx: PlanetEconomyTransaction,
  input: {
    planet: PlanetRow;
    ownerId: string;
    now: Date;
    preserveInventoryAboveCapacity?: boolean;
  }
): Promise<PlanetEconomyRow> {
  return transitionPlanetEconomyOwner(tx, input);
}

export const STARTING_PLANET_RESOURCE_AMOUNT = 5_000;

/** Only acquisition/enrollment transactions call this; reads never reset stock. */
export async function initializeNewHeadquartersResources(
  tx: PlanetEconomyTransaction,
  planetId: string
): Promise<void> {
  await tx.update(planetEconomies).set({
    inventoryMetal: STARTING_PLANET_RESOURCE_AMOUNT,
    inventoryGas: STARTING_PLANET_RESOURCE_AMOUNT,
    inventoryCrystal: STARTING_PLANET_RESOURCE_AMOUNT,
    remainderMetalMilli: 0, remainderGasMilli: 0, remainderCrystalMilli: 0,
    stateVersion: sql`${planetEconomies.stateVersion} + 1`
  }).where(eq(planetEconomies.planetId, planetId));
}

async function calculateEconomyState(
  tx: PlanetEconomyTransaction,
  input: { planet: PlanetRow; ownerId: string | null; ruleVersion: PlanetEconomyRuleVersion }
) {
  if (input.ownerId === null) {
    return {
      rates: calculateStoredPlanetRates({
        planet: input.planet,
        ownerSpecies: null,
        structures: [],
        ruleVersion: input.ruleVersion,
        technologies: {}
      }),
      capacity: calculateStoredPlanetCapacity([], {}, 1_000_000, input.ruleVersion)
    };
  }

  const [structures, technologyRows] = await Promise.all([
    tx.select().from(planetStructures).where(eq(planetStructures.planetId, input.planet.id)),
    tx.select().from(planetTechnologies).where(eq(planetTechnologies.planetId, input.planet.id))
  ]);
  const [owner] = await tx.select().from(players).where(eq(players.id, input.ownerId));
  if (!owner) throw new Error(`Planet owner is missing: ${input.ownerId}`);
  const commanderState = owner.commanderSeasonId
    ? await readCommanderSkillState(tx, input.ownerId, owner.commanderSeasonId)
    : { levels: {}, modifiers: commanderSkillModifiers({}) };
  const technologies = Object.fromEntries(
    technologyRows.map((technology) => [technology.type, technology.level])
  );
  return {
    rates: calculateStoredPlanetRates({
      planet: input.planet,
      ownerSpecies: owner.species,
      structures,
      ruleVersion: input.ruleVersion,
      technologies,
      productionMultiplierPpm: commanderState.modifiers.productionMultiplierPpm,
      resourceSpecialistLevels: {
        metalSpecialist: commanderState.levels.metalSpecialist,
        gasSpecialist: commanderState.levels.gasSpecialist,
        crystalSpecialist: commanderState.levels.crystalSpecialist
      }
    }),
    capacity: calculateStoredPlanetCapacity(
      structures,
      technologies,
      commanderState.modifiers.storageMultiplierPpm,
      input.ruleVersion,
      commanderState.levels.storageSpecialist ?? 0
    )
  };
}

export async function transitionPlanetEconomyOwner(
  tx: PlanetEconomyTransaction,
  input: {
    planet: PlanetRow;
    ownerId: string | null;
    now: Date;
    preserveInventoryAboveCapacity?: boolean;
    preserveInventoryOnRelease?: boolean;
    ruleVersionOverride?: PlanetEconomyRuleVersion;
  }
): Promise<PlanetEconomyRow> {
  const [existing] = await tx.select().from(planetEconomies)
    .where(eq(planetEconomies.planetId, input.planet.id))
    .for("update");
  const accruedEconomy = existing
    ? await accrueLockedPlanetEconomy(tx, input.planet.id, input.now)
    : null;
  const ruleVersion = input.ruleVersionOverride ?? normalizePlanetEconomyRuleVersion(
    existing?.economyRuleVersion ?? configuredPlanetEconomyRuleVersion()
  );
  const { rates, capacity: calculatedCapacity } = await calculateEconomyState(tx, {
    ...input,
    ruleVersion
  });
  const capacity = accruedEconomy && input.preserveInventoryAboveCapacity
    ? {
        metal: Math.max(calculatedCapacity.metal, accruedEconomy.inventoryMetal),
        gas: Math.max(calculatedCapacity.gas, accruedEconomy.inventoryGas),
        crystal: Math.max(calculatedCapacity.crystal, accruedEconomy.inventoryCrystal)
      }
    : calculatedCapacity;

  if (!accruedEconomy) {
    const [created] = await tx.insert(planetEconomies).values({
      planetId: input.planet.id,
      ownerId: input.ownerId,
      economyRuleVersion: ruleVersion === "economy-v2-candidate-1" ? "slice-economy-2" : ruleVersion,
      perHourMetal: rates.metal,
      perHourGas: rates.gas,
      perHourCrystal: rates.crystal,
      inventoryMetal: input.ownerId === null ? STARTING_PLANET_RESOURCE_AMOUNT : 0,
      inventoryGas: input.ownerId === null ? STARTING_PLANET_RESOURCE_AMOUNT : 0,
      inventoryCrystal: input.ownerId === null ? STARTING_PLANET_RESOURCE_AMOUNT : 0,
      capacityMetal: capacity.metal,
      capacityGas: capacity.gas,
      capacityCrystal: capacity.crystal,
      lastAccruedAt: input.now
    }).onConflictDoNothing().returning();
    if (created) return created;
    throw new Error(`Planet economy could not be created: ${input.planet.id}`);
  }

  const released = input.ownerId === null && accruedEconomy.ownerId !== null;
  const resetInventoryOnRelease = released && !input.preserveInventoryOnRelease;
  const [updated] = await tx.update(planetEconomies).set({
    ownerId: input.ownerId,
    economyRuleVersion: ruleVersion === "economy-v2-candidate-1" ? "slice-economy-2" : ruleVersion,
    perHourMetal: rates.metal,
    perHourGas: rates.gas,
    perHourCrystal: rates.crystal,
    capacityMetal: capacity.metal,
    capacityGas: capacity.gas,
    capacityCrystal: capacity.crystal,
    inventoryMetal: resetInventoryOnRelease ? STARTING_PLANET_RESOURCE_AMOUNT : accruedEconomy.inventoryMetal,
    inventoryGas: resetInventoryOnRelease ? STARTING_PLANET_RESOURCE_AMOUNT : accruedEconomy.inventoryGas,
    inventoryCrystal: resetInventoryOnRelease ? STARTING_PLANET_RESOURCE_AMOUNT : accruedEconomy.inventoryCrystal,
    ...(resetInventoryOnRelease ? {remainderMetalMilli:0,remainderGasMilli:0,remainderCrystalMilli:0} : {}),
    stateVersion: sql`${planetEconomies.stateVersion} + 1`
  }).where(eq(planetEconomies.planetId, input.planet.id)).returning();
  if (!updated) throw new Error(`Planet economy disappeared: ${input.planet.id}`);
  return updated;
}

export async function refreshLockedUnownedPlanetEconomyRates(
  tx: PlanetEconomyTransaction,
  input: { planet: PlanetRow; now: Date; preserveInventoryOnRelease?: boolean }
): Promise<PlanetEconomyRow> {
  return transitionPlanetEconomyOwner(tx, { ...input, ownerId: null });
}

export async function ensureUnownedPlanetEconomy(
  tx: PlanetEconomyTransaction,
  input: { planet: PlanetRow; now?: Date }
): Promise<PlanetEconomyRow> {
  const [existing] = await tx.select().from(planetEconomies)
    .where(eq(planetEconomies.planetId, input.planet.id))
    .for("update");
  if (existing) {
    if (existing.ownerId === null) return existing;
    return transitionPlanetEconomyOwner(tx, {
      planet: input.planet,
      ownerId: null,
      now: input.now ?? new Date()
    });
  }
  return transitionPlanetEconomyOwner(tx, {
    planet: input.planet,
    ownerId: null,
    now: input.now ?? new Date()
  });
}

export async function ensurePlanetEconomy(
  tx: PlanetEconomyTransaction,
  input: { planet: PlanetRow; ownerId: string; now?: Date }
): Promise<PlanetEconomyRow> {
  const [existing] = await tx.select().from(planetEconomies)
    .where(eq(planetEconomies.planetId, input.planet.id))
    .for("update");

  if (existing) {
    if (existing.ownerId === input.ownerId) return existing;
    return transitionPlanetEconomyOwner(tx, {
      planet: input.planet,
      ownerId: input.ownerId,
      now: input.now ?? new Date()
    });
  }
  return transitionPlanetEconomyOwner(tx, {
    planet: input.planet,
    ownerId: input.ownerId,
    now: input.now ?? new Date()
  });
}

export async function reconcilePlanetEconomies(
  database: Database,
  options: { preserveInventoryAboveCapacity?: boolean } = {}
): Promise<void> {
  await database.orm.transaction(async (tx) => {
    const now = new Date();
    const allPlanets = await tx.select().from(planets)
      .orderBy(asc(planets.id))
      .for("update");
    for (const planet of allPlanets) {
      await transitionPlanetEconomyOwner(tx, {
        planet,
        ownerId: planet.ownerId,
        now,
        preserveInventoryAboveCapacity: options.preserveInventoryAboveCapacity ?? true
      });
    }
  });
}

/**
 * Explicitly switches existing economy rows to a new rule package. The old
 * row is accrued before the recalculation and inventory is never discarded.
 */
export async function migratePlanetEconomiesToRuleVersion(
  database: Database,
  input: { targetVersion: PlanetEconomyRuleVersion; now?: Date }
): Promise<void> {
  await database.orm.transaction(async (tx) => {
    const now = input.now ?? new Date();
    const allPlanets = await tx.select().from(planets)
      .orderBy(asc(planets.id))
      .for("update");
    for (const planet of allPlanets) {
      await transitionPlanetEconomyOwner(tx, {
        planet,
        ownerId: planet.ownerId,
        now,
        ruleVersionOverride: input.targetVersion
      });
    }
  });
}
