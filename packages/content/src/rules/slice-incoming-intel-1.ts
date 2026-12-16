export const incomingIntelRules = {
  ruleVersion: "incoming-intel-1",
  originDisclosure: {
    minimumTargetScanLevel: 14,
    minimumDefenderSpyDrones: 50,
    minimumLevelAdvantage: 1
  },
  forScanLevel(value: number) {
    const level = Math.max(1, Math.trunc(value));
    return {
      scale: level >= 4,
      coarse: level >= 7,
      exact: level >= 10,
      attacker: level >= 13,
      origin: level >= 14
    };
  },
  canDiscloseOrigin(input: {
    targetScanLevel: number;
    sourceScanLevel: number;
    defenderSpyDrones: number;
  }): boolean {
    return input.targetScanLevel >= this.originDisclosure.minimumTargetScanLevel
      && input.targetScanLevel - input.sourceScanLevel
        >= this.originDisclosure.minimumLevelAdvantage
      && input.defenderSpyDrones >= this.originDisclosure.minimumDefenderSpyDrones;
  }
} as const;

export function classifyIncomingScale(totalShips: number) {
  if (totalShips < 10) return "small";
  if (totalShips < 25) return "medium";
  return "large";
}

export function coarseShipCount(count: number) {
  if (count < 10) return "1-9";
  if (count < 25) return "10-24";
  return "25+";
}
