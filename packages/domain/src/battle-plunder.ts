export type BattlePlunderResources = {
  metal: number;
  gas: number;
  crystal: number;
};

export type BattlePlunderFleet = {
  fleetId: string;
  playerId: string;
  availableTonnage: number;
};

export type BattlePlunderPlan = {
  total: BattlePlunderResources;
  planetAfter: BattlePlunderResources;
  fleets: Array<{
    fleetId: string;
    playerId: string;
    resources: BattlePlunderResources;
  }>;
};

const resourceKeys = ["metal", "gas", "crystal"] as const;

function assertCount(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`);
  }
}

function emptyResources(): BattlePlunderResources {
  return { metal: 0, gas: 0, crystal: 0 };
}

/**
 * Uses largest remainders so integer allocations stay proportional, exact,
 * deterministic, and safe for PostgreSQL integer-sized resource quantities.
 */
function apportion(total: number, weights: readonly number[]): number[] {
  assertCount(total, "plunder total");
  weights.forEach((weight, index) => assertCount(weight, `plunder weight ${index}`));
  const weightTotal = weights.reduce((sum, weight) => sum + BigInt(weight), 0n);
  if (total === 0 || weightTotal === 0n) return weights.map(() => 0);
  if (BigInt(total) > weightTotal) throw new RangeError("plunder total exceeds allocation weights");

  const shares = weights.map((weight, index) => {
    const numerator = BigInt(total) * BigInt(weight);
    return {
      index,
      value: Number(numerator / weightTotal),
      remainder: numerator % weightTotal,
      limit: weight
    };
  });
  let unassigned = total - shares.reduce((sum, share) => sum + share.value, 0);
  for (const share of [...shares].sort((left, right) => {
    if (left.remainder === right.remainder) return left.index - right.index;
    return left.remainder > right.remainder ? -1 : 1;
  })) {
    if (unassigned === 0) break;
    if (share.value >= share.limit) continue;
    share.value += 1;
    unassigned -= 1;
  }
  if (unassigned !== 0) throw new Error("Unable to apportion battle plunder exactly");
  return shares.sort((left, right) => left.index - right.index).map((share) => share.value);
}

export function planBattlePlunder(input: {
  inventory: BattlePlunderResources;
  capacity: BattlePlunderResources;
  fleets: readonly BattlePlunderFleet[];
}): BattlePlunderPlan {
  for (const key of resourceKeys) {
    assertCount(input.inventory[key], `${key} inventory`);
    assertCount(input.capacity[key], `${key} capacity`);
  }
  const fleetIds = new Set<string>();
  for (const fleet of input.fleets) {
    if (!fleet.fleetId || !fleet.playerId) throw new RangeError("Plunder fleet identity is required");
    if (fleetIds.has(fleet.fleetId)) throw new RangeError(`Duplicate plunder fleet: ${fleet.fleetId}`);
    fleetIds.add(fleet.fleetId);
    assertCount(fleet.availableTonnage, `available tonnage for ${fleet.fleetId}`);
  }

  const eligibleFleets = input.fleets.filter((fleet) => fleet.availableTonnage > 0);
  const lootable = resourceKeys.map((key) => Math.max(
    0,
    input.inventory[key] - Math.ceil(input.capacity[key] / 2)
  ));
  const lootableTotal = lootable.reduce((sum, count) => sum + BigInt(count), 0n);
  const availableTonnage = eligibleFleets.reduce(
    (sum, fleet) => sum + BigInt(fleet.availableTonnage),
    0n
  );
  const plunderCount = Number(lootableTotal < availableTonnage ? lootableTotal : availableTonnage);
  if (plunderCount === 0) {
    return { total: emptyResources(), planetAfter: { ...input.inventory }, fleets: [] };
  }

  const resourceShares = apportion(plunderCount, lootable);
  const total = Object.fromEntries(resourceKeys.map((key, index) => [
    key,
    resourceShares[index] ?? 0
  ])) as BattlePlunderResources;
  const remaining = { ...total };
  const fleetQuotas = apportion(
    plunderCount,
    eligibleFleets.map((fleet) => fleet.availableTonnage)
  );
  const fleets = eligibleFleets.flatMap((fleet, index) => {
    const quota = fleetQuotas[index] ?? 0;
    if (quota === 0) return [];
    const shares = apportion(quota, resourceKeys.map((key) => remaining[key]));
    const resources = Object.fromEntries(resourceKeys.map((key, resourceIndex) => {
      const count = shares[resourceIndex] ?? 0;
      remaining[key] -= count;
      return [key, count];
    })) as BattlePlunderResources;
    return [{ fleetId: fleet.fleetId, playerId: fleet.playerId, resources }];
  });
  if (resourceKeys.some((key) => remaining[key] !== 0)) {
    throw new Error("Battle plunder allocation did not consume the planned resources");
  }
  return {
    total,
    planetAfter: Object.fromEntries(resourceKeys.map((key) => [
      key,
      input.inventory[key] - total[key]
    ])) as BattlePlunderResources,
    fleets
  };
}
