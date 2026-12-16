export const COMMANDER_SKILL_KEYS = [
  "metalSpecialist",
  "gasSpecialist",
  "crystalSpecialist",
  "bargaining",
  "storageSpecialist",
  "smuggler",
  "planetaryConstruction",
  "engineer",
  "governance",
  "supremeCommand",
  "aquadron",
  "cartography",
  "sharpShooter"
] as const;

export type CommanderSkillKey = (typeof COMMANDER_SKILL_KEYS)[number];

// Listed for fidelity, but never charge points before their runtime rules exist.
export const DEFERRED_COMMANDER_SKILLS: readonly CommanderSkillKey[] = ["sharpShooter"];

export const commanderSkillRules = {
  ruleVersion: "commander-skill-1",
  maximumLevel: 10,
  // Original skill screenshot: level 8 -> 9 costs 9. Future purchases only;
  // existing allocations and immutable receipts are never repriced.
  allocationCosts: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  multiplierDenominator: 1_000_000,
  tradeYieldDenominator: 10_000,
  maximumTradeYieldBasisPoints: 9_500,
  definitions: {
    metalSpecialist: { label: "金属专家", multiplierPpmPerLevel: 40_000 },
    gasSpecialist: { label: "气体专家", multiplierPpmPerLevel: 40_000 },
    crystalSpecialist: { label: "晶体专家", multiplierPpmPerLevel: 40_000 },
    bargaining: { label: "议价", multiplierPpmPerLevel: 30_000 },
    storageSpecialist: { label: "仓储专家", multiplierPpmPerLevel: 40_000 },
    smuggler: { label: "走私者", multiplierPpmPerLevel: 30_000 },
    planetaryConstruction: { label: "行星建设", reductionPpmPerLevel: 20_000 },
    engineer: { label: "工程师", reductionPpmPerLevel: 20_000 },
    governance: { label: "统治力", capacityPerLevel: 1 },
    supremeCommand: { label: "最高统帅", capacityPerLevel: 1 },
    aquadron: { label: "飞行中队", capacityPerLevel: 150 },
    cartography: { label: "地图学", multiplierPpmPerLevel: 10_000 },
    sharpShooter: { label: "狙击手技能", multiplierPpmPerLevel: 20_000 }
  }
} as const;
