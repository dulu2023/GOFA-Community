import { Delaunay } from "d3-delaunay";

export type InfluencePoint = { systemId: string; x: number; y: number };
export type InfluenceCell = { systemId: string; points: Array<[number, number]> };

export function buildInfluenceCells(
  points: readonly InfluencePoint[],
  bounds: { width: number; height: number; margin: number }
): InfluenceCell[] {
  if (points.length === 0) return [];
  // The original map leaves interstellar space between compact territories.
  // Real sites alone make every sparse/outside cell stretch to the viewport.
  // Invisible sites on a triangular lattice bound those empty regions. They
  // never become systems, hit targets, ownership records, or rendered cells.
  const ordered = [...points].sort((a,b)=>a.systemId.localeCompare(b.systemId));
  const real = Delaunay.from(ordered, point=>point.x, point=>point.y);
  const distances = ordered.flatMap((point,index)=>{
    const distance = Math.min(...[...real.neighbors(index)].filter(neighbor=>neighbor>=0&&neighbor<ordered.length).map(neighbor=>Math.hypot(point.x-ordered[neighbor]!.x,point.y-ordered[neighbor]!.y)).filter(distance=>distance>1e-6));
    return Number.isFinite(distance)?[distance]:[];
  }).sort((a,b)=>a-b);
  const span = Math.max(1, Math.min(bounds.width, bounds.height));
  const typical = distances.length ? distances[Math.floor((distances.length-1)/2)]! : span/4;
  const pitch = Math.max(span/64, Math.min(span/2, typical));
  const rowHeight = pitch*Math.sqrt(3)/2;
  const sites = ordered.map(point=>[point.x,point.y] as [number,number]);
  const clearance = pitch*.88;
  let nearest = 0;
  const firstRow=Math.floor((-bounds.margin-pitch*2)/rowHeight);
  const lastRow=Math.ceil((bounds.height+bounds.margin+pitch*2)/rowHeight);
  for(let row=firstRow;row<=lastRow;row++){
    const offset=(Math.abs(row)%2)*pitch/2;
    const firstColumn=Math.floor((-bounds.margin-pitch*2-offset)/pitch);
    const lastColumn=Math.ceil((bounds.width+bounds.margin+pitch*2-offset)/pitch);
    for(let column=firstColumn;column<=lastColumn;column++){
      const x=column*pitch+offset,y=row*rowHeight;
      nearest=real.find(x,y,nearest);
      const star=ordered[nearest]!;
      if(Math.hypot(x-star.x,y-star.y)>=clearance)sites.push([x,y]);
    }
  }
  const delaunay = Delaunay.from(sites);
  const voronoi = delaunay.voronoi([
    -bounds.margin,
    -bounds.margin,
    bounds.width + bounds.margin,
    bounds.height + bounds.margin
  ]);

  const indices = new Map(ordered.map((point,index)=>[point.systemId,index]));
  return points.map((point) => ({
    systemId: point.systemId,
    points: (voronoi.cellPolygon(indices.get(point.systemId)!) ?? [])
      .slice(0, -1)
      .map(([x, y]) => [x, y] as [number, number])
  }));
}
