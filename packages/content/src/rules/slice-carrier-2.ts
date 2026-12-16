export const CARRIER_MODELS = ["carrierMk1", "carrierMk2", "carrierMk3", "carrierVoid"] as const;
export type CarrierModel = (typeof CARRIER_MODELS)[number];

export const carrierRules = {
  ruleVersion: "slice-carrier-2",
  maximumLevel: 20,
  baseTonnage: 0,
  referenceSpeed: 1_000,
  effectCurve: "linear-reconstruction-to-level-20",
  models: {
    carrierMk1: {
      label: "一型航母", baseHangar: 75, hangarPerLevel: 2,
      baseSpeed: 1_000,
      effectsAtMaximum: {
        redGodstone: { bonusPpm: 250_000, evidence: "reconstructed-from-mk3-red-level-20" },
        blueGodstone: { bonusPpm: 250_000, evidence: "reconstructed-from-mk3-blue-level-20" },
        yellowGodstone: { bonusPpm: 1_000_000, evidence: "reconstructed-from-observed-level-20-paths" }
      }
    },
    carrierMk2: {
      label: "二型航母", baseHangar: 100, hangarPerLevel: 3,
      baseSpeed: 1_500,
      effectsAtMaximum: {
        redGodstone: { bonusPpm: 250_000, evidence: "reconstructed-from-mk3-red-level-20" },
        blueGodstone: { bonusPpm: 250_000, evidence: "reconstructed-from-mk3-blue-level-20" },
        yellowGodstone: { bonusPpm: 1_000_000, evidence: "direct-mk2-yellow-level-20" }
      }
    },
    carrierMk3: {
      label: "三型航母", baseHangar: 150, hangarPerLevel: 5,
      baseSpeed: 1_250,
      effectsAtMaximum: {
        redGodstone: { bonusPpm: 250_000, evidence: "direct-mk3-red-level-20" },
        blueGodstone: { bonusPpm: 250_000, evidence: "direct-mk3-blue-level-20" },
        yellowGodstone: { bonusPpm: 1_000_000, evidence: "reconstructed-from-observed-level-20-paths" }
      }
    },
    carrierVoid: {
      label: "VOID 航母", baseHangar: 400, hangarPerLevel: 20,
      baseSpeed: 2_000,
      effectsAtMaximum: {
        redGodstone: { bonusPpm: 650_000, evidence: "direct-void-red-level-20-screenshot-20260921" },
        blueGodstone: { bonusPpm: 650_000, evidence: "user-confirmed-parity-with-void-red-20260928" },
        yellowGodstone: { bonusPpm: 1_500_000, evidence: "direct-void-yellow-level-20" }
      }
    }
  },
  freighterTonnage: { freighterMk1: 1_200, freighterMk2: 13_200 }
} as const;
