import type { TravelLeg, TravelPlan } from "@gofa/contracts";

export type TravelRules = {
  localBaseMs: number;
  localPerOrbitMs: number;
  spaceLocalMs: number;
  normalBaseMs: number;
  normalPerDistanceUnitMs: number;
  jumpSpeedMultiplier: number;
};

export type TravelSystem = {
  id: string;
  x: number;
  y: number;
};

export type TravelPlanet = {
  id: string;
  systemId: string;
};

export type FleetTravelInput = {
  systems: readonly TravelSystem[];
  planets: readonly TravelPlanet[];
  fleetSystemId: string;
  stationedPlanetId: string | null;
  targetPlanetId: string;
  relayPlanetIds: readonly string[];
  travelRules: TravelRules;
};

function roundUpToSecond(durationMs: number): number {
  return Math.ceil(durationMs / 1_000) * 1_000;
}

export function normalInterSystemDurationMs(distance: number, rules: TravelRules): number {
  return roundUpToSecond(rules.normalBaseMs + distance * rules.normalPerDistanceUnitMs);
}

type TravelLookup = {
  systems: Map<string, TravelSystem>;
  planets: Map<string, TravelPlanet>;
  orbits: Map<string, Map<string, number>>;
};

// Reuse topology only within the same readonly snapshot. A new database
// snapshot has new arrays, and WeakMap keys let finished snapshots be freed.
// Relay permissions remain a per-call input and are never cached here.
const travelLookups = new WeakMap<readonly TravelSystem[], WeakMap<readonly TravelPlanet[], TravelLookup>>();

function indexTravelWorld(input: FleetTravelInput): TravelLookup {
  let byPlanets = travelLookups.get(input.systems);
  const existing = byPlanets?.get(input.planets);
  if (existing) return existing;
  const systems = new Map<string, TravelSystem>();
  for (const system of input.systems) {
    if (!systems.has(system.id)) systems.set(system.id, system);
  }
  const planets = new Map<string, TravelPlanet>();
  const orbits = new Map<string, Map<string, number>>();
  const counts = new Map<string, number>();
  for (const planet of input.planets) {
    if (!planets.has(planet.id)) planets.set(planet.id, planet);
    let systemOrbits = orbits.get(planet.systemId);
    if (!systemOrbits) {
      systemOrbits = new Map();
      orbits.set(planet.systemId, systemOrbits);
    }
    const index = counts.get(planet.systemId) ?? 0;
    if (!systemOrbits.has(planet.id)) systemOrbits.set(planet.id, index);
    counts.set(planet.systemId, index + 1);
  }
  const world = { systems, planets, orbits };
  if (!byPlanets) {
    byPlanets = new WeakMap();
    travelLookups.set(input.systems, byPlanets);
  }
  byPlanets.set(input.planets, world);
  return world;
}

function findSystem(world: TravelLookup, systemId: string): TravelSystem {
  const system = world.systems.get(systemId);
  if (!system) throw new Error(`Unknown travel system: ${systemId}`);
  return system;
}

function findPlanet(world: TravelLookup, planetId: string): TravelPlanet {
  const planet = world.planets.get(planetId);
  if (!planet) throw new Error(`Unknown travel planet: ${planetId}`);
  return planet;
}

function planetIndex(world: TravelLookup, planet: TravelPlanet): number {
  const index = world.orbits.get(planet.systemId)?.get(planet.id);
  if (index === undefined) throw new Error(`Travel planet is not ordered: ${planet.id}`);
  return index;
}

function localDurationMs(
  world: TravelLookup,
  originPlanetId: string | null,
  targetPlanet: TravelPlanet,
  rules: TravelRules
): number {
  if (originPlanetId === null) return rules.spaceLocalMs;
  const originPlanet = findPlanet(world, originPlanetId);
  if (originPlanet.systemId !== targetPlanet.systemId) return rules.spaceLocalMs;
  return rules.localBaseMs
    + Math.abs(planetIndex(world, originPlanet) - planetIndex(world, targetPlanet))
      * rules.localPerOrbitMs;
}

function buildPlan(strategy: TravelPlan["strategy"], legs: TravelLeg[]): TravelPlan {
  return {
    strategy,
    legs,
    totalDurationMs: legs.reduce((total, leg) => total + leg.durationMs, 0),
    speedPercent: 100
  };
}

export function travelPlanAtSpeed(plan: TravelPlan, speedPercent: number): TravelPlan {
  if (!Number.isInteger(speedPercent) || speedPercent < 1 || speedPercent > 100) {
    throw new RangeError("Fleet speed must be an integer between 1 and 100 percent");
  }
  const scale = 100 / speedPercent;
  const legs = plan.legs.map((leg) => ({
    ...leg,
    durationMs: roundUpToSecond(leg.durationMs * scale)
  }));
  return {
    ...plan,
    legs,
    totalDurationMs: legs.reduce((total, leg) => total + leg.durationMs, 0),
    speedPercent
  };
}

export function planFleetTravel(input: FleetTravelInput): TravelPlan {
  // A route can compare thousands of allied relays. Index the snapshot once;
  // repeated full-map searches in each comparison block all HTTP requests on
  // the API event loop, especially while previewing scanning assignments.
  const world = indexTravelWorld(input);
  const targetPlanet = findPlanet(world, input.targetPlanetId);
  const fleetSystem = findSystem(world, input.fleetSystemId);
  const targetSystem = findSystem(world, targetPlanet.systemId);
  const relayPlanetIds = new Set(input.relayPlanetIds);

  if (input.stationedPlanetId !== null) {
    const stationedPlanet = findPlanet(world, input.stationedPlanetId);
    if (stationedPlanet.systemId !== fleetSystem.id) {
      throw new Error("Stationed planet must belong to the fleet system");
    }
  }

  if (fleetSystem.id === targetSystem.id) {
    return buildPlan("local", [{
      mode: "local",
      fromSystemId: fleetSystem.id,
      toSystemId: targetSystem.id,
      viaPlanetId: null,
      startProgress: 0,
      endProgress: 1,
      durationMs: localDurationMs(
        world,
        input.stationedPlanetId,
        targetPlanet,
        input.travelRules
      )
    }]);
  }

  const targetRelays = input.planets
    .filter((planet) => planet.systemId === targetSystem.id && relayPlanetIds.has(planet.id))
    .sort((left, right) => {
      const gap = Math.abs(planetIndex(world, left) - planetIndex(world, targetPlanet))
        - Math.abs(planetIndex(world, right) - planetIndex(world, targetPlanet));
      return gap !== 0 ? gap : left.id.localeCompare(right.id);
    });
  const normalDurationMs = normalInterSystemDurationMs(
    Math.hypot(targetSystem.x - fleetSystem.x, targetSystem.y - fleetSystem.y),
    input.travelRules
  );

  const directCruiseDurationMs = normalDurationMs + input.travelRules.spaceLocalMs;
  const directCandidate = {
    strategy: "jump-then-cruise" as const,
    legs: [
      {mode: "cruise",fromSystemId:fleetSystem.id,toSystemId:targetSystem.id,viaPlanetId:null,
        startProgress:0,endProgress:1,durationMs:normalDurationMs},
      {mode: "local",fromSystemId:targetSystem.id,toSystemId:targetSystem.id,viaPlanetId:null,
        startProgress:0,endProgress:1,durationMs:input.travelRules.spaceLocalMs}
    ] satisfies TravelLeg[],
    totalDurationMs: directCruiseDurationMs,
    tieRank: 0
  };
  const targetRelayCandidates = targetRelays.map((relay) => {
    const legs: TravelLeg[] = [{
      mode: "jump",
      fromSystemId: fleetSystem.id,
      toSystemId: targetSystem.id,
      viaPlanetId: relay.id,
      startProgress: 0,
      endProgress: 1,
      durationMs: normalDurationMs / input.travelRules.jumpSpeedMultiplier
    }];
    if (relay.id !== targetPlanet.id) {
      legs.push({
        mode: "local",
        fromSystemId: targetSystem.id,
        toSystemId: targetSystem.id,
        viaPlanetId: null,
        startProgress: 0,
        endProgress: 1,
        durationMs: localDurationMs(world, relay.id, targetPlanet, input.travelRules)
      });
    }
    return {
      strategy: "alliance-jump" as const,
      legs,
      totalDurationMs: legs.reduce((sum, leg) => sum + leg.durationMs, 0),
      tieRank: 1,
      systemId: targetSystem.id,
      planetId: relay.id
    };
  });
  const relayCandidates = input.planets
    .filter((planet) => relayPlanetIds.has(planet.id))
    .map((planet) => {
      const system = findSystem(world, planet.systemId);
      const accessDurationMs = system.id === fleetSystem.id
        ? input.stationedPlanetId === planet.id
          ? 0
          : localDurationMs(world, input.stationedPlanetId, planet, input.travelRules)
        : normalInterSystemDurationMs(
            Math.hypot(system.x - fleetSystem.x, system.y - fleetSystem.y),
            input.travelRules
          ) / input.travelRules.jumpSpeedMultiplier;
      const cruiseDurationMs = normalInterSystemDurationMs(
        Math.hypot(targetSystem.x - system.x, targetSystem.y - system.y),
        input.travelRules
      );
      return {
        strategy: "jump-then-cruise" as const,
        legs: [
          ...(system.id === fleetSystem.id && input.stationedPlanetId === planet.id
            ? []
            : system.id === fleetSystem.id
              ? [{
                  mode: "local" as const,
                  fromSystemId: fleetSystem.id,
                  toSystemId: fleetSystem.id,
                  viaPlanetId: planet.id,
                  startProgress: 0,
                  endProgress: 1,
                  durationMs: accessDurationMs
                }]
              : [{
                  mode: "jump" as const,
                  fromSystemId: fleetSystem.id,
                  toSystemId: system.id,
                  viaPlanetId: planet.id,
                  startProgress: 0,
                  endProgress: 1,
                  durationMs: accessDurationMs
                }]),
          {
            mode: "cruise" as const,
            fromSystemId: system.id,
            toSystemId: targetSystem.id,
            viaPlanetId: null,
            startProgress: 0,
            endProgress: 1,
            durationMs: cruiseDurationMs
          },
          {
            mode: "local" as const,
            fromSystemId: targetSystem.id,
            toSystemId: targetSystem.id,
            viaPlanetId: null,
            startProgress: 0,
            endProgress: 1,
            durationMs: input.travelRules.spaceLocalMs
          }
        ] satisfies TravelLeg[],
        planet,
        system,
        accessDurationMs,
        cruiseDurationMs,
        totalDurationMs: accessDurationMs + cruiseDurationMs + input.travelRules.spaceLocalMs,
        tieRank: 2,
        systemId: system.id,
        planetId: planet.id
      };
    })
    .sort((left, right) => left.totalDurationMs - right.totalDurationMs
      || left.system.id.localeCompare(right.system.id)
      || left.planet.id.localeCompare(right.planet.id));
  const candidates = [directCandidate, ...targetRelayCandidates, ...relayCandidates];
  const best = candidates.sort((left, right) => left.totalDurationMs - right.totalDurationMs
    || left.tieRank - right.tieRank
    || ("systemId" in left ? left.systemId : "").localeCompare("systemId" in right ? right.systemId : "")
    || ("planetId" in left ? left.planetId : "").localeCompare("planetId" in right ? right.planetId : ""))[0]!;
  return buildPlan(best.strategy, best.legs);
}
