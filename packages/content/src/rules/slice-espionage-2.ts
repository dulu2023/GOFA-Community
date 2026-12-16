import { sliceEspionageRules as sliceEspionageRulesV1 } from "./slice-espionage-1.js";

export const sliceEspionageRulesV2 = {
  ...sliceEspionageRulesV1,
  ruleVersion: "slice-espionage-2",
  coverage: {
    ...sliceEspionageRulesV1.coverage,
    categoryMinimumTier: {
      resources: 1,
      buildings: 2,
      troops: 3,
      carriers: 4,
      ships: 5
    }
  }
} as const;
