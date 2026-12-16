/**
 * Runtime rule catalog. Wire contracts should depend on primitive schemas only;
 * this compatibility catalog is the single bridge for legacy rule-aware validators.
 * @deprecated Import a specific rule family from this package instead. This
 * barrel remains only for staged migration and should not be used by Web code.
 */
export { incomingIntelRules } from "./rules/slice-incoming-intel-1.js";
export { CARRIER_MODELS, carrierRules } from "./rules/slice-carrier-2.js";
export { COMMANDER_SKILL_KEYS, commanderSkillRules } from "./rules/commander-skill-1.js";
export { MOTHERSHIP_MODULE_TYPES, mothershipRules } from "./rules/slice-mothership-1.js";
export {
  RELIC_PRODUCTION_INTERVAL_MS,
  STRUCTURE_TYPES,
  slicePlanetBaseRules
} from "./rules/slice-planet-base-1.js";
export { slicePlanetBaseV2Rules } from "./rules/slice-planet-base-2.js";
export { slicePlanetBaseV3Rules } from "./rules/slice-planet-base-3.js";
export { slicePlanetBaseV4Rules } from "./rules/slice-planet-base-4.js";
export {
  ASSIGNABLE_FLEET_SHIP_MODELS,
  BLUEPRINT_TYPES,
  GODSTONE_TYPES,
  PLANET_TECHNOLOGY_TYPES,
  STRUCTURE_FUNCTION_ITEM_KEYS,
  STRUCTURE_FUNCTION_KINDS
} from "./rules/slice-structure-function-1.js";
