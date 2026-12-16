import type { Planet, SectorSnapshot, StarSystem } from "@gofa/contracts";

export type GalaxyNode = {
  system: StarSystem;
  x: number;
  y: number;
  hitRadius: number;
};

export type GalaxySceneModel = {
  nodes: GalaxyNode[];
};

export type SystemBody = {
  planet: Planet;
  orbitRadius: number;
  angle: number;
  visualRadius: number;
  hitRadius: number;
};

export type SystemSceneModel = {
  systemId: string;
  bodies: SystemBody[];
};

function normalize(value: number, minimum: number, maximum: number): number {
  if (minimum === maximum) return 0.5;
  return (value - minimum) / (maximum - minimum);
}

export function buildGalaxySceneModel(snapshot: SectorSnapshot): GalaxySceneModel {
  const xs = snapshot.systems.map((system) => system.x);
  const ys = snapshot.systems.map((system) => system.y);
  const minimumX = Math.min(...xs);
  const maximumX = Math.max(...xs);
  const minimumY = Math.min(...ys);
  const maximumY = Math.max(...ys);

  return {
    nodes: snapshot.systems.map((system) => ({
      system,
      x: normalize(system.x, minimumX, maximumX),
      y: normalize(system.y, minimumY, maximumY),
      hitRadius: 24
    }))
  };
}

export function buildSystemSceneModel(system: StarSystem): SystemSceneModel {
  return {
    systemId: system.id,
    bodies: system.planets.map((planet, index) => ({
      planet,
      orbitRadius: 76 + index * 46,
      angle: ((index * 137.508) % 360) * Math.PI / 180,
      visualRadius: 12 + Math.min(10, planet.slots - 5),
      hitRadius: 22
    }))
  };
}

export function systemBodyPercentPosition(
  index: number,
  count: number,
  angle: number
): { x: number; y: number } {
  const maximum = Math.max(1, count - 1);
  const radius = 12 + (index / maximum) * 30;
  return {
    x: 50 + Math.cos(angle) * radius,
    y: 53 + Math.sin(angle) * radius * 0.78
  };
}

export function systemBodyPixelPosition(
  index: number,
  count: number,
  angle: number,
  width: number,
  height: number
): { x: number; y: number } {
  const position = systemBodyPercentPosition(index, count, angle);
  return { x: position.x / 100 * width, y: position.y / 100 * height };
}

export function planetAtlasIndex(planet: Planet): number {
  if (planet.citadelType === "red") return 12;
  if (planet.citadelType === "blue") return 13;
  if (planet.citadelType === "yellow") return 14;
  const variants: Record<Exclude<Planet["planetType"], "citadel">, readonly number[]> = {
    oceanic: [0, 6],
    rocky: [1, 7, 15],
    icy: [2, 8],
    jungle: [3, 9],
    volcanic: [4, 10],
    desert: [5, 11]
  };
  const choices = variants[planet.planetType as Exclude<Planet["planetType"], "citadel">] ?? [1];
  const hash = [...planet.id].reduce((sum, character) => sum + character.charCodeAt(0), 0);
  return choices[hash % choices.length]!;
}
