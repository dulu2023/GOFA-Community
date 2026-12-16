import {
  acceleratePlanetStructureUpgrade,
  cancelPlanetStructureBuild,
  accelerateStructureFunctionJob,
  cancelStructureFunctionJob,
  claimStructureFunctionJob,
  createStructureFunctionJob,
  createPlanetStructure,
  claimPlanetStructureJob,
  claimRelicProduction,
  controlRelicProduction,
  claimDetachedReadyScanJob,
  claimScanMission,
  DevelopmentJobClaimError,
  dropScanMission,
  FleetCommandError,
  FleetFreighterCommandError,
  ScanMissionCommandError,
  ScanMissionReadError,
  listMissionFleetCandidates,
  listScanMissions,
  listScanMissionsPage,
  listPlanetOverview,
  readScanMission,
  readScanMissionsLive,
  startScanMission,
  withdrawScanMission,
  transferFleetFreighters,
  PlanetStructureCommandError,
  readPlanetBase,
  readPlayerReadyScanJobs,
  removePlanetBlueprintIntegration,
  removePlanetTechnology,
  removePlanetStructure,
  StructureFunctionCommandError,
  tradePlanetResources,
  upgradePlanetStructure,
  type Database,
  type PlanetBaseRuleVersion
} from "@gofa/persistence";
import { getBuildingDefinition } from "@gofa/content/entity-catalog";
import { slicePlanetBaseRules } from "@gofa/content/planet-base-rules";
import { slicePlanetBaseV2Rules } from "@gofa/content/planet-base-rules-v2";
import { slicePlanetBaseV3Rules } from "@gofa/content/planet-base-rules-v3";
import { slicePlanetBaseV4Rules } from "@gofa/content/planet-base-rules-v4";
import { slicePlanetBaseV5Rules } from "@gofa/content/planet-base-rules-v5";
import { sliceStructureFunctionRules } from "@gofa/content/structure-function-rules";
import { sliceStructureFunctionV2Rules } from "@gofa/content/structure-function-rules-v2";
import { sliceStructureFunctionV3Rules } from "@gofa/content/structure-function-rules-v3";
import { sliceStructureFunctionV4Rules } from "@gofa/content/structure-function-rules-v4";
import { sliceStructureFunctionV5Rules } from "@gofa/content/structure-function-rules-v5";

// The route layer owns HTTP concerns. This module is the application seam for
// request-independent command orchestration and persistence adapters.
export {
  acceleratePlanetStructureUpgrade,
  cancelPlanetStructureBuild,
  accelerateStructureFunctionJob,
  cancelStructureFunctionJob,
  claimStructureFunctionJob,
  createStructureFunctionJob,
  createPlanetStructure,
  claimPlanetStructureJob,
  claimRelicProduction,
  controlRelicProduction,
  claimDetachedReadyScanJob,
  claimScanMission,
  DevelopmentJobClaimError,
  dropScanMission,
  FleetCommandError,
  FleetFreighterCommandError,
  ScanMissionCommandError,
  ScanMissionReadError,
  listMissionFleetCandidates,
  listScanMissions,
  listScanMissionsPage,
  readScanMission,
  readScanMissionsLive,
  startScanMission,
  withdrawScanMission,
  transferFleetFreighters,
  PlanetStructureCommandError,
  readPlanetBase,
  readPlayerReadyScanJobs,
  removePlanetBlueprintIntegration,
  removePlanetTechnology,
  removePlanetStructure,
  StructureFunctionCommandError,
  tradePlanetResources,
  upgradePlanetStructure,
  getBuildingDefinition
};
export type { Database, PlanetBaseRuleVersion };

export function configuredStructureFunctionRuleVersion(value = process.env.STRUCTURE_FUNCTION_RULE_VERSION) {
  if (value === undefined) return sliceStructureFunctionV4Rules.ruleVersion;
  if (value === sliceStructureFunctionV5Rules.ruleVersion || value === sliceStructureFunctionV4Rules.ruleVersion || value === sliceStructureFunctionV3Rules.ruleVersion
    || value === sliceStructureFunctionV2Rules.ruleVersion || value === sliceStructureFunctionRules.ruleVersion) return value;
  throw new Error(`Unsupported STRUCTURE_FUNCTION_RULE_VERSION: ${value}`);
}

export function configuredPlanetBaseRuleVersion(value = process.env.PLANET_BASE_RULE_VERSION): PlanetBaseRuleVersion {
  if (value === undefined) return slicePlanetBaseV4Rules.ruleVersion;
  if (value === slicePlanetBaseV5Rules.ruleVersion || value === slicePlanetBaseV4Rules.ruleVersion || value === slicePlanetBaseV3Rules.ruleVersion
    || value === slicePlanetBaseV2Rules.ruleVersion || value === slicePlanetBaseRules.ruleVersion) return value;
  throw new Error(`Unsupported PLANET_BASE_RULE_VERSION: ${value}`);
}

export function idempotencyKeyFromBody(body: unknown): string {
  if (!body || typeof body !== "object") return "unknown";
  const value = (body as Record<string, unknown>).idempotencyKey;
  return typeof value === "string" ? value : "unknown";
}

export function readPlayerPlanetOverview(db: Database, playerId: string, now: Date) {
  return listPlanetOverview(db, playerId, now);
}
