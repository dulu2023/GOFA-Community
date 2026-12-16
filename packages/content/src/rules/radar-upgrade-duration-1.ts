/**
 * Playtest reconstruction, NOT an original full-level table.
 * Target 6 retains the existing 285-minute calibration; the source screenshot
 * does not establish an unmodified base duration. Other levels are reconstructed.
 * Independent from cost versions so old radar prices/refunds stay unchanged.
 * See docs/research/2026-09-21-drone-xp-radar-implementation.md.
 */
export const radarUpgradeDurationRules = {
  ruleVersion: 'radar-upgrade-duration-1',
  minutesByTargetLevel: [12,30,60,110,185,285,390,510,645,795,960,1140,1335,1545,1770,2010,2265,2535,2820,3120]
} as const;
