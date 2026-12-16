import { sliceBattleRules as sliceBattleRulesV1 } from "./slice-battle-1.js";

export const sliceBattleRulesV2 = {
  ...sliceBattleRulesV1,
  ruleVersion: "slice-battle-2",
  targetPriorityByAttackerRole: {
    fighter: ["interceptor", "fighter", "bomber"],
    bomber: ["fighter", "bomber", "interceptor"],
    interceptor: ["bomber", "interceptor", "fighter"]
  },
  targetingEvidence: "community-workbook-direct-labels",
  targetingAllocation: "weighted-role-output-reconstruction"
} as const;

export const sliceBattleRulesV3 = {
  ...sliceBattleRulesV2,
  ruleVersion: "slice-battle-3",
  loserSideWipe: true
} as const;

export const sliceBattleRulesV4 = {
  ...sliceBattleRulesV3,
  ruleVersion: "slice-battle-4",
  combatModel: "community-workbook-rounds",
  targetingAllocation: "fleet-modifier-cohorts-reconstruction"
} as const;

/** User-approved playtest balance. Historical battles retain their old rolls. */
export const sliceBattleRulesV5 = {
  ...sliceBattleRulesV4,
  ruleVersion: "slice-battle-5",
  loadedCarrierLoss: {
    carrierMk1: [0.25, 0.15], carrierMk2: [0.20, 0.12],
    carrierMk3: [0.15, 0.10], carrierVoid: [0.10, 0.05]
  }
} as const;

/** Defender-first ground combat. Historical battle snapshots retain v1-v5. */
export const sliceBattleRulesV6 = {
  ...sliceBattleRulesV5,
  ruleVersion: "slice-battle-6",
  groundCombatModel: "defender-first-survivor-retaliation",
  groundAttackerLossPpm: 550_000,
  groundDefenderLossPpm: 900_000
} as const;

/** Planet defenses also mitigate ground troops lost to bombardment. */
export const sliceBattleRulesV7 = {
  ...sliceBattleRulesV6,
  ruleVersion: "slice-battle-7",
  bombardmentDefenseMitigation: true
} as const;

export const currentBattleRules = sliceBattleRulesV7;

export function usesCombatOnlyCasualties(ruleVersion: string | undefined): boolean {
  return ruleVersion === sliceBattleRulesV3.ruleVersion || usesWorkbookCombat(ruleVersion);
}

export function usesWorkbookCombat(ruleVersion: string | undefined): boolean {
  return ruleVersion === sliceBattleRulesV4.ruleVersion
    || ruleVersion === sliceBattleRulesV5.ruleVersion
    || ruleVersion === sliceBattleRulesV6.ruleVersion
    || ruleVersion === sliceBattleRulesV7.ruleVersion;
}

export function getBattleRules(ruleVersion: string) {
  if (ruleVersion === sliceBattleRulesV1.ruleVersion) return sliceBattleRulesV1;
  if (ruleVersion === sliceBattleRulesV2.ruleVersion) return sliceBattleRulesV2;
  if (ruleVersion === sliceBattleRulesV3.ruleVersion) return sliceBattleRulesV3;
  if (ruleVersion === sliceBattleRulesV4.ruleVersion) return sliceBattleRulesV4;
  if (ruleVersion === sliceBattleRulesV5.ruleVersion) return sliceBattleRulesV5;
  if (ruleVersion === sliceBattleRulesV6.ruleVersion) return sliceBattleRulesV6;
  if (ruleVersion === sliceBattleRulesV7.ruleVersion) return sliceBattleRulesV7;
  throw new Error(`Unsupported battle rule version: ${ruleVersion}`);
}
