/**
 * Playtest reconstruction, NOT an original full-level table.
 *
 * The only observed original quote is target level 6 at 22,800 gas and
 * 11,400 crystal under unknown account/planet modifiers.  The reconstructed
 * neutral curve uses 24,000 / 12,000 at level 6; the observed quote is then
 * exactly reproduced by the existing 5% planet-efficiency modifier.
 *
 * This policy is applied only to newly submitted scanning-array work.  Old
 * receipts, queued jobs, and removal refunds retain their stored rule version.
 */
export const radarUpgradeCostRules = {
  ruleVersion: "radar-upgrade-cost-1",
  costsByTargetLevel: Array.from({ length: 20 }, (_, index) => ({
    metal: 0,
    gas: 4_000 * (index + 1),
    crystal: 2_000 * (index + 1)
  }))
} as const;
