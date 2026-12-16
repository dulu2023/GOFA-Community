import type { Planet, PlanetView, ResourceSet } from "@gofa/contracts";

export type PlanetProjectionInput = {
  planet: Planet;
  viewerId: string;
  economy: {
    settledAt: string;
    perHour: ResourceSet;
    inventory: ResourceSet;
    capacity: ResourceSet;
  } | null;
  latestIntel: PlanetView["intelligence"];
};

export function projectPlanetView(input: PlanetProjectionInput): PlanetView {
  const isOwner = input.planet.ownerId === input.viewerId;

  return {
    planet: input.planet,
    economy:
      isOwner && input.economy
        ? {
            settledAt: input.economy.settledAt,
            perHour: input.economy.perHour,
            inventory: input.economy.inventory,
            capacity: input.economy.capacity
          }
        : null,
    intelligence: isOwner ? null : input.latestIntel
  };
}
