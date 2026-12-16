export type ColonizationValueRules = {
  version: string;
  weights: { planets: number; citadels: number; slots: number; efficiency: number; abundance: number };
  bounds: { planets: readonly [number, number]; citadels: readonly [number, number]; slots: readonly [number, number]; efficiency: readonly [number, number]; abundance: readonly [number, number] };
  bands: { high: number; medium: number };
};

export const galaxyMapRules = {
  colonization: {
    version: "slice-galaxy-map-2",
    weights: { planets: 0.35, citadels: 0.25, slots: 0.20, efficiency: 0.12, abundance: 0.08 },
    bounds: { planets: [1, 8], citadels: [0, 8], slots: [5, 12], efficiency: [1, 10], abundance: [1, 5] },
    bands: { high: 0.67, medium: 0.34 }
  }
} as const satisfies { colonization: ColonizationValueRules };
