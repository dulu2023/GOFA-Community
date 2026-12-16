export type ResourceCost = {
  metal: number;
  gas: number;
  crystal: number;
};

export type ShipEconomySourceRecord = {
  model: string;
  historicalLabel: string;
  historicalUnitCost: ResourceCost;
};

export const shipEconomySource = {
  file: "Community rules",
  versionNote: "约 2016 年旧表；不是当前服务端权威配置",
  unitAssumption: "生产 1 单位、效率 1、船坞 1、无种族和技能加成"
} as const;

export const historicalShipEconomySource: readonly ShipEconomySourceRecord[] = [
  { model: "fighter", historicalLabel: "战斗机 I", historicalUnitCost: { metal: 72, gas: 40, crystal: 8 } },
  { model: "fighterMk2", historicalLabel: "战斗机 II", historicalUnitCost: { metal: 400, gas: 80, crystal: 120 } },
  { model: "interceptor", historicalLabel: "拦截机 I", historicalUnitCost: { metal: 360, gas: 270, crystal: 450 } },
  { model: "interceptorMk2", historicalLabel: "拦截机 II", historicalUnitCost: { metal: 1_350, gas: 1_800, crystal: 2_250 } },
  { model: "bomber", historicalLabel: "轰炸机 I", historicalUnitCost: { metal: 96, gas: 240, crystal: 24 } },
  { model: "bomberMk2", historicalLabel: "轰炸机 II", historicalUnitCost: { metal: 240, gas: 1_320, crystal: 240 } },
  { model: "freighterMk1", historicalLabel: "运输机 I", historicalUnitCost: { metal: 360, gas: 288, crystal: 72 } },
  { model: "freighterMk2", historicalLabel: "运输机 II", historicalUnitCost: { metal: 1_620, gas: 1_440, crystal: 540 } },
  { model: "carrierMk1", historicalLabel: "航母 MK I", historicalUnitCost: { metal: 1_000, gas: 1_000, crystal: 1_000 } },
  { model: "carrierMk2", historicalLabel: "航母 MK II", historicalUnitCost: { metal: 24_000, gas: 57_600, crystal: 33_600 } },
  { model: "carrierMk3", historicalLabel: "航母 MK III", historicalUnitCost: { metal: 86_400, gas: 129_600, crystal: 216_000 } },
  { model: "carrierVoid", historicalLabel: "Void 航母", historicalUnitCost: { metal: 1_000_000, gas: 1_000_000, crystal: 1_000_000 } }
] as const;
