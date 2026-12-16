import type {
  HarborPosture,
  MothershipPrivateSnapshot,
  MothershipSpyIntel
} from "@gofa/contracts";

type IsoDate = string;

export type VisibilityFleet = {
  id: string;
  carrierModel: string;
  berthCost: number;
  ships: Record<string, number>;
  troops: number;
};

export type MothershipVisibilitySource = {
  stateVersion: number;
  serverNow: IsoDate;
  ownerId: string;
  coreLevel: number;
  harborLevel: number;
  shieldLevel: number;
  defenseSupportLevel: number;
  blueprintResearchLevel: number;
  location:
    | { kind: "anchored"; anchoragePlanetId: string }
    | { kind: "jumping" }
    | { kind: "evacuating" }
    | { kind: "evacuation_wait" }
    | { kind: "exiled" };
  jumpCooldownEndsAt: IsoDate | null;
  harbor: {
    posture: HarborPosture;
    capacityBerthPoints: number;
    pendingTransition: {
      targetPosture: HarborPosture;
      completesAt: IsoDate;
    } | null;
    fleets: VisibilityFleet[];
  };
  shield:
    | { kind: "inactive"; cooldownEndsAt: IsoDate | null }
    | { kind: "preparing"; activatesAt: IsoDate }
    | { kind: "active"; endsAt: IsoDate };
  recoveryProtectionEndsAt: IsoDate | null;
};

export type MothershipOwnerVisibilitySource = MothershipVisibilitySource & Pick<
  MothershipPrivateSnapshot,
  "refit" | "blueprintItems" | "blueprints" | "blueprintResearch"
>;

function usedBerthPoints(source: MothershipVisibilitySource): number {
  return source.harbor.fleets.reduce((total, fleet) => total + fleet.berthCost, 0);
}

function berthUsageBand(source: MothershipVisibilitySource): "empty" | "low" | "medium" | "high" | "full" {
  const used = usedBerthPoints(source);
  if (used === 0) return "empty";
  const ratio = used / Math.max(source.harbor.capacityBerthPoints, 1);
  if (ratio <= 0.25) return "low";
  if (ratio <= 0.75) return "medium";
  if (ratio < 1) return "high";
  return "full";
}

function fleetCountBand(count: number): "none" | "one" | "few" | "many" {
  if (count === 0) return "none";
  if (count === 1) return "one";
  if (count <= 3) return "few";
  return "many";
}

function compositionBand(count: number): "none" | "1-9" | "10-24" | "25+" {
  if (count <= 0) return "none";
  if (count <= 9) return "1-9";
  if (count <= 24) return "10-24";
  return "25+";
}

function activeProtection(source: MothershipVisibilitySource): "shield" | "recovery" | null {
  if (source.shield.kind === "active") return "shield";
  if (source.recoveryProtectionEndsAt !== null) return "recovery";
  return null;
}

export function projectMothershipForOwner(
  source: MothershipOwnerVisibilitySource
): MothershipPrivateSnapshot {
  return {
    version: "mothership-2",
    stateVersion: source.stateVersion,
    serverNow: source.serverNow,
    ownerId: source.ownerId,
    coreLevel: source.coreLevel,
    modules: {
      harborLevel: source.harborLevel,
      shieldLevel: source.shieldLevel,
      defenseSupportLevel: source.defenseSupportLevel,
      blueprintResearchLevel: source.blueprintResearchLevel
    },
    location: source.location,
    jumpCooldownEndsAt: source.jumpCooldownEndsAt,
    harbor: {
      posture: source.harbor.posture,
      capacityBerthPoints: source.harbor.capacityBerthPoints,
      usedBerthPoints: usedBerthPoints(source),
      pendingTransition: source.harbor.pendingTransition,
      fleets: source.harbor.fleets.map((fleet) => ({ ...fleet, ships: { ...fleet.ships } }))
    },
    shield: source.shield,
    recoveryProtectionEndsAt: source.recoveryProtectionEndsAt,
    refit: {
      activeJob: source.refit.activeJob ? { ...source.refit.activeJob } : null,
      quotes: source.refit.quotes.map((quote) => ({
        ...quote,
        cost: { ...quote.cost },
        godstones: { ...quote.godstones }
      }))
    },
    blueprintItems: source.blueprintItems.map((item) => ({ ...item })),
    blueprints: [...source.blueprints],
    blueprintResearch: {
      ...source.blueprintResearch,
      jobs: source.blueprintResearch.jobs.map((job) => ({ ...job })),
      options: source.blueprintResearch.options.map((option) => ({ ...option }))
    }
  };
}

export function projectMothershipForSpy(
  source: MothershipVisibilitySource,
  tier: 1 | 2 | 3 | 4 | 5
): MothershipSpyIntel {
  const projection: MothershipSpyIntel = {
    tier,
    present: true,
    activeProtection: activeProtection(source)
  };
  if (tier >= 2) {
    projection.coreLevel = source.coreLevel;
    projection.moduleTypes = [
      "safe-harbor",
      "planetary-shield",
      "defense-support",
      "blueprint-research"
    ];
  }
  if (tier >= 3) {
    projection.harborLevel = source.harborLevel;
    projection.shieldLevel = source.shieldLevel;
    projection.defenseSupportLevel = source.defenseSupportLevel;
    projection.blueprintResearchLevel = source.blueprintResearchLevel;
    projection.berthUsageBand = berthUsageBand(source);
    projection.dockedFleetCountBand = fleetCountBand(source.harbor.fleets.length);
    projection.harborPosture = source.harbor.posture;
  }
  if (tier >= 4) {
    projection.approximateFleets = source.harbor.fleets.map((fleet) => ({
      carrierModel: fleet.carrierModel,
      ships: Object.fromEntries(
        Object.entries(fleet.ships).map(([model, count]) => [model, compositionBand(count)])
      ),
      troops: compositionBand(fleet.troops)
    }));
  }
  if (tier >= 5) {
    projection.exactFleets = source.harbor.fleets.map((fleet) => ({
      id: fleet.id,
      carrierModel: fleet.carrierModel,
      ships: { ...fleet.ships },
      troops: fleet.troops
    }));
  }
  return projection;
}
