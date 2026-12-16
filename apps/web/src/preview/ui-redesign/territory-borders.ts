import type { InfluenceCell } from "../../features/space/influence-geometry.js";

type Point = [number, number];
export type TerritoryBorder = { from: Point; to: Point; ownerIds: string[] };

export function territoryGroup(system: { ownerId: string | null; allianceId?: string | null }): string | null {
  if (!system.ownerId) return null;
  return system.allianceId ? `alliance:${system.allianceId}` : `player:${system.ownerId}`;
}

// Fill the region broadly, as in gameplay captures, instead of shrinking the
// glow to the nearest edge. Canvas clipping keeps unowned territory uncolored;
// the cap prevents sparse map-edge cells from producing map-wide light.
export function territoryGlowRadius(cell:InfluenceCell,center:{x:number;y:number}):number {
  if(cell.points.length<3)return 0;
  return Math.min(360,Math.max(...cell.points.map(([x,y])=>Math.hypot(center.x-x,center.y-y))));
}

export function buildTerritoryBorders(
  cells: readonly InfluenceCell[],
  owners: ReadonlyMap<string, string | null>,
  groups: ReadonlyMap<string, string | null> = owners
): TerritoryBorder[] {
  const edges = new Map<string, { from: Point; to: Point; owners: Array<string | null>; groups: Array<string | null> }>();
  // Voronoi neighbours may list the same edge in either direction, with float noise.
  const pointKey = ([x, y]: Point) => `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;
  for (const cell of cells) {
    if (cell.points.length < 3) continue;
    const owner = owners.get(cell.systemId) ?? null;
    const group = owner ? groups.get(cell.systemId) ?? owner : null;
    cell.points.forEach((from, index) => {
      const to = cell.points[(index + 1) % cell.points.length]!;
      const start = pointKey(from);
      const end = pointKey(to);
      if (start === end) return;
      const key = start < end ? `${start}|${end}` : `${end}|${start}`;
      const edge = edges.get(key);
      if (edge) { edge.owners.push(owner); edge.groups.push(group); }
      else edges.set(key, { from, to, owners: [owner], groups: [group] });
    });
  }
  const borders: TerritoryBorder[] = [];
  for (const edge of edges.values()) {
    const ownerIds = [...new Set(edge.owners.filter((owner): owner is string => owner !== null))];
    if (ownerIds.length === 0) continue;
    if (edge.groups.length > 1 && edge.groups.every(group => group !== null && group === edge.groups[0])) continue;
    borders.push({ from: edge.from, to: edge.to, ownerIds });
  }
  return borders;
}
