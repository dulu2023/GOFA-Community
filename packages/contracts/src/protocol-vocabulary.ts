// Wire vocabulary and validation bounds, not economy or combat balancing tables.
// Content parity tests require an explicit protocol update when runtime rules change.
export const CARRIER_MODELS = ["carrierMk1", "carrierMk2", "carrierMk3", "carrierVoid"] as const;
export const ASSIGNABLE_FLEET_SHIP_MODELS = [
  "fighter", "bomber", "interceptor", "freighterMk1", "freighterMk2",
  "fighterMk2", "bomberMk2", "interceptorMk2", "fighterMk3", "bomberMk3", "interceptorMk3"
] as const;
export const COMMANDER_SKILL_KEYS = [
  "metalSpecialist", "gasSpecialist", "crystalSpecialist", "bargaining",
  "storageSpecialist", "smuggler", "planetaryConstruction", "engineer",
  "governance", "supremeCommand", "aquadron", "cartography", "sharpShooter"
] as const;
export const MOTHERSHIP_MODULE_TYPES = ["core", "harbor", "shield", "defenseSupport", "blueprintResearch"] as const;
export const BLUEPRINT_TYPES = [
  "fighterMk2Blueprint", "bomberMk2Blueprint", "interceptorMk2Blueprint", "freighterMk2Blueprint",
  "carrierMk2Blueprint", "fighterMk3Blueprint", "bomberMk3Blueprint", "interceptorMk3Blueprint", "carrierMk3Blueprint"
] as const;
export const GODSTONE_TYPES = ["redGodstone", "yellowGodstone", "blueGodstone"] as const;
export const PLANET_TECHNOLOGY_TYPES = ["metalExtraction", "gasExtraction", "crystalExtraction", "planetaryStorage", "shipDefense"] as const;
export const STRUCTURE_FUNCTION_KINDS = [
  "trainTroops", "buildShip", "buildCarrier", "researchTechnology", "researchBlueprint",
  "certifyBlueprint", "adaptBlueprint", "manufactureSpyDrones", "quickScan", "deepScan", "extractGodstone"
] as const;
export const STRUCTURE_FUNCTION_ITEM_KEYS = [
  "groundForces", ...ASSIGNABLE_FLEET_SHIP_MODELS, "carrierMk1", "carrierMk2", "carrierMk3", "carrierVoid",
  ...PLANET_TECHNOLOGY_TYPES, ...BLUEPRINT_TYPES, "spyDrone", "quickScan", "deepScan", ...GODSTONE_TYPES
] as const;
export const STRUCTURE_TYPES = [
  "headquarters", "metalExtractor", "gasExtractor", "crystalExtractor", "barracks", "shipyard",
  "laboratory", "scanningArray", "planetaryDefense", "storageTradeCenter", "citadelRelicCenter"
] as const;
export const CONTRACT_MAX_STRUCTURE_LEVEL = 20;
export const CONTRACT_MAX_MOTHERSHIP_LEVEL = 20;
export const CONTRACT_MAX_CARRIER_LEVEL = 20;
export const CONTRACT_MAX_COMMANDER_LEVEL = 10000;
// Cumulative XP for level 10000: original linear costs, then an exponential
// multiplier of (1001 / 1000)^(level - 5000) on each post-5000 level cost.
export const CONTRACT_MAX_COMMANDER_XP = 179_932_299_449;
export const CONTRACT_MAX_COMMANDER_SKILL_LEVEL = 10;
export const CONTRACT_MAX_FUNCTION_QUANTITY = 2_147_483_647;
export const CONTRACT_STRUCTURE_RULE_VERSIONS = [
  "slice-planet-base-1", "slice-planet-base-2", "slice-planet-base-3", "slice-planet-base-4", "slice-planet-base-5"
] as const;
export const CONTRACT_STRUCTURE_FUNCTION_RULE_VERSIONS = [
  "slice-structure-function-1", "slice-structure-function-2", "slice-structure-function-3", "slice-structure-function-4", "slice-structure-function-5"
] as const;
export const CONTRACT_COMMANDER_SKILL_RULE_VERSION = "commander-skill-1";
export const CONTRACT_MOTHERSHIP_RULE_VERSION = "slice-mothership-2";
export const CONTRACT_RELIC_PRODUCTION_INTERVAL_MS = 11 * 60 * 60_000;
export const CONTRACT_MIN_DISTANCE_EFFICIENCY_PPM = 2_500;
export const CONTRACT_MAX_DISTANCE_EFFICIENCY_PPM = 10_000;
export const CONTRACT_MOTHERSHIP_BLUEPRINT_QUEUES = [
  { minimumLevel: 1, count: 1 }, { minimumLevel: 10, count: 2 }, { minimumLevel: 20, count: 3 }
] as const;

export function incomingIntelDisclosure(levelValue: number) {
  const level = Math.max(1, Math.trunc(levelValue));
  return { scale: level >= 4, coarse: level >= 7, exact: level >= 10, attacker: level >= 13, origin: level >= 14 };
}
