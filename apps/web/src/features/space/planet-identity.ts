import type { SystemPlanetIdentity, ViewerAffiliation } from "@gofa/contracts";
import { AFFILIATION_LABELS } from "./affiliation-metadata.js";

export type PlanetIdentityAffiliation = ViewerAffiliation | "unowned" | "unknown";

export type PlanetIdentityView = {
  affiliation: PlanetIdentityAffiliation;
  ownerLabel: string | null;
  accessibleLabel: string;
};

export function derivePlanetIdentityView(
  identity: SystemPlanetIdentity | null
): PlanetIdentityView {
  if (!identity) {
    return {
      affiliation: "unknown",
      ownerLabel: null,
      accessibleLabel: "归属未知"
    };
  }

  if (!identity.owner) {
    return {
      affiliation: "unowned",
      ownerLabel: null,
      accessibleLabel: "无人星球"
    };
  }

  const { affiliation, alliance, commanderName } = identity.owner;
  const affiliationLabel = AFFILIATION_LABELS[affiliation];
  const allianceLabel = alliance ? `[${alliance.tag}] ${alliance.name}` : null;
  return {
    affiliation,
    ownerLabel: alliance ? `${commanderName} [${alliance.tag}]` : commanderName,
    accessibleLabel: [affiliationLabel, commanderName, allianceLabel]
      .filter((label): label is string => label !== null)
      .join("，")
  };
}
