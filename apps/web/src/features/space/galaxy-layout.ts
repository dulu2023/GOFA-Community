import type { InfluencePoint } from "./influence-geometry.js";
import { Delaunay } from "d3-delaunay";

export type GalaxyLayoutBounds = { x: number; y: number; width: number; height: number };

/** Stable display-only layout. Never use these positions for travel or saves. */
export function spreadGalaxyPoints<T extends InfluencePoint>(points: readonly T[], bounds: GalaxyLayoutBounds): T[] {
  if (points.length < 2 || bounds.width <= 0 || bounds.height <= 0) return points.map(point => ({ ...point }));
  const ordered = [...points].sort((a, b) => a.systemId < b.systemId ? -1 : a.systemId > b.systemId ? 1 : 0);
  const clampX = (x: number) => Math.max(bounds.x, Math.min(bounds.x + bounds.width, x));
  const clampY = (y: number) => Math.max(bounds.y, Math.min(bounds.y + bounds.height, y));
  const seeds = ordered.map(point => [clampX(point.x), clampY(point.y)] as [number, number]);
  // Break coincident/collinear seeds deterministically so every real system has
  // a cell. Perturbations are tiny and disappear in the centroid relaxation.
  const epsilon = Math.min(bounds.width, bounds.height) * .0001;
  seeds.forEach((seed, i) => {
    seed[0] = clampX(seed[0] + Math.cos(i * 2.399963) * epsilon);
    seed[1] = clampY(seed[1] + Math.sin(i * 2.399963) * epsilon);
  });
  // Centroids redistribute empty space as well as close pairs. A fixed pass
  // count gives stable results on refresh without dependence on frame timing.
  for (let pass = 0; pass < 10; pass++) {
    const voronoi = Delaunay.from(seeds).voronoi([bounds.x, bounds.y, bounds.x + bounds.width, bounds.y + bounds.height]);
    const next = seeds.map((seed, index): [number, number] => {
      const polygon = voronoi.cellPolygon(index);
      if (!polygon) return seed;
      let twiceArea = 0, weightedX = 0, weightedY = 0;
      for (let i = 0; i < polygon.length - 1; i++) {
        const [x, y] = polygon[i]!, [nextX, nextY] = polygon[i + 1]!;
        const cross = x * nextY - nextX * y;
        twiceArea += cross;
        weightedX += (x + nextX) * cross;
        weightedY += (y + nextY) * cross;
      }
      if (Math.abs(twiceArea) < 1e-8) return seed;
      return [clampX(seed[0] + (weightedX / (3 * twiceArea) - seed[0]) * .7), clampY(seed[1] + (weightedY / (3 * twiceArea) - seed[1]) * .7)];
    });
    next.forEach((point, i) => { seeds[i] = point; });
  }
  const positions = new Map(ordered.map((point, index) => [point.systemId, seeds[index]!]));
  return points.map(point => {
    const [x, y] = positions.get(point.systemId)!;
    return { ...point, x, y };
  });
}
