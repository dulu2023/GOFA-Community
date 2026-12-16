export type SectorConfig = {
  seed: string;
  contentVersion: string;
  publicSystemCount: number;
  publicSystemNames: readonly string[];
  homeOwnerId: string;
  publicPlanetCountWeights: readonly [number, number, number, number, number, number, number, number];
  citadels: Readonly<Record<"red" | "blue" | "yellow", number>>;
};

export { SHORT_STAR_NAMES } from "./star-system-names.js";

export const sectorConfig = {
  seed: "gofa-vertical-slice-2026-07-26",
  contentVersion: "slice-1",
  publicSystemCount: 8,
  publicSystemNames: ["Notiti", "Chagea", "Aquila", "Bathy", "Mido", "Pan", "Var Hastra", "Y'mirr"],
  homeOwnerId: "player-alpha",
  publicPlanetCountWeights: [1, 1, 1, 1, 1, 1, 1, 1],
  citadels: { red: 1, blue: 1, yellow: 1 }
} as const satisfies SectorConfig;
