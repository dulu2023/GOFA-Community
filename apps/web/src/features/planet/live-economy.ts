import type { ResourceSet } from "@gofa/contracts";

const RESOURCE_KEYS = ["metal", "gas", "crystal"] as const;
const HOUR_MS = 3_600_000;

export type LiveEconomySnapshot = {
  settledAt: string;
  inventory: ResourceSet;
  perHour: ResourceSet;
  capacity: ResourceSet;
};

export function projectLiveInventory(
  economy: LiveEconomySnapshot,
  nowMs: number
): ResourceSet {
  const settledAtMs = Date.parse(economy.settledAt);
  const elapsedMs = Number.isFinite(settledAtMs)
    ? Math.max(0, nowMs - settledAtMs)
    : 0;

  return Object.fromEntries(RESOURCE_KEYS.map((resource) => [
    resource,
    Math.min(
      economy.capacity[resource],
      economy.inventory[resource] + Math.floor(economy.perHour[resource] * elapsedMs / HOUR_MS)
    )
  ])) as ResourceSet;
}
