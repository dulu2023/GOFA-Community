export const sliceBattleRules = {
  ruleVersion: "slice-battle-1",
  shipPower: {
    fighter: 3,
    fighterMk2: 6,
    fighterMk3: 9,
    bomber: 2,
    bomberMk2: 4,
    bomberMk3: 6,
    interceptor: 4,
    interceptorMk2: 8,
    interceptorMk3: 12,
    freighterMk1: 0,
    freighterMk2: 0
  },
  unknownShipPower: 1,
  minimumShipLossRate: 0.1,
  shipExchangeFactor: 0.55,
  bombardmentDamage: {
    bomber: 2,
    bomberMk2: 4,
    bomberMk3: 6
  },
  groundAttackerLossFactor: 0.55,
  groundDefenderLossFactor: 0.9,
  carrierLoss: {
    minimumChance: 0.05,
    baseChance: 0.1,
    lossFractionChance: 0.35,
    allCombatShipsLostChance: 0.25,
    protectionPerLevel: 0.005,
    maximumLevelProtection: 0.1,
    modelProtection: {
      carrierMk1: 0,
      carrierMk2: 0.05,
      carrierMk3: 0.1,
      carrierVoid: 0.1
    },
    maximumChance: 0.75
  }
} as const;
