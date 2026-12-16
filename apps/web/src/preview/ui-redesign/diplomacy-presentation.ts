import type { ViewerAffiliation } from "@gofa/contracts";

// Territorial fill and readable commander text are different in the original.
export const VOID_DIPLOMACY_COLOR = "#ae0692";
// Sampled from 0018.jpg and yz/0051.png: pale pink, not ally purple or enemy red.
export const VOID_LABEL_COLOR = "#f0b8e8";
type DiplomaticSystem = {ownerId: string | null; allianceId?: string | null; voidPresence?: boolean};
// A Void outpost colors a region even without majority control. These IDs are
// rendering groups only; never replace the actual owner in game state.
export function diplomacyTerritory(system: DiplomaticSystem): DiplomaticSystem {
  return system.voidPresence ? {ownerId: "void-presence", allianceId: "void-presence"} : system;
}
export function diplomacyColor(system: {affiliation: ViewerAffiliation; ownerId: string | null; voidPresence?: boolean}): string {
  return system.voidPresence ? VOID_DIPLOMACY_COLOR : system.ownerId ? DIPLOMACY_COLORS[system.affiliation] : "#a8b6bd";
}

// Chinese gameplay legend: Image_1787044217887_585.png and
// Image_1787043948738_719.png in gofa截图集-yz. Presentation only.
export const DIPLOMACY_COLORS: Record<ViewerAffiliation, string> = {
  self: "#00b5d5",
  sameAlliance: "#7900c5",
  diplomaticFriend: "#18cf00",
  neutral: "#a7adaf",
  hostile: "#c60916"
};
export const DIPLOMACY_LABEL_COLORS: Record<ViewerAffiliation, string> = {
  self: "#9ceaf4",
  sameAlliance: "#c4a2e9",
  diplomaticFriend: "#bbeaa0",
  neutral: "#eee887",
  hostile: "#f49391"
};
