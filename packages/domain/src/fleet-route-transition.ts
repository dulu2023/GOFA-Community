import type { TravelLeg, TravelPlan } from "@gofa/contracts";
import {
  normalInterSystemDurationMs,
  type TravelPlanet,
  type TravelRules,
  type TravelSystem
} from "./fleet-travel.js";

export type TravelPosition = { systemId: string; x: number; y: number };

function strategyFor(legs: readonly TravelLeg[]): TravelPlan["strategy"] {
  if (legs.every((leg) => leg.mode === "local")) return "local";
  return legs.some((leg) => leg.mode === "cruise") ? "jump-then-cruise" : "alliance-jump";
}

function planFrom(legs: TravelLeg[]): TravelPlan {
  return {
    strategy: strategyFor(legs),
    legs,
    totalDurationMs: legs.reduce((total, leg) => total + leg.durationMs, 0)
  };
}

function progressAt(leg: TravelLeg, fraction: number): number {
  return leg.startProgress + (leg.endProgress - leg.startProgress) * fraction;
}

function systemById(systems: readonly TravelSystem[], systemId: string): TravelSystem {
  const system = systems.find((candidate) => candidate.id === systemId);
  if (!system) throw new Error(`Unknown travel system: ${systemId}`);
  return system;
}

export function travelPositionAt(
  plan: TravelPlan,
  elapsedMs: number,
  systems: readonly TravelSystem[]
): TravelPosition {
  let remainingElapsed = Math.max(0, Math.trunc(elapsedMs));
  for (const leg of plan.legs) {
    const from = systemById(systems, leg.fromSystemId);
    const to = systemById(systems, leg.toSystemId);
    if (remainingElapsed < leg.durationMs) {
      const fraction = leg.durationMs === 0 ? 1 : remainingElapsed / leg.durationMs;
      const progress = progressAt(leg, fraction);
      return {
        systemId: leg.fromSystemId,
        x: from.x + (to.x - from.x) * progress,
        y: from.y + (to.y - from.y) * progress
      };
    }
    remainingElapsed -= leg.durationMs;
  }

  const lastLeg = plan.legs.at(-1);
  if (!lastLeg) throw new Error("Travel plan has no route legs");
  const destination = systemById(systems, lastLeg.toSystemId);
  return { systemId: lastLeg.toSystemId, x: destination.x, y: destination.y };
}

export function buildForcedReturnTravelPlan(input: {
  currentPosition: TravelPosition;
  targetPlanetId: string;
  systems: readonly TravelSystem[];
  planets: readonly TravelPlanet[];
  travelRules: TravelRules;
  returnSpeedMultiplier: number;
}): TravelPlan {
  if (!Number.isFinite(input.returnSpeedMultiplier) || input.returnSpeedMultiplier <= 1) {
    throw new RangeError("Return speed multiplier must be greater than one");
  }
  const targetPlanet = input.planets.find((planet) => planet.id === input.targetPlanetId);
  if (!targetPlanet) throw new Error(`Unknown travel planet: ${input.targetPlanetId}`);
  const targetSystem = systemById(input.systems, targetPlanet.systemId);
  const localLeg: TravelLeg = {
    mode: "local",
    fromSystemId: targetSystem.id,
    toSystemId: targetSystem.id,
    viaPlanetId: null,
    startProgress: 0,
    endProgress: 1,
    durationMs: Math.ceil(input.travelRules.spaceLocalMs / input.returnSpeedMultiplier)
  };
  if (targetSystem.id === input.currentPosition.systemId) {
    return planFrom([localLeg]);
  }

  const normalDurationMs = normalInterSystemDurationMs(
    Math.hypot(
      targetSystem.x - input.currentPosition.x,
      targetSystem.y - input.currentPosition.y
    ),
    input.travelRules
  );
  return planFrom([{
    mode: "cruise",
    fromSystemId: input.currentPosition.systemId,
    toSystemId: targetSystem.id,
    viaPlanetId: null,
    startProgress: 0,
    endProgress: 1,
    durationMs: Math.ceil(normalDurationMs / input.returnSpeedMultiplier)
  }, localLeg]);
}

export function degradeInvalidRelayLegs(
  plan: TravelPlan,
  elapsedMs: number,
  invalidRelayPlanetIds: ReadonlySet<string>,
  jumpSpeedMultiplier: number
): { plan: TravelPlan; changed: boolean } {
  if (!Number.isFinite(jumpSpeedMultiplier) || jumpSpeedMultiplier <= 1) {
    throw new RangeError("Jump speed multiplier must be greater than one");
  }
  const elapsed = Math.max(0, Math.trunc(elapsedMs));
  const legs: TravelLeg[] = [];
  let legStartedAt = 0;
  let changed = false;

  for (const leg of plan.legs) {
    const legEndsAt = legStartedAt + leg.durationMs;
    const invalidJump = leg.mode === "jump"
      && leg.viaPlanetId !== null
      && invalidRelayPlanetIds.has(leg.viaPlanetId);

    if (!invalidJump || legEndsAt <= elapsed) {
      legs.push(leg);
    } else if (elapsed <= legStartedAt) {
      changed = true;
      legs.push({
        ...leg,
        mode: "cruise",
        viaPlanetId: null,
        durationMs: leg.durationMs * jumpSpeedMultiplier
      });
    } else {
      changed = true;
      const completedDurationMs = elapsed - legStartedAt;
      const completedFraction = leg.durationMs === 0 ? 1 : completedDurationMs / leg.durationMs;
      const currentProgress = progressAt(leg, completedFraction);
      if (completedDurationMs > 0) {
        legs.push({
          ...leg,
          durationMs: completedDurationMs,
          endProgress: currentProgress
        });
      }
      const remainingDurationMs = leg.durationMs - completedDurationMs;
      if (remainingDurationMs > 0) {
        legs.push({
          ...leg,
          mode: "cruise",
          viaPlanetId: null,
          durationMs: remainingDurationMs * jumpSpeedMultiplier,
          startProgress: currentProgress
        });
      }
    }
    legStartedAt = legEndsAt;
  }

  return changed ? { plan: planFrom(legs), changed: true } : { plan, changed: false };
}

export function buildReturnTravelPlan(
  plan: TravelPlan,
  elapsedMs: number,
  outboundJumpSpeedMultiplier: number,
  returnSpeedMultiplier: number
): TravelPlan | null {
  if (!Number.isFinite(outboundJumpSpeedMultiplier) || outboundJumpSpeedMultiplier <= 1) {
    throw new RangeError("Outbound jump speed multiplier must be greater than one");
  }
  if (!Number.isFinite(returnSpeedMultiplier) || returnSpeedMultiplier <= 1) {
    throw new RangeError("Return speed multiplier must be greater than one");
  }
  let remainingElapsed = Math.max(0, Math.trunc(elapsedMs));
  const traveled: TravelLeg[] = [];

  for (const leg of plan.legs) {
    if (remainingElapsed <= 0) break;
    const traveledDurationMs = Math.min(leg.durationMs, remainingElapsed);
    if (traveledDurationMs > 0) {
      const fraction = leg.durationMs === 0 ? 1 : traveledDurationMs / leg.durationMs;
      traveled.push({
        ...leg,
        durationMs: traveledDurationMs,
        endProgress: progressAt(leg, fraction)
      });
    }
    remainingElapsed -= traveledDurationMs;
    if (traveledDurationMs < leg.durationMs) break;
  }
  if (traveled.length === 0) return null;

  const reversed = traveled.reverse().map((leg): TravelLeg => {
    const startProgress = 1 - leg.endProgress;
    const endProgress = 1 - leg.startProgress;
    const normalDurationMs = leg.mode === "jump"
      ? leg.durationMs * outboundJumpSpeedMultiplier
      : leg.durationMs;
    return {
      ...leg,
      mode: leg.mode === "local" ? "local" : "cruise",
      fromSystemId: leg.toSystemId,
      toSystemId: leg.fromSystemId,
      viaPlanetId: null,
      durationMs: Math.ceil(normalDurationMs / returnSpeedMultiplier),
      startProgress,
      endProgress
    };
  });

  return planFrom(reversed);
}
