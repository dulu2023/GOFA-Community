import type { TravelLeg } from "@gofa/contracts";

export type RoutePoint = { x: number; y: number };
export type RouteBounds = { width: number; height: number };

const ROUTE_INSET = 24;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function clampProgress(progress: number): number {
  return clamp(progress, 0, 1);
}

export function linePoint(from: RoutePoint, to: RoutePoint, progress: number): RoutePoint {
  const t = clampProgress(progress);
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t
  };
}

export function quadraticArc(
  from: RoutePoint,
  to: RoutePoint,
  progress: number,
  bounds: RouteBounds
): RoutePoint {
  const t = clampProgress(progress);
  if (t === 0) return from;
  if (t === 1) return to;

  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance === 0) return from;

  let perpendicularX = -dy / distance;
  let perpendicularY = dx / distance;
  if (perpendicularY > 0) {
    perpendicularX *= -1;
    perpendicularY *= -1;
  }

  const availableArcHeight = Math.max(48, Math.min(bounds.width, bounds.height) * 0.36);
  const apexHeight = clamp(distance * 0.42, 48, availableArcHeight);
  const control = {
    x: clamp(
      (from.x + to.x) / 2 + perpendicularX * apexHeight * 2,
      ROUTE_INSET,
      Math.max(ROUTE_INSET, bounds.width - ROUTE_INSET)
    ),
    y: clamp(
      (from.y + to.y) / 2 + perpendicularY * apexHeight * 2,
      ROUTE_INSET,
      Math.max(ROUTE_INSET, bounds.height - ROUTE_INSET)
    )
  };
  const inverse = 1 - t;
  const point = {
    x: inverse * inverse * from.x + 2 * inverse * t * control.x + t * t * to.x,
    y: inverse * inverse * from.y + 2 * inverse * t * control.y + t * t * to.y
  };

  return point;
}

export function sampleRoutePoint(
  mode: TravelLeg["mode"],
  from: RoutePoint,
  to: RoutePoint,
  progress: number,
  bounds: RouteBounds
): RoutePoint {
  return mode === "jump"
    ? quadraticArc(from, to, progress, bounds)
    : linePoint(from, to, progress);
}
