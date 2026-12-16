export const CARRIER_MODELS = ["carrierMk1", "carrierMk2", "carrierMk3"] as const;
export type CarrierModel = (typeof CARRIER_MODELS)[number];

export const carrierRules = {
  ruleVersion: "slice-carrier-1",
  maximumLevel: 20,
  baseTonnage: 0,
  models: {
    carrierMk1: { label: "一型航母", baseHangar: 75, hangarPerLevel: 2 },
    carrierMk2: { label: "二型航母", baseHangar: 100, hangarPerLevel: 3 },
    carrierMk3: { label: "三型航母", baseHangar: 150, hangarPerLevel: 5 }
  },
  freighterTonnage: { freighterMk1: 1_200, freighterMk2: 13_200 }
} as const;
