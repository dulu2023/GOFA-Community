import { galaxyMapRules, type ColonizationValueRules } from "@gofa/content/galaxy-map-rules";
import type {
  Alliance,
  DiplomaticRelation,
  GalaxyMapSnapshot,
  GalaxyMapSystem,
  ResourceSet,
  StarSystem,
  ViewerAffiliation
} from "@gofa/contracts";

export type GalaxyMapAssetRow = {
  planetId: string;
  ownerId: string;
  inventory: ResourceSet;
  spyDrones: number;
  marines: number;
  ships: number;
};

export type GalaxyMapProjectionInput = {
  viewerId: string;
  memberships: ReadonlyArray<{ playerId: string; allianceId: string }>;
  alliances: readonly Alliance[];
  relations: ReadonlyArray<{
    fromAllianceId: string;
    toAllianceId: string;
    relation: Exclude<DiplomaticRelation, "own">;
  }>;
  systems: readonly StarSystem[];
  assets: readonly GalaxyMapAssetRow[];
  markers: ReadonlyArray<{ systemId: string; attack: boolean; defend: boolean }>;
  /** Explicit NPC owners only; never infer Void from a display name. */
  voidPlayerIds?: ReadonlySet<string>;
};

type SystemController =
  | { kind: "alliance"; id: string }
  | { kind: "player"; id: string }
  | null;

function determineSystemControl(
  system: StarSystem,
  memberships: ReadonlyMap<string, string>
): SystemController {
  const allianceCounts = new Map<string, number>();
  const playerCounts = new Map<string, number>();

  for (const planet of system.planets) {
    if (planet.ownerId === null) continue;
    const allianceId = memberships.get(planet.ownerId);
    if (allianceId) {
      allianceCounts.set(allianceId, (allianceCounts.get(allianceId) ?? 0) + 1);
    } else {
      playerCounts.set(planet.ownerId, (playerCounts.get(planet.ownerId) ?? 0) + 1);
    }
  }

  for (const [allianceId, count] of allianceCounts) {
    if (count > system.planets.length / 2) return { kind: "alliance", id: allianceId };
  }
  for (const [playerId, count] of playerCounts) {
    if (count > system.planets.length / 2) return { kind: "player", id: playerId };
  }

  return null;
}

export function determineSystemController(
  system: StarSystem,
  memberships: ReadonlyMap<string, string>
): string | null {
  const controller = determineSystemControl(system, memberships);
  return controller?.kind === "alliance" ? controller.id : null;
}

export function scoreSystemColonization(
  system: StarSystem,
  rules: ColonizationValueRules
): GalaxyMapSystem["colonization"] {
  const citadelPlanets = system.planets.filter((planet) => planet.planetType === "citadel").length;
  // Citadel worlds are still colonizable when unowned; the citadel count is
  // an independent classification and must not remove them from availability.
  const emptyPlanets = system.planets.filter((planet) => planet.ownerId === null);

  if (system.planets.length === 0) {
    return { emptyPlanets: 0, citadelPlanets, value: null, band: "unavailable" };
  }

  // Intrinsic system value includes owned worlds and citadels. Availability is
  // still reported separately by emptyPlanets, without changing the map legend.
  const average = (select: (planet: StarSystem["planets"][number]) => number) =>
    system.planets.reduce((sum, planet) => sum + select(planet), 0) / system.planets.length;
  const metrics = {
    planets: system.planets.length, citadels: citadelPlanets,
    slots: average(planet => planet.slots),
    efficiency: average(planet => planet.efficiency),
    abundance: average(planet => (planet.abundance.metal + planet.abundance.gas + planet.abundance.crystal) / 3)
  };
  let score = 0;
  let maximum = 0;
  for (const key of Object.keys(metrics) as (keyof typeof metrics)[]) {
    const [minimum, upper] = rules.bounds[key];
    if (upper <= minimum || !Number.isFinite(rules.weights[key]) || rules.weights[key] < 0) {
      throw new RangeError("Invalid colonization score bounds or weights");
    }
    score += rules.weights[key] * Math.max(0, Math.min(1, (metrics[key] - minimum) / (upper - minimum)));
    maximum += rules.weights[key];
  }
  if (maximum <= 0) throw new RangeError("Colonization weights must have a positive sum");
  const value = Math.max(0, Math.min(1, score / maximum));
  const band = value >= rules.bands.high ? "high" : value >= rules.bands.medium ? "medium" : "low";

  return { emptyPlanets: emptyPlanets.length, citadelPlanets, value, band };
}

export function projectGalaxyMap(
  input: GalaxyMapProjectionInput,
  rules: typeof galaxyMapRules
): GalaxyMapSnapshot {
  const memberships = new Map(input.memberships.map(({ playerId, allianceId }) => [playerId, allianceId]));
  const viewerAllianceId = memberships.get(input.viewerId) ?? null;
  const knownAllianceIds = new Set(input.alliances.map((alliance) => alliance.id));

  return {
    viewer: { playerId: input.viewerId, allianceId: viewerAllianceId },
    alliances: [...input.alliances],
    systems: input.systems.map((system) => {
      const controller = determineSystemControl(system, memberships);
      const controllerAllianceId = controller?.kind === "alliance" ? controller.id : null;
      const relation = determineDiplomaticRelation(
        viewerAllianceId,
        controllerAllianceId,
        knownAllianceIds,
        input.relations
      );
      const ownAssets = sumViewerAssets(system, input.viewerId, input.assets);
      const marker = input.markers.find((candidate) => candidate.systemId === system.id);
      const voidPresence = system.planets.some(
        (planet) => planet.ownerId !== null && input.voidPlayerIds?.has(planet.ownerId)
      );

      return {
        systemId: system.id,
        ...(system.mapRegion ? { mapRegion: system.mapRegion } : {}),
        voidPresence,
        controllerAllianceId,
        relation,
        controlAffinity: determineControlAffinity(
          system,
          input.viewerId,
          viewerAllianceId,
          controller,
          relation
        ),
        planetCount: system.planets.length,
        ownAssets,
        colonization: scoreSystemColonization(system, rules.colonization),
        markers: marker ?? { attack: false, defend: false }
      };
    })
  };
}

function determineControlAffinity(
  system: StarSystem,
  viewerId: string,
  viewerAllianceId: string | null,
  controller: SystemController,
  relation: DiplomaticRelation
): ViewerAffiliation | null {
  const viewerPlanetCount = system.planets.filter(
    (planet) => planet.ownerId === viewerId
  ).length;
  if (viewerPlanetCount > system.planets.length / 2) return "self";
  if (controller === null) return null;
  if (controller.kind === "player") return controller.id === viewerId ? "self" : "neutral";
  if (
    relation === "own" &&
    viewerAllianceId !== null &&
    controller.id === viewerAllianceId
  ) {
    return "sameAlliance";
  }
  if (relation === "friendly") return "diplomaticFriend";
  if (relation === "hostile") return "hostile";
  return "neutral";
}

function determineDiplomaticRelation(
  viewerAllianceId: string | null,
  controllerAllianceId: string | null,
  knownAllianceIds: ReadonlySet<string>,
  relations: GalaxyMapProjectionInput["relations"]
): DiplomaticRelation {
  if (viewerAllianceId === null || controllerAllianceId === null) return "neutral";
  if (!knownAllianceIds.has(viewerAllianceId) || !knownAllianceIds.has(controllerAllianceId)) {
    return "neutral";
  }
  if (viewerAllianceId === controllerAllianceId) return "own";

  return relations.find(
    (relation) =>
      relation.fromAllianceId === viewerAllianceId && relation.toAllianceId === controllerAllianceId
  )?.relation ?? "neutral";
}

function sumViewerAssets(
  system: StarSystem,
  viewerId: string,
  assets: readonly GalaxyMapAssetRow[]
): GalaxyMapSystem["ownAssets"] {
  const planetIds = new Set(system.planets.map((planet) => planet.id));
  const total = {
    inventory: { metal: 0, gas: 0, crystal: 0 },
    spyDrones: 0,
    marines: 0,
    ships: 0
  };

  for (const asset of assets) {
    if (asset.ownerId !== viewerId || !planetIds.has(asset.planetId)) continue;
    total.inventory.metal += asset.inventory.metal;
    total.inventory.gas += asset.inventory.gas;
    total.inventory.crystal += asset.inventory.crystal;
    total.spyDrones += asset.spyDrones;
    total.marines += asset.marines;
    total.ships += asset.ships;
  }

  return total;
}
