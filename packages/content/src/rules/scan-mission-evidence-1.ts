export type ScanMissionEvidenceEntry = {
  catalogKey: string;
  displayName: string;
  runtimeStatus: "integrated" | "gap";
  evidence: {
    screenshot: boolean;
    workbook: boolean;
  };
  sourceFiles: readonly string[];
  candidate: {
    canonicalDurationHours: number | null;
    missionXpFormula: string | null;
    creditsFormula: string | null;
    note: string;
  };
};

export const scanMissionEvidenceRules = {
  ruleVersion: "scan-mission-evidence-1",
  runtimeCatalogVersion: "entity-catalog-1"
} as const;

const screenshotSource = "Community rules";
const workbookSource = "Community rules";

const entry = (
  catalogKey: string,
  displayName: string,
  runtimeStatus: ScanMissionEvidenceEntry["runtimeStatus"],
  evidence: ScanMissionEvidenceEntry["evidence"],
  candidate: ScanMissionEvidenceEntry["candidate"]
): ScanMissionEvidenceEntry => ({
  catalogKey,
  displayName,
  runtimeStatus,
  evidence,
  sourceFiles: [
    ...(evidence.screenshot ? [screenshotSource] : []),
    ...(evidence.workbook ? [workbookSource] : [])
  ],
  candidate
});

export const scanMissionEvidenceCatalog = [
  entry("abandoned", "废弃", "integrated", { screenshot: true, workbook: true }, {
    canonicalDurationHours: 3,
    missionXpFormula: "600 × 等级",
    creditsFormula: "0",
    note: "历史表格和截图支持；特殊奖励概率仍为候选说明"
  }),
  entry("anomaly", "异常", "integrated", { screenshot: true, workbook: true }, {
    canonicalDurationHours: 2.5,
    missionXpFormula: "2500 × 等级",
    creditsFormula: "0",
    note: "历史表格和截图支持；神石概率未验证"
  }),
  entry("shell", "外壳", "integrated", { screenshot: true, workbook: true }, {
    canonicalDurationHours: 3,
    missionXpFormula: "2500 × 等级",
    creditsFormula: "0",
    note: "历史表格和截图支持；蓝图概率未验证"
  }),
  entry("outpost-s1", "前哨", "integrated", { screenshot: true, workbook: true }, {
    canonicalDurationHours: 2,
    missionXpFormula: "10 × 等级",
    creditsFormula: "5 × 等级",
    note: "1 骷髅候选分支；当前目录覆盖等级 1-10，并保留等级 3 的重复明细"
  }),
  entry("outpost-s3", "前哨", "integrated", { screenshot: true, workbook: true }, {
    canonicalDurationHours: 3,
    missionXpFormula: "10 × 等级",
    creditsFormula: "10 × 等级",
    note: "3 骷髅候选分支；当前目录覆盖等级 1-10"
  }),
  entry("base", "基地", "integrated", { screenshot: true, workbook: true }, {
    canonicalDurationHours: 2,
    missionXpFormula: "10 × 等级",
    creditsFormula: "10 × 等级",
    note: "历史表格和截图支持；当前目录覆盖等级 1-10"
  }),
  entry("lair", "老巢", "gap", { screenshot: true, workbook: false }, {
    canonicalDurationHours: null,
    missionXpFormula: null,
    creditsFormula: null,
    note: "有历史截图，但没有可确认的当前目录映射；不进入 v0.1 任务池"
  }),
  entry("elite", "精英", "integrated", { screenshot: true, workbook: true }, {
    canonicalDurationHours: 2,
    missionXpFormula: "10 × 等级",
    creditsFormula: "20 × 等级",
    note: "历史表格和截图支持；敌舰按公式覆盖等级 1-10，战斗强度缺失等级保留为 0"
  })
] as const satisfies readonly ScanMissionEvidenceEntry[];

export function scanMissionEvidenceByKey(
  catalogKey: string
): ScanMissionEvidenceEntry | undefined {
  return scanMissionEvidenceCatalog.find((entry) => entry.catalogKey === catalogKey);
}
