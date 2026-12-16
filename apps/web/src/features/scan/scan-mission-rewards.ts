import type { ScanMission } from "@gofa/contracts";
import {
  scanMissionBlueprintChancePpm,
  scanMissionGodstoneChancePpm,
  scanMissionResourceAmount
} from "@gofa/domain";

export type ScanMissionPossibleReward = {
  key: "resources" | "credits" | "combatXp" | "missionXp" | "blueprint" | "godstone" | "metal" | "gas" | "crystal";
  label: string;
  amount: number;
};

/**
 * Public task-card projection. It is derived only from the catalog's reward
 * pool, never from the private reward roll stored on a discovered mission.
 */
export function scanMissionPossibleRewards(mission: ScanMission): ScanMissionPossibleReward[] {
  const catalog = mission.catalog;
  if (catalog) {
    const rewards: ScanMissionPossibleReward[] = [];
    const resourceAmount = scanMissionResourceAmount(catalog);
    if (resourceAmount > 0) rewards.push({ key: "resources", label: "资源", amount: resourceAmount });
    if (catalog.credits > 0) rewards.push({ key: "credits", label: "星际货币", amount: catalog.credits });
    if (catalog.combatXp > 0) rewards.push({ key: "combatXp", label: "战斗经验", amount: catalog.combatXp });
    if (catalog.missionXp > 0) rewards.push({ key: "missionXp", label: "任务经验", amount: catalog.missionXp });
    if (scanMissionBlueprintChancePpm(catalog) > 0) rewards.push({ key: "blueprint", label: "舰船蓝图", amount: 1 });
    if (scanMissionGodstoneChancePpm(catalog) > 0) rewards.push({ key: "godstone", label: "神石", amount: 1 });
    return rewards;
  }

  // Catalog-less historical missions have no public pool metadata. Do not use
  // their private roll until completion; completed legacy missions may still
  // show the concrete result so old saves do not lose reward information.
  const rewards: ScanMissionPossibleReward[] = [];
  if (mission.reward.credits > 0) rewards.push({ key: "credits", label: "星际货币", amount: mission.reward.credits });
  if (mission.status !== "completed") return rewards;
  for (const key of ["metal", "gas", "crystal"] as const) {
    const amount = mission.reward.resources[key];
    if (amount > 0) rewards.push({
      key,
      label: ({ metal: "金属", gas: "燃气", crystal: "水晶" } as const)[key],
      amount
    });
  }
  if (mission.reward.blueprint) rewards.push({ key: "blueprint", label: "舰船蓝图", amount: 1 });
  if (mission.reward.godstone) rewards.push({ key: "godstone", label: "神石", amount: 1 });
  return rewards;
}
