import type { OwnFleetMovement, TravelLeg } from "@gofa/contracts";

export type MovementProjection = {
  activeLegIndex: number;
  activeLeg: TravelLeg;
  legProgress: number;
  completed: boolean;
  remainingMs: number;
};

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function projectMovementAt(
  movement: OwnFleetMovement,
  nowMs: number
): MovementProjection {
  const submittedAt = Date.parse(movement.submittedAt);
  const dueAt = Date.parse(movement.dueAt);
  const elapsedMs = Math.max(0, nowMs - submittedAt);
  const completed = nowMs >= dueAt;
  const remainingMs = Math.max(0, dueAt - nowMs);
  const lastLegIndex = movement.travelPlan.legs.length - 1;

  if (completed) {
    const activeLeg = movement.travelPlan.legs[lastLegIndex]!;
    return {
      activeLegIndex: lastLegIndex,
      activeLeg,
      legProgress: activeLeg.endProgress,
      completed: true,
      remainingMs: 0
    };
  }

  let legStartedAt = 0;
  for (let index = 0; index < movement.travelPlan.legs.length; index += 1) {
    const leg = movement.travelPlan.legs[index]!;
    const legEndsAt = legStartedAt + leg.durationMs;
    if (elapsedMs < legEndsAt || index === lastLegIndex) {
      const elapsedProgress = leg.durationMs === 0
        ? 1
        : clamp01((elapsedMs - legStartedAt) / leg.durationMs);
      const legProgress = leg.startProgress
        + (leg.endProgress - leg.startProgress) * elapsedProgress;
      return {
        activeLegIndex: index,
        activeLeg: leg,
        legProgress,
        completed: false,
        remainingMs
      };
    }
    legStartedAt = legEndsAt;
  }

  throw new Error("Fleet movement has no travel legs");
}

export function formatRemainingDuration(remainingMs: number): string {
  const seconds = Math.ceil(Math.max(0, remainingMs) / 1_000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return remainingSeconds === 0
    ? `${minutes} 分钟`
    : `${minutes} 分 ${remainingSeconds} 秒`;
}
