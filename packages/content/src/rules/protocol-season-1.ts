const planetCapacitySegment = (
  firstLevel: number,
  lastLevel: number,
  levelStep: number,
  firstNatural: number
) => Array.from(
  { length: Math.floor((lastLevel - firstLevel) / levelStep) + 1 },
  (_, index) => ({
    minimumLevel: firstLevel + index * levelStep,
    natural: firstNatural + index,
    permanentActive: 20,
    seasonalActive: 10
  })
);

const postLevel2000PlanetCapacityMilestones = [
  ...planetCapacitySegment(2_075, 2_975, 75, 77),
  ...planetCapacitySegment(3_100, 4_000, 100, 90),
  ...planetCapacitySegment(4_125, 5_000, 125, 100)
];

// Above L5000 each thousand-level band needs another level of effort for one
// original level of natural capacity growth: 2, 3, 4, 5, then 6 actual levels.
// Sixtieths preserve fractional progress across band boundaries exactly.
export function commanderNaturalGrowthLevel(level: number): number {
  if (level <= 5_000) return level;
  let remaining = level - 5_000;
  let sixtieths = 0;
  for (let levelsPerGrowth = 2; levelsPerGrowth <= 6 && remaining > 0; levelsPerGrowth += 1) {
    const bandLevels = Math.min(1_000, remaining);
    sixtieths += bandLevels * (60 / levelsPerGrowth);
    remaining -= bandLevels;
  }
  return 5_000 + Math.floor(sixtieths / 60);
}

const postLevel5000PlanetCapacityMilestones = (() => {
  const milestones: ReturnType<typeof planetCapacitySegment> = [];
  let previousNatural = 107;
  for (let level = 5_001; level <= 10_000; level += 1) {
    const natural = 107 + Math.floor((commanderNaturalGrowthLevel(level) - 5_000) / 125);
    if (natural > previousNatural) {
      milestones.push({ minimumLevel: level, natural, permanentActive: 20, seasonalActive: 10 });
      previousNatural = natural;
    }
  }
  return milestones;
})();

export const protocolSeason1Rules = {
  ruleVersion: "protocol-season-1",
  expansionQuoteVersion: "expansion-license-1",
  seasonalLicenseSalesCloseDays: 14,
  expansionLicensePrices: {
    // Playtest inventory item: one planet-capacity expander is sold for a
    // single, easy-to-understand credit price. The original screenshots do
    // not expose a readable price, so this is an explicit playtest rule.
    permanent: { creditPrice: 1_999, credentialPrice: 0 },
    seasonal: { creditPrice: 6_000, credentialPrice: 60 }
  },
  maximumCommanderLevel: 10000,
  maximumPlanetLevel: 5000,
  maximumOwnedPermanentExpansionLicenses: 20,
  maximumOwnedSeasonalExpansionLicenses: 10,
  planetCapacityMilestones: [
    { minimumLevel: 1, natural: 4, permanentActive: 1, seasonalActive: 1 },
    { minimumLevel: 5, natural: 8, permanentActive: 2, seasonalActive: 2 },
    { minimumLevel: 10, natural: 12, permanentActive: 3, seasonalActive: 3 },
    { minimumLevel: 15, natural: 16, permanentActive: 4, seasonalActive: 4 },
    // The original evidence confirms continued growth but not every late-level
    // breakpoint. For this playtest continuation, the curve stays visibly active:
    // after level 15 the natural limit gains one slot every 25 commander levels.
    { minimumLevel: 25, natural: 17, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 50, natural: 18, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 75, natural: 19, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 100, natural: 20, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 125, natural: 21, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 150, natural: 22, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 175, natural: 23, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 200, natural: 24, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 225, natural: 25, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 250, natural: 26, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 275, natural: 27, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 300, natural: 28, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 325, natural: 29, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 350, natural: 30, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 375, natural: 31, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 400, natural: 32, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 425, natural: 33, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 450, natural: 34, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 475, natural: 35, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 500, natural: 36, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 525, natural: 37, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 550, natural: 38, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 575, natural: 39, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 600, natural: 40, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 625, natural: 41, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 650, natural: 42, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 675, natural: 43, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 700, natural: 44, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 725, natural: 45, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 750, natural: 46, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 775, natural: 47, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 800, natural: 48, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 825, natural: 49, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 850, natural: 50, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 875, natural: 51, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 900, natural: 52, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 925, natural: 53, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 950, natural: 54, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 975, natural: 55, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1000, natural: 56, permanentActive: 20, seasonalActive: 10 },
    // The post-1000 extension becomes progressively slower: every 50 levels
    // through 2000, then every 75, 100, and 125 levels in each later band.
    { minimumLevel: 1050, natural: 57, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1100, natural: 58, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1150, natural: 59, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1200, natural: 60, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1250, natural: 61, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1300, natural: 62, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1350, natural: 63, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1400, natural: 64, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1450, natural: 65, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1500, natural: 66, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1550, natural: 67, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1600, natural: 68, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1650, natural: 69, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1700, natural: 70, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1750, natural: 71, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1800, natural: 72, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1850, natural: 73, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1900, natural: 74, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 1950, natural: 75, permanentActive: 20, seasonalActive: 10 },
    { minimumLevel: 2000, natural: 76, permanentActive: 20, seasonalActive: 10 },
    ...postLevel2000PlanetCapacityMilestones,
    ...postLevel5000PlanetCapacityMilestones
  ]
} as const;
