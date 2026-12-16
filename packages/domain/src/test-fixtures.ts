import type { Fleet, Planet, ResourceSet } from "@gofa/contracts";

export const planet = (overrides: Partial<Planet> = {}): Planet => ({
  id: "planet-fixture",
  systemId: "system-fixture",
  name: "Fixture1",
  ownerId: null,
  planetType: "rocky",
  speciesBonus: { species: "terran", value: 0.5 },
  slots: 8,
  efficiency: 6,
  abundance: { metal: 2, gas: 3.5, crystal: 1 },
  citadelType: null,
  ...overrides
});

export const fleet = (overrides: Partial<Fleet> = {}): Fleet => ({
  id: "fleet-fixture",
  ownerId: "a",
  carrierModel: "carrierMk1",
  carrierLevel: 0,
  carrierGodstoneType: null,
  capacity: 200,
  cargoCapacity: 0,
  systemId: "system-fixture",
  stationedPlanetId: null,
  status: "idle",
  ships: { fighter: 20 },
  troops: 10,
  cargo: { metal: 0, gas: 0, crystal: 0 },
  ...overrides
});

export const economy: {
  ownerId: string;
  settledAt: string;
  perHour: ResourceSet;
  inventory: ResourceSet;
  capacity: ResourceSet;
} = {
  ownerId: "a",
  settledAt: "2026-08-02T00:00:00.000Z",
  perHour: { metal: 10, gas: 20, crystal: 30 },
  inventory: { metal: 100, gas: 200, crystal: 300 },
  capacity: { metal: 1_000, gas: 2_000, crystal: 3_000 }
};
