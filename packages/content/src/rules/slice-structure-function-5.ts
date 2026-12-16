import {sliceStructureFunctionV4Rules,structureFunctionItemsV4} from './slice-structure-function-4.js';

/** User-authorized reconstruction, NOT an original all-level economy table.
 * Chinese gameplay proves one same-colour stone, manual start/claim and XP.
 * Neutral level-1 budget: 350 each / 14 h; each level discounts 1%, through 20.
 * Existing species and commander adjustments still apply after this base quote.
 */
const excavation={minimumLevel:1,cost:{metal:350,gas:350,crystal:350},durationMs:14*60*60_000};
export const structureFunctionItemsV5={
  ...structureFunctionItemsV4,
  redGodstone:{...structureFunctionItemsV4.redGodstone,...excavation},
  yellowGodstone:{...structureFunctionItemsV4.yellowGodstone,...excavation},
  blueGodstone:{...structureFunctionItemsV4.blueGodstone,...excavation}
} as const;
export const sliceStructureFunctionV5Rules={
  ...sliceStructureFunctionV4Rules,
  ruleVersion:'slice-structure-function-5',definitions:structureFunctionItemsV5,
  relic:{efficiencyPpmPerLevel:100,baseXp:43},
  provenance:{...sliceStructureFunctionV4Rules.provenance,relicCosts:'reconstruction',relicDurations:'reconstruction',relicXp:'reconstruction'}
} as const;
