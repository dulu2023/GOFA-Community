import { commanderNaturalGrowthLevel, protocolSeason1Rules } from "@gofa/content/protocol-season-rules";

export const FLEET_CAPACITY_RULE_VERSION = "fleet-capacity-1" as const;
export const CARRIER_NATURAL_RULE_VERSION = "carrier-natural-v1" as const;
export const SHIP_NATURAL_RULE_VERSION = "ship-natural-v1" as const;
export const NATURAL_CAPACITY_MULTIPLIER = 4;
export const CARRIER_EXPANSION_SIZE = 1;
export const SHIP_EXPANSION_SIZE = 150;

const ORIGINAL_SHIP_CAPACITY_EVIDENCE = [
  [74, 2_000, 77, 50], [177, 3_450, 179, 25], [185, 3_525, 187, 25],
  [300, 4_800, 301, 25], [400, 5_950, 401, 25], [429, 6_275, 430, 25],
  [433, 6_325, 434, 25], [461, 6_650, 463, 25], [474, 6_800, 475, 25],
  [478, 6_850, 479, 25], [500, 7_100, 501, 25], [532, 7_475, 533, 25],
  [535, 7_525, 537, 25], [555, 7_750, 557, 25], [558, 7_775, 559, 25],
  [567, 7_820, 569, 5], [572, 7_825, 574, 25], [599, 8_030, 600, 5],
  [742, 9_005, 743, 5], [839, 9_550, 840, 25], [868, 9_680, 869, 25],
  [909, 9_935, 910, 25], [911, 9_960, 912, 25], [919, 10_020, 920, 5],
  [945, 10_145, 947, 25], [954, 10_225, 955, 5], [1_000, 10_435, 1_001, 5],
  [1_594, 13_210, 1_596, 5], [1_907, 14_420, 1_908, 5]
] as const;

const ORIGINAL_SHIP_CAPACITY_KNOTS = (() => {
  const values = new Map<number, number>([[1, 200], [2_000, 14_800]]);
  const add = (level: number, capacity: number) => {
    const existing = values.get(level);
    if (existing !== undefined && existing !== capacity) {
      throw new Error(`Conflicting original ship capacity evidence at level ${level}`);
    }
    values.set(level, capacity);
  };
  for (const [level, capacity, nextLevel, nextIncrease] of ORIGINAL_SHIP_CAPACITY_EVIDENCE) {
    add(level, capacity);
    if (nextLevel > level + 1) add(nextLevel - 1, capacity);
    add(nextLevel, capacity + nextIncrease);
  }
  return [...values.entries()].sort(([left], [right]) => left - right);
})();

export type FleetCapacityKind = "carrier" | "ship";

export type FleetCapacityTrack = {
  natural: number;
  skillBonus: number;
  purchasedExpansions: number;
  purchasedBonus: number;
  total: number;
  expansionSize: number;
  maximumPurchasableExpansions: number;
  nextUnlockLevel: number | null;
  nextUnlockAmount: number | null;
};

export type FleetCapacity = {
  ruleVersion: typeof FLEET_CAPACITY_RULE_VERSION;
  commanderLevel: number;
  carrier: FleetCapacityTrack;
  ship: FleetCapacityTrack;
};

function requireLevel(level: number): void {
  if (!Number.isSafeInteger(level)
    || level < 1
    || level > protocolSeason1Rules.maximumCommanderLevel) {
    throw new RangeError(
      `Commander level must be from 1 to ${protocolSeason1Rules.maximumCommanderLevel}`
    );
  }
}

function requireSkillLevel(level: number, label: string): void {
  if (!Number.isSafeInteger(level) || level < 0 || level > 10) {
    throw new RangeError(`${label} must be from 0 to 10`);
  }
}

function requireExpansionCount(count: number, label: string): void {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`);
  }
}

function originalCarrierNaturalCapacityAtLevel(level: number): number {
  let capacity = 1;
  while (Math.floor(3 * (capacity + 1) * (capacity - 1) / 8) + 2 <= level) {
    capacity += 1;
  }
  return capacity;
}

function originalShipNaturalCapacityAtLevel(level: number): number {
  const upperIndex = ORIGINAL_SHIP_CAPACITY_KNOTS.findIndex(([anchorLevel]) => anchorLevel >= level);
  if (upperIndex === -1) {
    const [lastLevel, lastCapacity] = ORIGINAL_SHIP_CAPACITY_KNOTS.at(-1)!;
    // Continue the observed L1000-L2000 average slope, retaining the original
    // five-ship unlock granularity instead of inventing new late-game knots.
    const extrapolatedSteps = Math.floor((level - lastLevel) * 4_365 / 5_000);
    return lastCapacity + extrapolatedSteps * 5;
  }
  if (upperIndex <= 0) return ORIGINAL_SHIP_CAPACITY_KNOTS[0]![1];
  const upper = ORIGINAL_SHIP_CAPACITY_KNOTS[upperIndex]!;
  if (upper[0] === level) return upper[1];
  const lower = ORIGINAL_SHIP_CAPACITY_KNOTS[upperIndex - 1]!;
  const distance = upper[0] - lower[0];
  const progress = level - lower[0];
  const interpolated = lower[1] + Math.floor((upper[1] - lower[1]) * progress / distance / 5) * 5;
  return Math.min(interpolated, upper[1]);
}

export function carrierNaturalCapacityAtLevel(level: number): number {
  requireLevel(level);
  return originalCarrierNaturalCapacityAtLevel(commanderNaturalGrowthLevel(level)) * NATURAL_CAPACITY_MULTIPLIER;
}

export function shipNaturalCapacityAtLevel(level: number): number {
  requireLevel(level);
  return originalShipNaturalCapacityAtLevel(commanderNaturalGrowthLevel(level)) * NATURAL_CAPACITY_MULTIPLIER;
}

function nextNaturalIncrease(
  level: number,
  current: number,
  calculate: (candidate: number) => number
): { nextUnlockLevel: number | null; nextUnlockAmount: number | null } {
  for (let candidate = level + 1; candidate <= protocolSeason1Rules.maximumCommanderLevel; candidate += 1) {
    const capacity = calculate(candidate);
    if (capacity > current) {
      return { nextUnlockLevel: candidate, nextUnlockAmount: capacity - current };
    }
  }
  return { nextUnlockLevel: null, nextUnlockAmount: null };
}

export function fleetCapacityAtLevel(input: {
  commanderLevel: number;
  supremeCommandLevel: number;
  aquadronLevel: number;
  purchasedCarrierExpansions: number;
  purchasedShipExpansions: number;
}): FleetCapacity {
  requireLevel(input.commanderLevel);
  requireSkillLevel(input.supremeCommandLevel, "Supreme Command level");
  requireSkillLevel(input.aquadronLevel, "Aquadron level");
  const carrierNatural = carrierNaturalCapacityAtLevel(input.commanderLevel);
  const shipNatural = shipNaturalCapacityAtLevel(input.commanderLevel);
  const maximumCarrierExpansions = carrierNatural / CARRIER_EXPANSION_SIZE;
  // Double the purchasable item count after rounding to whole expanders.
  const maximumShipExpansions = 2 * Math.floor(shipNatural / SHIP_EXPANSION_SIZE);
  requireExpansionCount(
    input.purchasedCarrierExpansions,
    "Purchased carrier expansions"
  );
  requireExpansionCount(
    input.purchasedShipExpansions,
    "Purchased ship expansions"
  );
  const carrierSkillBonus = input.supremeCommandLevel;
  const shipSkillBonus = input.aquadronLevel * SHIP_EXPANSION_SIZE;
  // Expansion items are permanent account property, but only the amount that
  // the current natural allowance could sell is active. This mirrors planet
  // expansion licenses and keeps a season-level reset from inflating the
  // current production ceiling while preserving every purchased item.
  const carrierPurchasedBonus = Math.min(
    input.purchasedCarrierExpansions,
    maximumCarrierExpansions
  ) * CARRIER_EXPANSION_SIZE;
  const shipPurchasedBonus = Math.min(
    input.purchasedShipExpansions,
    maximumShipExpansions
  ) * SHIP_EXPANSION_SIZE;
  return {
    ruleVersion: FLEET_CAPACITY_RULE_VERSION,
    commanderLevel: input.commanderLevel,
    carrier: {
      natural: carrierNatural,
      skillBonus: carrierSkillBonus,
      purchasedExpansions: input.purchasedCarrierExpansions,
      purchasedBonus: carrierPurchasedBonus,
      total: carrierNatural + carrierSkillBonus + carrierPurchasedBonus,
      expansionSize: CARRIER_EXPANSION_SIZE,
      maximumPurchasableExpansions: maximumCarrierExpansions,
      ...nextNaturalIncrease(
        input.commanderLevel,
        carrierNatural,
        carrierNaturalCapacityAtLevel
      )
    },
    ship: {
      natural: shipNatural,
      skillBonus: shipSkillBonus,
      purchasedExpansions: input.purchasedShipExpansions,
      purchasedBonus: shipPurchasedBonus,
      total: shipNatural + shipSkillBonus + shipPurchasedBonus,
      expansionSize: SHIP_EXPANSION_SIZE,
      maximumPurchasableExpansions: maximumShipExpansions,
      ...nextNaturalIncrease(
        input.commanderLevel,
        shipNatural,
        shipNaturalCapacityAtLevel
      )
    }
  };
}
