export const sliceEspionageRules = {
  ruleVersion: "slice-espionage-1",
  previewDefenderScanLevel: 5,
  coverage: {
    capacityPerDrone: {
      resources: 50,
      buildings: 1,
      troops: 100,
      carriers: 2,
      ships: 25
    },
    arrayCapacityBonusPerLevel: 0.15,
    intelligenceTierMinimumEffectiveDrones: {
      1: 1,
      2: 4,
      3: 12,
      4: 32,
      5: 80
    }
  },
  exposure: {
    droneContribution: 0.008,
    defenderScanContribution: 0.08,
    maximumDetection: 0.95,
    attributedShare: 0.25
  }
} as const;
