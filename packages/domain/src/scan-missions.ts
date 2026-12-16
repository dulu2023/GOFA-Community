import {
  sliceStructureFunctionRules,
  type BlueprintType,
  type GodstoneType
} from "@gofa/content/structure-function-rules";
import {
  playtestScanMissionDurationMs,
  scanMissionBlueprintChancePpm,
  scanMissionGodstoneChancePpm,
  scanMissionResourceAmount,
  selectScanMissionCatalogEntry,
  type ScanMissionCatalogEntry
} from "./scan-mission-catalog.js";
import { createRandom } from "./random.js";
import type { MissionReport } from '@gofa/contracts';

// Move only this mission's cargo to losses. Previously awarded account items
// are independent of return cargo and must remain in the outcome unchanged.
export function loseScanMissionResources(outcome: NonNullable<MissionReport['rewardOutcome']> | null): NonNullable<MissionReport['rewardOutcome']> | null {
  if (!outcome) return null;
  return {
    ...outcome,
    loaded: {metal: 0, gas: 0, crystal: 0},
    lost: {
      metal: outcome.lost.metal + outcome.loaded.metal,
      gas: outcome.lost.gas + outcome.loaded.gas,
      crystal: outcome.lost.crystal + outcome.loaded.crystal
    }
  };
}

export type ScanType = "quick" | "deep";
export function isScanMissionDispatchable(mission: {status: string; retryable?: boolean}): boolean {
  return mission.status === "discovered" || (mission.status === "failed" && mission.retryable === true);
}
// Chinese client task list: newly discovered tasks are retained for two days.
export const SCAN_MISSION_RETENTION_MS = 2 * 24 * 60 * 60 * 1_000;
export function scanMissionDeadline(discoveredAt: string | Date): number {
  return new Date(discoveredAt).getTime() + SCAN_MISSION_RETENTION_MS;
}
export function canFinishScanMission(discoveredAt: string | Date, now: number, outboundMs: number, executionMs: number): boolean {
  const deadline = scanMissionDeadline(discoveredAt);
  return now < deadline && now + outboundMs + executionMs <= deadline;
}
export type ScanMissionKind = "resource" | "pirate" | "special";
export type ScanMissionReward = {
  resources: { metal: number; gas: number; crystal: number };
  credits: number;
  godstone: GodstoneType | null;
  blueprint: BlueprintType | null;
};

export type GeneratedScanMission = {
  kind: ScanMissionKind;
  durationMs: number;
  catalog: ScanMissionCatalogEntry & { runtimeDurationMs: number };
  reward: ScanMissionReward;
};

// Frozen catalog keys distinguish new three-type enemies from existing missions.
// No schema extension: old clients can still read the catalog string unchanged.
export function scanMissionEnemyShips(catalog: Pick<ScanMissionCatalogEntry,'catalogKey'|'enemyMk1'|'enemyMk2'> | null | undefined): Record<string,number> {
  if(!catalog)return {};
  const mixed=catalog.catalogKey.endsWith(':enemy-v2');
  return {
    ...(catalog.enemyMk1?{fighter:catalog.enemyMk1,...(mixed?{bomber:catalog.enemyMk1,interceptor:catalog.enemyMk1}:{})}:{}),
    ...(catalog.enemyMk2?{fighterMk2:catalog.enemyMk2,...(mixed?{bomberMk2:catalog.enemyMk2,interceptorMk2:catalog.enemyMk2}:{})}:{})
  };
}

const MK2_BLUEPRINT_REWARDS = [
  "fighterMk2Blueprint",
  "bomberMk2Blueprint",
  "interceptorMk2Blueprint",
  "freighterMk2Blueprint",
  "carrierMk2Blueprint"
] as const satisfies readonly BlueprintType[];

// Playtest rarity choice; the archive does not specify blueprint-type weights.
// Conditional on a blueprint drop: 10% carrier Mk III, 90% equally split Mk II.
const CARRIER_MK3_BLUEPRINT_SHARE_PPM = 100_000;

function blueprintRewardForCatalogEntry(
  catalogEntry: ScanMissionCatalogEntry,
  seed: string
): BlueprintType | null {
  const chancePpm = scanMissionBlueprintChancePpm(catalogEntry);
  if (chancePpm === 0) return null;
  const random = createRandom(`scan-mission-blueprint-2:${catalogEntry.catalogKey}:${seed}`);
  if (random.next() * 1_000_000 >= chancePpm) return null;
  if (random.next() * 1_000_000 < CARRIER_MK3_BLUEPRINT_SHARE_PPM) return "carrierMk3Blueprint";
  return random.pick(MK2_BLUEPRINT_REWARDS);
}

function godstoneRewardForCatalogEntry(catalogEntry: ScanMissionCatalogEntry, seed: string): GodstoneType | null {
  const chancePpm = scanMissionGodstoneChancePpm(catalogEntry);
  if (!chancePpm) return null;
  const random = createRandom(`scan-mission-godstone-2:${catalogEntry.catalogKey}:${seed}`);
  if (random.next() * 1_000_000 >= chancePpm) return null;
  return random.pick(['redGodstone', 'yellowGodstone', 'blueGodstone'] as const);
}

function resourceRewardForCatalogEntry(catalogEntry: ScanMissionCatalogEntry, seed: string): ScanMissionReward['resources'] {
  const resources = {metal: 0, gas: 0, crystal: 0};
  const amount = scanMissionResourceAmount(catalogEntry);
  if (amount) {
    const random = createRandom(`scan-mission-resource-2:${catalogEntry.catalogKey}:${seed}`);
    resources[random.pick(['metal', 'gas', 'crystal'] as const)] = amount;
  }
  return resources;
}

export type ScanCapacity = {
  level: number;
  slotCount: number;
  nextSlotLevel: number | null;
};

export function scanCapacityForLevel(level: number): number {
  const clampedLevel = Math.max(1, level);
  return [...sliceStructureFunctionRules.scanMissionCapacityStages]
    .reverse()
    .find((stage) => clampedLevel >= stage.minimumLevel)!.slotCount;
}

export function scanCapacity(level: number): ScanCapacity {
  const slotCount = scanCapacityForLevel(level);
  const next = sliceStructureFunctionRules.scanMissionCapacityStages
    .find((stage) => stage.minimumLevel > level);
  return { level, slotCount, nextSlotLevel: next?.minimumLevel ?? null };
}

export function generateScanMission(input: {
  scanType: ScanType;
  seed: string;
  scanLevel: number;
}): GeneratedScanMission {
  if (!Number.isInteger(input.scanLevel) || input.scanLevel < 1) {
    throw new RangeError("Scan level must be a positive integer");
  }
  const catalogEntry = selectScanMissionCatalogEntry(input);
  const runtimeDurationMs = playtestScanMissionDurationMs(catalogEntry.canonicalDurationMs);
  const blueprint = blueprintRewardForCatalogEntry(catalogEntry, input.seed);
  return {
    kind: catalogEntry.skullCount === 0 ? "resource" : "pirate",
    durationMs: runtimeDurationMs,
    catalog: { ...catalogEntry, catalogKey:catalogEntry.catalogKey+(catalogEntry.skullCount>0?':enemy-v2':''), runtimeDurationMs },
    reward: {
      resources: resourceRewardForCatalogEntry(catalogEntry, input.seed),
      credits: catalogEntry.credits,
      godstone: godstoneRewardForCatalogEntry(catalogEntry, input.seed),
      blueprint
    }
  };
}
