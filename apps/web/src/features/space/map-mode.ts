import type {
  Alliance,
  GalaxyMapSystem,
  StarSystem,
  ViewerAffiliation
} from "#contracts";
import { AFFILIATION_COLORS, AFFILIATION_LABELS } from "./affiliation-metadata.js";

export type MapMode = "ownership" | "diplomacy" | "resources" | "colonization";

const UNKNOWN_COLOR = "#dce7eb";
const COLONIZATION_COLORS: Record<GalaxyMapSystem["colonization"]["band"], string> = {
  high: "#55c77b",
  medium: "#e5bd4f",
  low: "#df5d67",
  unavailable: UNKNOWN_COLOR
};

export type MapModeTone =
  | "controlled"
  | "uncontrolled"
  | ViewerAffiliation
  | "resources"
  | "unknown"
  | GalaxyMapSystem["colonization"]["band"];

export type SystemMapModeView = {
  mode: MapMode;
  tone: MapModeTone;
  color: string;
  badge: string;
  accessibleLabel: string;
  opacity: number;
  summary: ReadonlyArray<{ label: string; value: string }>;
  intel: GalaxyMapSystem | null;
};

const numberFormat = new Intl.NumberFormat("zh-CN");

function format(value: number): string {
  return numberFormat.format(value);
}

function resourceSummary(
  planetCount: number,
  intel: GalaxyMapSystem | null
): SystemMapModeView["summary"] {
  return [
    { label: "星球", value: format(planetCount) },
    { label: "金属", value: intel ? format(intel.ownAssets.inventory.metal) : "--" },
    { label: "水晶", value: intel ? format(intel.ownAssets.inventory.crystal) : "--" },
    { label: "燃气", value: intel ? format(intel.ownAssets.inventory.gas) : "--" },
    { label: "无人机", value: intel ? format(intel.ownAssets.spyDrones) : "--" },
    { label: "陆战队", value: intel ? format(intel.ownAssets.marines) : "--" },
    { label: "舰船", value: intel ? format(intel.ownAssets.ships) : "--" }
  ];
}

function unknownView(system: StarSystem, mode: MapMode): SystemMapModeView {
  const planetCount = system.planets.length;
  return {
    mode,
    tone: "unknown",
    color: UNKNOWN_COLOR,
    badge: `无情报 · ${planetCount}`,
    accessibleLabel: `${system.name}，星图情报不可用，${planetCount} 颗星球`,
    opacity: 0.34,
    summary: mode === "resources"
      ? resourceSummary(planetCount, null)
      : [
          { label: "星球", value: format(planetCount) },
          { label: "情报", value: "--" }
        ],
    intel: null
  };
}

export function deriveSystemMapModeView(
  system: StarSystem,
  intel: GalaxyMapSystem | null,
  alliances: readonly Alliance[],
  mode: MapMode
): SystemMapModeView {
  if (!intel) return unknownView(system, mode);

  const planetCount = intel.planetCount;
  const controller = intel.controllerAllianceId
    ? alliances.find((alliance) => alliance.id === intel.controllerAllianceId) ?? null
    : null;
  const soloControl = intel.controllerAllianceId === null
    && intel.controlAffinity !== null;
  const soloSelfControl = soloControl
    && intel.controlAffinity === "self";

  if (mode === "ownership") {
    if (soloSelfControl) {
      return {
        mode,
        tone: "self",
        color: AFFILIATION_COLORS.self,
        badge: `${AFFILIATION_LABELS.self} · ${planetCount}`,
        accessibleLabel: `${system.name}，己方控制，${planetCount} 颗星球`,
        opacity: 1,
        summary: [
          { label: "控制者", value: "己方" },
          { label: "星球", value: format(planetCount) }
        ],
        intel
      };
    }
    if (soloControl) {
      return {
        mode,
        tone: "neutral",
        color: AFFILIATION_COLORS.neutral,
        badge: `${AFFILIATION_LABELS.neutral} · ${planetCount}`,
        accessibleLabel: `${system.name}，中立玩家控制，${planetCount} 颗星球`,
        opacity: 1,
        summary: [
          { label: "控制者", value: "中立玩家" },
          { label: "星球", value: format(planetCount) }
        ],
        intel
      };
    }
    if (intel.controllerAllianceId === null) {
      return {
        mode,
        tone: "uncontrolled",
        color: UNKNOWN_COLOR,
        badge: `无控制 · ${planetCount}`,
        accessibleLabel: `${system.name}，无联盟控制，${planetCount} 颗星球`,
        opacity: 0.48,
        summary: [
          { label: "控制联盟", value: "无" },
          { label: "星球", value: format(planetCount) }
        ],
        intel
      };
    }

    const tag = controller?.tag ?? "?";
    return {
      mode,
      tone: "controlled",
      color: controller?.color ?? UNKNOWN_COLOR,
      badge: `[${tag}] · ${planetCount}`,
      accessibleLabel: `${system.name}，${tag} 联盟控制，${planetCount} 颗星球`,
      opacity: 1,
      summary: [
        { label: "控制联盟", value: controller ? `[${controller.tag}] ${controller.name}` : "未知" },
        { label: "星球", value: format(planetCount) }
      ],
      intel
    };
  }

  if (mode === "diplomacy") {
    // Void presence is intentionally not a majority-control rule. A single
    // Void outpost makes the whole system hostile on the diplomacy overlay.
    if (intel.voidPresence) {
      return {
        mode,
        tone: "hostile",
        color: "#ae0692",
        badge: `敌对 · ${planetCount}`,
        accessibleLabel: `${system.name}，外交关系敌对（Void），${planetCount} 颗星球`,
        opacity: 1,
        summary: [
          { label: "关系", value: "敌对（Void）" },
          { label: "星球", value: format(planetCount) }
        ],
        intel
      };
    }
    if (intel.controllerAllianceId === null && !soloControl) {
      return {
        mode,
        tone: "uncontrolled",
        color: UNKNOWN_COLOR,
        badge: `无控制 · ${planetCount}`,
        accessibleLabel: `${system.name}，无联盟控制，${planetCount} 颗星球`,
        opacity: 0.48,
        summary: [
          { label: "关系", value: "无控制" },
          { label: "星球", value: format(planetCount) }
        ],
        intel
      };
    }

    const affiliation = intel.controlAffinity ?? "neutral";
    const affiliationLabel = AFFILIATION_LABELS[affiliation];
    return {
      mode,
      tone: affiliation,
      color: AFFILIATION_COLORS[affiliation],
      badge: `${affiliationLabel} · ${planetCount}`,
      accessibleLabel: `${system.name}，外交关系${affiliationLabel}，${planetCount} 颗星球`,
      opacity: 1,
      summary: [
        { label: "关系", value: affiliationLabel },
        { label: soloControl ? "控制者" : "控制联盟", value: soloControl ? "中立玩家" : controller ? `[${controller.tag}] ${controller.name}` : "未知" },
        { label: "星球", value: format(planetCount) }
      ],
      intel
    };
  }

  if (mode === "resources") {
    const summary = resourceSummary(planetCount, intel);
    const shortLabels: Record<string, string> = {
      星球: "星",
      金属: "金",
      水晶: "晶",
      燃气: "气",
      无人机: "侦",
      陆战队: "陆",
      舰船: "舰"
    };
    return {
      mode,
      tone: "resources",
      color: "#22cce8",
      badge: summary.map((item) => `${shortLabels[item.label]}${item.value}`).join(" "),
      accessibleLabel: `${system.name}，己方资源：${summary.map((item) => `${item.label} ${item.value}`).join("，")}`,
      opacity: 1,
      summary,
      intel
    };
  }

  const { emptyPlanets, citadelPlanets, band } = intel.colonization;
  const badge = `空 ${emptyPlanets} / ${planetCount} · ◆${citadelPlanets}`;
  return {
    mode,
    tone: band,
    color: COLONIZATION_COLORS[band],
    badge,
    accessibleLabel: `${system.name}，${emptyPlanets} 颗空星球，共 ${planetCount} 颗，堡垒星 ${citadelPlanets} 颗`,
    opacity: band === "unavailable" ? 0.28 : 1,
    summary: [
      { label: "空星球", value: format(emptyPlanets) },
      { label: "总星球", value: format(planetCount) },
      { label: "堡垒星", value: format(citadelPlanets) }
    ],
    intel
  };
}
