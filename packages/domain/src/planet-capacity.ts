import { protocolSeason1Rules } from "@gofa/content/protocol-season-rules";

export type PlanetCapacity = {
  natural: number;
  permanentActive: number;
  seasonalActive: number;
  total: number;
};

function requireNonNegativeSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`);
  }
}

export function planetCapacityAtLevel(
  level: number,
  ownedPermanent: number,
  ownedSeasonal: number
): PlanetCapacity {
  if (!Number.isSafeInteger(level)
    || level < 1
    || level > protocolSeason1Rules.maximumCommanderLevel) {
    throw new RangeError(`Level must be a safe integer from 1 to ${protocolSeason1Rules.maximumCommanderLevel}`);
  }
  requireNonNegativeSafeInteger(ownedPermanent, "Owned permanent licenses");
  requireNonNegativeSafeInteger(ownedSeasonal, "Owned seasonal licenses");

  const milestone = [...protocolSeason1Rules.planetCapacityMilestones]
    .reverse()
    .find((candidate) => level >= candidate.minimumLevel)!;
  const permanentActive = Math.min(
    Math.min(ownedPermanent, protocolSeason1Rules.maximumOwnedPermanentExpansionLicenses),
    milestone.permanentActive
  );
  const seasonalActive = Math.min(
    Math.min(ownedSeasonal, protocolSeason1Rules.maximumOwnedSeasonalExpansionLicenses),
    milestone.seasonalActive
  );

  return {
    natural: milestone.natural,
    permanentActive,
    seasonalActive,
    total: milestone.natural + permanentActive + seasonalActive
  };
}
