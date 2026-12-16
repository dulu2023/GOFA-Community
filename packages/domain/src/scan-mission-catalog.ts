import { createRandom } from "./random.js";

export type ScanMissionCatalogEntry = {
  catalogKey: string;
  displayName: string;
  level: number;
  skullCount: 0 | 1 | 3;
  canonicalDurationMs: number;
  combatXp: number;
  missionXp: number;
  credits: number;
  enemyMk1: number;
  enemyMk2: number;
  specialRewardNote: string | null;
};

const HOUR_MS = 60 * 60 * 1_000;
// Excel takes precedence. User-confirmed playtest interpolation: task levels
// 1..10 span the documented endpoints; round only to integer parts per million.
function linearChancePpm(level: number, minimum: number, maximum: number): number {
  return Math.round(minimum + (maximum - minimum) * (Math.min(10, Math.max(1, level)) - 1) / 9);
}
const isPirateKey = (key: string) => /^(base|elite|outpost-s1|outpost-s3)-/.test(key);
export function scanMissionBlueprintChancePpm(entry: Pick<ScanMissionCatalogEntry, "catalogKey" | "level">): number {
  if (entry.catalogKey.startsWith("abandoned-")) return linearChancePpm(entry.level, 100_000, 300_000);
  if (entry.catalogKey.startsWith("shell-")) return linearChancePpm(entry.level, 200_000, 300_000);
  if (isPirateKey(entry.catalogKey)) return 10_000;
  return 0;
}
export function scanMissionGodstoneChancePpm(entry: Pick<ScanMissionCatalogEntry, "catalogKey" | "level">): number {
  if (entry.catalogKey.startsWith('abandoned-')) return 300_000;
  if (entry.catalogKey.startsWith('anomaly-')) return linearChancePpm(entry.level, 500_000, 600_000);
  if (isPirateKey(entry.catalogKey)) return 10_000;
  return 0;
}
export function scanMissionResourceAmount(entry: Pick<ScanMissionCatalogEntry, "catalogKey" | "level">): number {
  if (entry.catalogKey.startsWith('abandoned-')) return 2_000 * entry.level;
  if (/^(shell|anomaly)-/.test(entry.catalogKey)) return 6_000 * entry.level;
  if (entry.catalogKey.startsWith('outpost-s3-')) return 9_000 * entry.level;
  return 0;
}
function rewardNote(catalogKey: string, level: number): string {
  const row = {catalogKey, level};
  const notes: string[] = [];
  const amount = scanMissionResourceAmount(row);
  const blueprint = scanMissionBlueprintChancePpm(row);
  const godstone = scanMissionGodstoneChancePpm(row);
  const percent = (ppm: number) => Number((ppm / 10_000).toFixed(2));
  if (amount) notes.push(`随机一种资源 ${amount}（需舰队剩余载荷）`);
  if (blueprint) notes.push(`${percent(blueprint)}%概率掉落图纸`);
  if (godstone) notes.push(`${percent(godstone)}%概率掉落神石（随机颜色一颗）`);
  return notes.join('；');
}

function entry(
  catalogKey: string,
  displayName: string,
  level: number,
  skullCount: 0 | 1 | 3,
  hours: number,
  enemyMk1: number,
  enemyMk2: number,
  combatXp: number,
  missionXp: number,
  credits: number
): ScanMissionCatalogEntry {
  return {
    catalogKey,
    displayName,
    level,
    skullCount,
    canonicalDurationMs: hours * HOUR_MS,
    combatXp,
    missionXp,
    credits,
    enemyMk1,
    enemyMk2,
    specialRewardNote: rewardNote(catalogKey, level)
  };
}

const levels = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

const knownCombatXp: Record<string, number> = {
  "base-l5": 2_120,
  "base-l9": 5_616,
  "outpost-s1-l1": 468,
  "outpost-s1-l3-a": 1_014,
  "outpost-s1-l3-b": 1_014,
  "outpost-s1-l6": 1_638,
  "outpost-s1-l7": 2_106,
  "outpost-s1-l9": 2_652,
  "outpost-s3-l1": 702,
  "outpost-s3-l2": 1_404,
  "outpost-s3-l7": 4_914
};

const combatXpFor = (catalogKey: string, fallback: number) => knownCombatXp[catalogKey] ?? fallback;

const abandonedEntries = levels(10).map((level) =>
  entry(`abandoned-l${level}`, "废弃", level, 0, 3, 0, 0, 0, 600 * level, 0));
const shellEntries = levels(10).map((level) =>
  entry(`shell-l${level}`, "外壳", level, 0, 3, 0, 0, 0, 2_500 * level, 0));
const anomalyEntries = levels(10).flatMap((level) => [
  entry(`anomaly-l${level}`, "异常", level, 0, 2.5, 0, 0, 0, 2_500 * level, 0),
  ...(level === 4 ? [entry("anomaly-l4-b", "异常", level, 0, 2.5, 0, 0, 0, 10_000, 0)] : [])
]);
const baseEntries = levels(10).map((level) => {
  const catalogKey = `base-l${level}`;
  return entry(catalogKey, "基地", level, 1, 2, 3 * level, level,
    combatXpFor(catalogKey, 400 * level), 10 * level, 10 * level);
});
const eliteEntries = levels(10).map((level) => {
  const catalogKey = `elite-l${level}`;
  // User source priority: workbook wins over the conflicting Word table.
  // Only new discoveries use this catalogue; existing missions keep snapshots.
  return entry(catalogKey, "精英", level, 1, 2, 3 * level, level,
    combatXpFor(catalogKey, 0), 10 * level, 20 * level);
});
const outpostS1Entries = levels(10).flatMap((level) => {
  const mk2 = Math.max(1, Math.ceil(level / 2));
  const suffixes = level === 3 ? ["a", "b"] : [undefined];
  return suffixes.map((suffix) => {
    const catalogKey = `outpost-s1-l${level}${suffix ? `-${suffix}` : ""}`;
    return entry(catalogKey, "前哨", level, 1, 2, level, mk2,
      combatXpFor(catalogKey, 300 * level), 10 * level, 5 * level);
  });
});
const outpostS3Entries = levels(10).map((level) => {
  const catalogKey = `outpost-s3-l${level}`;
  return entry(catalogKey, "前哨", level, 3, 3, 4 * level, level,
    combatXpFor(catalogKey, 702 * level), 10 * level, 10 * level);
});

export const scanMissionCatalog = [
  ...abandonedEntries,
  ...shellEntries,
  ...anomalyEntries,
  ...baseEntries,
  ...eliteEntries,
  ...outpostS1Entries,
  ...outpostS3Entries
] as const satisfies readonly ScanMissionCatalogEntry[];

export function describeScanMissionEnemy(input: Pick<ScanMissionCatalogEntry, "enemyMk1" | "enemyMk2">): string {
  if (input.enemyMk1 === 0 && input.enemyMk2 === 0) return "未发现敌舰";
  if (input.enemyMk1 <= 3 && input.enemyMk2 <= 1) return "少量 Mk I，极少量 Mk II";
  if (input.enemyMk1 <= 10 && input.enemyMk2 <= 5) return "中等规模 Mk I，少量 Mk II";
  return "较大规模 Mk I，中等规模 Mk II";
}

export function playtestScanMissionDurationMs(canonicalDurationMs: number): number {
  if (!Number.isFinite(canonicalDurationMs) || canonicalDurationMs <= 0) {
    throw new RangeError("Canonical duration must be positive");
  }
  return Math.max(1_000, Math.round(canonicalDurationMs / 60));
}

export function selectScanMissionCatalogEntry(input: {
  scanType: "quick" | "deep";
  scanLevel: number;
  seed: string;
}): ScanMissionCatalogEntry {
  if (!Number.isInteger(input.scanLevel) || input.scanLevel < 1) {
    throw new RangeError("Scan level must be a positive integer");
  }
  const eligible = scanMissionCatalog.filter((candidate) => candidate.level <= input.scanLevel);
  const preferred = eligible.filter((candidate) => input.scanType === "quick"
    ? candidate.skullCount === 0
    : true);
  const pool = preferred.length > 0 ? preferred : eligible;
  if (pool.length === 0) throw new RangeError("SCAN_MISSION_POOL_EMPTY");
  return createRandom(`scan-mission-catalog-1:${input.scanType}:${input.seed}`).pick(pool);
}
