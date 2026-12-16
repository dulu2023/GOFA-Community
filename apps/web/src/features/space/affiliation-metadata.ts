import type { ViewerAffiliation } from "@gofa/contracts";

export const AFFILIATION_COLORS: Record<ViewerAffiliation, string> = {
  self: "#22cce8",
  sameAlliance: "#55c77b",
  diplomaticFriend: "#a879e8",
  neutral: "#e2b84f",
  hostile: "#e64b78"
};

export const AFFILIATION_LABELS: Record<ViewerAffiliation, string> = {
  self: "己方",
  sameAlliance: "同联盟",
  diplomaticFriend: "盟友",
  neutral: "中立",
  hostile: "敌对"
};
