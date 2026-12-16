import {
  mothershipRules,
  type MothershipModuleType
} from "@gofa/content/mothership-rules";
import {
  structureFunctionItems,
  type BlueprintType
} from "@gofa/content/structure-function-rules";
import { createRandom } from "./random.js";

export type HarborPosture = "sheltered" | "defending";
export type { MothershipModuleType };

export type MothershipUpgradeQuote = {
  moduleType: MothershipModuleType;
  targetLevel: number;
  cost: { metal: number; gas: number; crystal: number };
  godstones: { redGodstone: number; yellowGodstone: number; blueGodstone: number };
  durationMs: number;
  ruleVersion: string;
};

export type MothershipLocation =
  | { kind: "anchored"; anchoragePlanetId: string }
  | { kind: "jumping" }
  | { kind: "evacuating" }
  | { kind: "evacuation_wait" }
  | { kind: "exiled" };

export type ShieldState =
  | { kind: "inactive"; cooldownEndsAtMs: number | null }
  | { kind: "preparing"; activatesAtMs: number }
  | { kind: "active"; endsAtMs: number };

export interface MothershipState {
  ownerId: string;
  coreLevel: number;
  harborLevel: number;
  shieldLevel: number;
  location: MothershipLocation;
  jumpCooldownEndsAtMs: number | null;
  harbor: {
    posture: HarborPosture;
    pendingTransition: { targetPosture: HarborPosture; dueAtMs: number } | null;
    usedBerthPoints: number;
  };
  shield: ShieldState;
  recoveryProtectionEndsAtMs: number | null;
}

export type MothershipErrorCode =
  | "MOTHERSHIP_NOT_ANCHORED"
  | "MOTHERSHIP_SOURCE_NOT_OWNED"
  | "MOTHERSHIP_DESTINATION_SAME"
  | "MOTHERSHIP_DESTINATION_NOT_OWNED"
  | "MOTHERSHIP_SOURCE_IN_COMBAT"
  | "MOTHERSHIP_DESTINATION_IN_COMBAT"
  | "MOTHERSHIP_JUMP_COOLDOWN"
  | "HARBOR_ACTIVE_COMBAT"
  | "HARBOR_CAPACITY_EXCEEDED"
  | "HARBOR_FLEET_NOT_OWNED"
  | "HARBOR_FLEET_NOT_AT_ANCHORAGE"
  | "HARBOR_FLEET_NOT_IDLE"
  | "SHIELD_COOLDOWN"
  | "SHIELD_ALREADY_ACTIVE"
  | "RECOVERY_POOL_EMPTY";

export type DomainResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: MothershipErrorCode };

export interface MothershipPlanet {
  id: string;
  ownerId: string | null;
  isInActiveCombat: boolean;
}

export interface DockableFleet {
  id: string;
  ownerId: string;
  planetId: string | null;
  status: "idle" | "resolving" | "traveling" | "docked";
  carrierModel: string;
  fighters: number;
  bombers: number;
  troops: number;
  unknownShips: number;
}

export interface RecoveryCandidate {
  id: string;
  x: number;
  y: number;
  ownerId: string | null;
  isOrdinary: boolean;
  controllerAllianceId: string | null;
  isInActiveCombat: boolean;
  hasHostileInbound: boolean;
  hasEspionageInbound: boolean;
}

export interface ReturnPlanet {
  id: string;
  ownerId: string | null;
  x: number;
  y: number;
  isEligible: boolean;
}

function success<T>(value: T): DomainResult<T> {
  return { ok: true, value };
}

function failure(code: MothershipErrorCode): DomainResult<never> {
  return { ok: false, code };
}

function anchoredPlanetId(mothership: MothershipState): string | null {
  return mothership.location.kind === "anchored" ? mothership.location.anchoragePlanetId : null;
}

function isOwnedEligiblePlanet(planet: ReturnPlanet, ownerId: string): boolean {
  return planet.ownerId === ownerId && planet.isEligible;
}

export function mothershipCapacityForLevel(level: number): number {
  assertMothershipLevel(level);
  const capacity = mothershipRules.harborCapacity;
  return capacity.quadratic * level * level + capacity.linear * level + capacity.constant;
}

function assertMothershipLevel(level: number): void {
  if (!Number.isInteger(level) || level < 1 || level > mothershipRules.maximumLevel) {
    throw new RangeError(`Mothership level must be between 1 and ${mothershipRules.maximumLevel}`);
  }
}

export function mothershipShieldPreparationMs(level: number): number {
  assertMothershipLevel(level);
  return mothershipRules.shieldPreparationMs
    - (level - 1) * mothershipRules.shieldPreparationReductionPerLevelMs;
}

export function reconcileMothershipShieldAt(
  shield: ShieldState,
  nowMs: number
): ShieldState {
  if (shield.kind === "inactive") return shield;
  if (shield.kind === "preparing") {
    if (nowMs < shield.activatesAtMs) return shield;
    const endsAtMs = shield.activatesAtMs + mothershipRules.shieldMaximumActiveMs;
    if (nowMs < endsAtMs) return { kind: "active", endsAtMs };
    return {
      kind: "inactive",
      cooldownEndsAtMs: endsAtMs + mothershipRules.shieldCooldownMs
    };
  }
  if (nowMs < shield.endsAtMs) return shield;
  return {
    kind: "inactive",
    cooldownEndsAtMs: shield.endsAtMs + mothershipRules.shieldCooldownMs
  };
}

export function isMothershipShieldEffectiveAt(input: {
  state: "inactive" | "preparing" | "active";
  activatesAtMs: number | null;
  endsAtMs: number | null;
}, nowMs: number): boolean {
  const shield: ShieldState = input.state === "preparing" && input.activatesAtMs !== null
    ? { kind: "preparing", activatesAtMs: input.activatesAtMs }
    : input.state === "active" && input.endsAtMs !== null
      ? { kind: "active", endsAtMs: input.endsAtMs }
      : { kind: "inactive", cooldownEndsAtMs: null };
  return reconcileMothershipShieldAt(shield, nowMs).kind === "active";
}

export function mothershipDefensePpm(level: number): number {
  assertMothershipLevel(level);
  return 1_000_000 + level * mothershipRules.defenseSupportPpmPerLevel;
}

export function mothershipBlueprintDurationPpm(level: number): number {
  assertMothershipLevel(level);
  return 1_000_000 - (level - 1) * mothershipRules.blueprintDurationReductionPpmPerLevel;
}

export function mothershipBlueprintQueueCount(level: number): number {
  assertMothershipLevel(level);
  return [...mothershipRules.blueprintQueues].reverse()
    .find((stage) => level >= stage.minimumLevel)!.count;
}

export function mothershipBlueprintMinimumLevel(blueprintType: BlueprintType): number {
  return mothershipRules.blueprintMinimumModuleLevel[blueprintType];
}

export function quoteMothershipBlueprintResearch(input: {
  blueprintType: BlueprintType;
  moduleLevel: number;
}) {
  assertMothershipLevel(input.moduleLevel);
  const minimumModuleLevel = mothershipBlueprintMinimumLevel(input.blueprintType);
  if (input.moduleLevel < minimumModuleLevel) {
    throw new RangeError("Blueprint research requires a higher mothership module level");
  }
  return {
    blueprintType: input.blueprintType,
    minimumModuleLevel,
    durationMs: Math.ceil(
      structureFunctionItems[input.blueprintType].durationMs
      * mothershipBlueprintDurationPpm(input.moduleLevel)
      / 1_000_000
    ),
    ruleVersion: mothershipRules.ruleVersion
  };
}

export function quoteMothershipUpgrade(input: {
  moduleType: MothershipModuleType;
  currentLevel: number;
  coreLevel: number;
}): MothershipUpgradeQuote {
  assertMothershipLevel(input.currentLevel);
  assertMothershipLevel(input.coreLevel);
  if (input.currentLevel >= mothershipRules.maximumLevel) {
    throw new RangeError("Mothership module is already at maximum level");
  }
  if (input.moduleType === "core" && input.currentLevel !== input.coreLevel) {
    throw new RangeError("Core refit level must match the mothership core level");
  }
  const targetLevel = input.currentLevel + 1;
  if (input.moduleType !== "core" && targetLevel > input.coreLevel) {
    throw new RangeError("Mothership module cannot exceed core level");
  }
  const rule = mothershipRules.refit[input.moduleType];
  const milestoneCount = targetLevel % 5 === 0 ? targetLevel / 5 : 0;
  const godstones = { redGodstone: 0, yellowGodstone: 0, blueGodstone: 0 };
  if (rule.godstones === "all") {
    godstones.redGodstone = milestoneCount;
    godstones.yellowGodstone = milestoneCount;
    godstones.blueGodstone = milestoneCount;
  } else if (milestoneCount > 0) {
    godstones[rule.godstones] = milestoneCount;
  }
  return {
    moduleType: input.moduleType,
    targetLevel,
    cost: {
      metal: rule.metal * targetLevel * targetLevel,
      gas: rule.gas * targetLevel * targetLevel,
      crystal: rule.crystal * targetLevel * targetLevel
    },
    godstones,
    durationMs: rule.durationSeconds * targetLevel * 1_000,
    ruleVersion: mothershipRules.ruleVersion
  };
}

export function calculateBerthCost(input: Omit<DockableFleet, "id" | "ownerId" | "planetId" | "status">): number {
  const counts = [input.fighters, input.bombers, input.troops, input.unknownShips];
  if (counts.some((count) => !Number.isInteger(count) || count < 0)) {
    throw new RangeError("Fleet composition counts must be non-negative integers");
  }
  const carrierCost = mothershipRules.carrierBaseBerthCost[
    input.carrierModel as keyof typeof mothershipRules.carrierBaseBerthCost
  ] ?? mothershipRules.unknownCarrierBaseBerthCost;
  return carrierCost
    + Math.ceil(input.fighters / 10)
    + Math.ceil(input.bombers / 5)
    + Math.ceil(input.troops / 20)
    + Math.ceil(input.unknownShips / 5);
}

export function jumpMothership(input: {
  mothership: MothershipState;
  planets: readonly MothershipPlanet[];
  destinationPlanetId: string;
  nowMs: number;
}): DomainResult<MothershipState> {
  const sourcePlanetId = anchoredPlanetId(input.mothership);
  if (sourcePlanetId === null) return failure("MOTHERSHIP_NOT_ANCHORED");

  const source = input.planets.find((planet) => planet.id === sourcePlanetId);
  if (source?.ownerId !== input.mothership.ownerId) return failure("MOTHERSHIP_SOURCE_NOT_OWNED");
  if (input.destinationPlanetId === sourcePlanetId) return failure("MOTHERSHIP_DESTINATION_SAME");

  const destination = input.planets.find((planet) => planet.id === input.destinationPlanetId);
  if (destination?.ownerId !== input.mothership.ownerId) return failure("MOTHERSHIP_DESTINATION_NOT_OWNED");
  if (source.isInActiveCombat) return failure("MOTHERSHIP_SOURCE_IN_COMBAT");
  if (destination.isInActiveCombat) return failure("MOTHERSHIP_DESTINATION_IN_COMBAT");
  if ((input.mothership.jumpCooldownEndsAtMs ?? 0) > input.nowMs) {
    return failure("MOTHERSHIP_JUMP_COOLDOWN");
  }

  const shield = input.mothership.shield.kind === "active"
    ? { kind: "inactive" as const, cooldownEndsAtMs: input.nowMs + mothershipRules.shieldCooldownMs }
    : input.mothership.shield.kind === "preparing"
      ? { kind: "inactive" as const, cooldownEndsAtMs: null }
      : input.mothership.shield;
  return success({
    ...input.mothership,
    location: { kind: "anchored", anchoragePlanetId: destination.id },
    jumpCooldownEndsAtMs: input.nowMs + mothershipRules.voluntaryJumpCooldownMs,
    harbor: { ...input.mothership.harbor, posture: "sheltered", pendingTransition: null },
    shield,
    recoveryProtectionEndsAtMs: null
  });
}

export function requestHarborPosture(input: {
  mothership: MothershipState;
  targetPosture: HarborPosture;
  nowMs: number;
  isAnchorageInCombat: boolean;
}): DomainResult<MothershipState> {
  if (input.isAnchorageInCombat) return failure("HARBOR_ACTIVE_COMBAT");
  if (anchoredPlanetId(input.mothership) === null) return failure("MOTHERSHIP_NOT_ANCHORED");

  const pending = input.mothership.harbor.pendingTransition;
  if (pending?.targetPosture === input.targetPosture) return success(input.mothership);
  if (input.targetPosture === input.mothership.harbor.posture) {
    return success({
      ...input.mothership,
      harbor: { ...input.mothership.harbor, pendingTransition: null }
    });
  }
  return success({
    ...input.mothership,
    harbor: {
      ...input.mothership.harbor,
      pendingTransition: {
        targetPosture: input.targetPosture,
        dueAtMs: input.nowMs + mothershipRules.harborPostureTransitionMs
      }
    }
  });
}

export function completeDueHarborPosture(input: {
  mothership: MothershipState;
  nowMs: number;
  isAnchorageInCombat: boolean;
}): DomainResult<MothershipState> {
  const pending = input.mothership.harbor.pendingTransition;
  if (pending === null || pending.dueAtMs > input.nowMs || input.isAnchorageInCombat) {
    return success(input.mothership);
  }
  return success({
    ...input.mothership,
    harbor: { ...input.mothership.harbor, posture: pending.targetPosture, pendingTransition: null }
  });
}

export function prepareShield(input: { mothership: MothershipState; nowMs: number }): DomainResult<MothershipState> {
  if (anchoredPlanetId(input.mothership) === null) return failure("MOTHERSHIP_NOT_ANCHORED");
  if (input.mothership.shield.kind === "active") return failure("SHIELD_ALREADY_ACTIVE");
  if (input.mothership.shield.kind === "inactive"
    && (input.mothership.shield.cooldownEndsAtMs ?? 0) > input.nowMs) return failure("SHIELD_COOLDOWN");
  if (input.mothership.shield.kind === "preparing") return success(input.mothership);
  return success({
    ...input.mothership,
    shield: {
      kind: "preparing",
      activatesAtMs: input.nowMs + mothershipShieldPreparationMs(input.mothership.shieldLevel)
    }
  });
}

export function activateDueShield(input: {
  mothership: MothershipState;
  nowMs: number;
  anchorageStillOwned: boolean;
}): DomainResult<MothershipState> {
  if (input.mothership.shield.kind !== "preparing"
    || input.mothership.shield.activatesAtMs > input.nowMs) return success(input.mothership);
  if (anchoredPlanetId(input.mothership) === null) return failure("MOTHERSHIP_NOT_ANCHORED");
  if (!input.anchorageStillOwned) {
    return success({
      ...input.mothership,
      location: { kind: "evacuating" },
      shield: { kind: "inactive", cooldownEndsAtMs: null }
    });
  }
  return success({
    ...input.mothership,
    shield: reconcileMothershipShieldAt(input.mothership.shield, input.nowMs)
  });
}

export function endShield(input: { mothership: MothershipState; nowMs: number }): DomainResult<MothershipState> {
  if (input.mothership.shield.kind === "active") {
    return success({
      ...input.mothership,
      shield: { kind: "inactive", cooldownEndsAtMs: input.nowMs + mothershipRules.shieldCooldownMs }
    });
  }
  if (input.mothership.shield.kind === "preparing") {
    return success({ ...input.mothership, shield: { kind: "inactive", cooldownEndsAtMs: null } });
  }
  return success(input.mothership);
}

export function dockFleet(input: {
  mothership: MothershipState;
  fleet: DockableFleet;
  isAnchorageInCombat: boolean;
}): DomainResult<{ berthCost: number; ruleVersion: string; mothership: MothershipState }> {
  const anchoragePlanetId = anchoredPlanetId(input.mothership);
  if (anchoragePlanetId === null) return failure("MOTHERSHIP_NOT_ANCHORED");
  if (input.isAnchorageInCombat) return failure("HARBOR_ACTIVE_COMBAT");
  if (input.fleet.ownerId !== input.mothership.ownerId) return failure("HARBOR_FLEET_NOT_OWNED");
  if (input.fleet.planetId !== anchoragePlanetId) return failure("HARBOR_FLEET_NOT_AT_ANCHORAGE");
  if (input.fleet.status !== "idle") return failure("HARBOR_FLEET_NOT_IDLE");

  const berthCost = calculateBerthCost(input.fleet);
  if (input.mothership.harbor.usedBerthPoints + berthCost > mothershipCapacityForLevel(input.mothership.harborLevel)) {
    return failure("HARBOR_CAPACITY_EXCEEDED");
  }
  return success({
    berthCost,
    ruleVersion: mothershipRules.ruleVersion,
    mothership: {
      ...input.mothership,
      harbor: {
        ...input.mothership.harbor,
        usedBerthPoints: input.mothership.harbor.usedBerthPoints + berthCost
      }
    }
  });
}

export function filterRecoveryCandidates(input: {
  candidates: readonly RecoveryCandidate[];
  lastLostAnchorage: { x: number; y: number; lostAtMs: number } | null;
  nowMs: number;
}): RecoveryCandidate[] {
  const exclusionActive = input.lastLostAnchorage !== null
    && input.nowMs < input.lastLostAnchorage.lostAtMs + mothershipRules.recoveryExclusionDurationMs;
  return input.candidates.filter((candidate) => {
    if (candidate.ownerId !== null || !candidate.isOrdinary || candidate.controllerAllianceId !== null
      || candidate.isInActiveCombat || candidate.hasHostileInbound || candidate.hasEspionageInbound) return false;
    if (!exclusionActive || input.lastLostAnchorage === null) return true;
    return Math.hypot(candidate.x - input.lastLostAnchorage.x, candidate.y - input.lastLostAnchorage.y)
      > mothershipRules.recoveryExclusionRadius;
  });
}

export function selectRecoveryCandidate(
  candidates: readonly RecoveryCandidate[],
  seed: string
): DomainResult<RecoveryCandidate> {
  if (candidates.length === 0) return failure("RECOVERY_POOL_EMPTY");
  const orderedCandidates = [...candidates].sort((left, right) => (
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0
  ));
  return success(createRandom(seed).pick(orderedCandidates));
}

export function cancelRecoveryProtection(input: {
  mothership: MothershipState;
  reason: "manual" | "jump" | "hostile-command";
  commandCommitted: boolean;
}): DomainResult<MothershipState> {
  if (input.reason === "hostile-command" && !input.commandCommitted) return success(input.mothership);
  return success({ ...input.mothership, recoveryProtectionEndsAtMs: null });
}

export function expireRecoveryProtection(input: {
  mothership: MothershipState;
  nowMs: number;
}): DomainResult<MothershipState> {
  if (input.mothership.recoveryProtectionEndsAtMs === null
    || input.mothership.recoveryProtectionEndsAtMs > input.nowMs) return success(input.mothership);
  return success({ ...input.mothership, recoveryProtectionEndsAtMs: null });
}

export function resolveForcedReturnDestination(input: {
  ownerId: string;
  originPlanetId: string | null;
  currentPosition: { x: number; y: number };
  planets: readonly ReturnPlanet[];
}): { kind: "return"; destinationPlanetId: string } | { kind: "soft_destroy" } {
  let nearest: ReturnPlanet | undefined;
  let nearestDistanceSquared = Number.POSITIVE_INFINITY;
  for (const planet of input.planets) {
    if (!isOwnedEligiblePlanet(planet, input.ownerId)) continue;
    if (planet.id === input.originPlanetId) {
      return { kind: "return", destinationPlanetId: planet.id };
    }
    const dx = planet.x - input.currentPosition.x;
    const dy = planet.y - input.currentPosition.y;
    const distanceSquared = dx * dx + dy * dy;
    if (distanceSquared < nearestDistanceSquared
      || (distanceSquared === nearestDistanceSquared && nearest !== undefined && planet.id < nearest.id)) {
      nearest = planet;
      nearestDistanceSquared = distanceSquared;
    }
  }
  return nearest
    ? { kind: "return", destinationPlanetId: nearest.id }
    : { kind: "soft_destroy" };
}
