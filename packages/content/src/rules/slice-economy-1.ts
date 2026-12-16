type ResourceSet = {
  metal: number;
  gas: number;
  crystal: number;
};

type Planet = {
  efficiency: number;
  abundance: ResourceSet;
};

export const economyRules = { ruleVersion: "slice-economy-1" } as const;

export function initialPlanetProduction(
  input: Pick<Planet, "efficiency" | "abundance">
): ResourceSet {
  const rate = (abundance: number) => Math.max(1, Math.round(input.efficiency * abundance));
  return {
    metal: rate(input.abundance.metal),
    gas: rate(input.abundance.gas),
    crystal: rate(input.abundance.crystal)
  };
}
