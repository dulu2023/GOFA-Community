import { protocolSeason1Rules } from "@gofa/content/protocol-season-rules";

export type CommanderExperience = {
  totalXpUnits: number;
  commanderLevel: number;
  unspentCommanderPoints: number;
};

export const COMMANDER_MAX_LEVEL = protocolSeason1Rules.maximumCommanderLevel;

const COMMANDER_INITIAL_LEVEL_XP = 1_934;
const COMMANDER_LEVEL_XP_INCREMENT = 134;
const COMMANDER_LINEAR_MAX_LEVEL = 5_000;
const PPM = 1_000_000;
const MAX_CATCH_UP_PPM = 1_500_000;

// Build only when post-5000 XP is requested. Exact rational arithmetic avoids
// floating-point ceil differences between browsers, the server and PostgreSQL.
let extendedCumulativeXp: number[] | undefined;

function postLinearCumulativeXp(): readonly number[] {
  if (extendedCumulativeXp) return extendedCumulativeXp;
  const thresholds = [linearCumulativeXp(COMMANDER_LINEAR_MAX_LEVEL)];
  let numerator = 1n;
  let denominator = 1n;
  for (let level = COMMANDER_LINEAR_MAX_LEVEL; level < COMMANDER_MAX_LEVEL; level += 1) {
    const linearCost = BigInt(COMMANDER_INITIAL_LEVEL_XP + COMMANDER_LEVEL_XP_INCREMENT * (level - 1));
    const cost = Number((linearCost * numerator + denominator - 1n) / denominator);
    const total = thresholds[thresholds.length - 1]! + cost;
    if (!Number.isSafeInteger(total)) throw new RangeError("Commander XP exceeds safe integer precision");
    thresholds.push(total);
    numerator *= 1001n;
    denominator *= 1000n;
  }
  extendedCumulativeXp = thresholds;
  return thresholds;
}

function linearCumulativeXp(level: number): number {
  const completedLevels = level - 1;
  return completedLevels * (2 * COMMANDER_INITIAL_LEVEL_XP
    + COMMANDER_LEVEL_XP_INCREMENT * (completedLevels - 1)) / 2;
}

export function commanderXpForNextLevel(level: number): number | null {
  assertCommanderLevel(level);
  if (level === COMMANDER_MAX_LEVEL) return null;
  if (level <= COMMANDER_LINEAR_MAX_LEVEL) {
    return COMMANDER_INITIAL_LEVEL_XP + COMMANDER_LEVEL_XP_INCREMENT * (level - 1);
  }
  const thresholds = postLinearCumulativeXp();
  const index = level - COMMANDER_LINEAR_MAX_LEVEL;
  return thresholds[index + 1]! - thresholds[index]!;
}

export function commanderCumulativeXp(level: number): number {
  assertCommanderLevel(level);
  return level <= COMMANDER_LINEAR_MAX_LEVEL
    ? linearCumulativeXp(level)
    : postLinearCumulativeXp()[level - COMMANDER_LINEAR_MAX_LEVEL]!;
}

export function commanderLevelProgressPpm(totalXpUnits: number, commanderLevel: number): number {
  assertCommanderLevel(commanderLevel);
  assertNonnegativeInteger(totalXpUnits, "Total XP");
  if (commanderLevel === COMMANDER_MAX_LEVEL) return PPM;
  const levelStart = commanderCumulativeXp(commanderLevel);
  const levelCost = commanderXpForNextLevel(commanderLevel)!;
  return Math.max(0, Math.min(
    PPM,
    Math.floor((totalXpUnits - levelStart) * PPM / levelCost)
  ));
}

export function xpAwardUnits(input: { unitBaseDurationMs: number; quantity: number }): number {
  if (!Number.isInteger(input.unitBaseDurationMs) || input.unitBaseDurationMs <= 0
    || input.unitBaseDurationMs % 1_000 !== 0) {
    throw new RangeError("Unit base duration must be positive whole seconds");
  }
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
    throw new RangeError("Quantity must be a positive integer");
  }
  return input.unitBaseDurationMs / 1_000 * input.quantity;
}

export function applyCommanderXp(state: CommanderExperience, awardUnits: number): CommanderExperience {
  if (!Number.isInteger(awardUnits) || awardUnits < 0) {
    throw new RangeError("XP award must be a nonnegative integer");
  }
  assertCommanderLevel(state.commanderLevel);
  if (!Number.isInteger(state.totalXpUnits) || state.totalXpUnits < 0
    || !Number.isInteger(state.unspentCommanderPoints) || state.unspentCommanderPoints < 0) {
    throw new RangeError("Commander experience state must use nonnegative integers");
  }
  const totalXpUnits = Math.min(
    commanderCumulativeXp(COMMANDER_MAX_LEVEL),
    state.totalXpUnits + awardUnits
  );
  let commanderLevel = state.commanderLevel;
  while (commanderLevel < COMMANDER_MAX_LEVEL
    && totalXpUnits >= commanderCumulativeXp(commanderLevel + 1)) {
    commanderLevel += 1;
  }
  return {
    totalXpUnits,
    commanderLevel,
    unspentCommanderPoints: state.unspentCommanderPoints + commanderLevel - state.commanderLevel
  };
}

/** Legacy API retained for callers; repeat rewards no longer decay. */
export function repeatDecayPpm(input: {
  consumedBaseXp: number;
  eventBaseXp: number;
  bandBaseXp: number;
}): number {
  assertNonnegativeInteger(input.consumedBaseXp, "Consumed base XP");
  assertPositiveInteger(input.eventBaseXp, "Event base XP");
  assertPositiveInteger(input.bandBaseXp, "Band base XP");
  return PPM;
}

export function catchUpMultiplierPpm(input: {
  seasonDay: number;
  playerXp: number;
  eligible: boolean;
}): number {
  assertNonnegativeInteger(input.seasonDay, "Season day");
  assertNonnegativeInteger(input.playerXp, "Player XP");
  if (!input.eligible || input.seasonDay < 15) return PPM;

  const activeBaseline = Math.min(
    commanderCumulativeXp(COMMANDER_MAX_LEVEL),
    input.seasonDay * 32_000 / 7
  );
  const targetSeventyPercent = activeBaseline === commanderCumulativeXp(COMMANDER_MAX_LEVEL)
    ? Math.floor(activeBaseline * 7 / 10)
    : input.seasonDay * 3_200;
  if (input.playerXp >= targetSeventyPercent) return PPM;
  if (input.playerXp === 0) return MAX_CATCH_UP_PPM;
  return Math.min(MAX_CATCH_UP_PPM, Math.floor(targetSeventyPercent * PPM / input.playerXp));
}

export function calculateCommanderXpAward(input: {
  event: { kind: string; baseXp: number };
  consumedBaseXp: number;
  bandBaseXp: number;
  seasonDay: number;
  playerXp: number;
  eligibleForCatchUp: boolean;
}): number {
  assertNonnegativeInteger(input.consumedBaseXp, "Consumed base XP");
  assertPositiveInteger(input.event.baseXp, "Event base XP");
  assertPositiveInteger(input.bandBaseXp, "Band base XP");
  if (input.event.kind === "scan" || input.event.kind === "removal") return 0;

  const catchUpPpm = catchUpMultiplierPpm({
    seasonDay: input.seasonDay,
    playerXp: input.playerXp,
    eligible: input.eligibleForCatchUp && isCatchUpEligibleKind(input.event.kind)
  });
  // Repeat history and legacy band fields remain API-compatible, but do not
  // reduce any new award. Existing persisted receipts are replayed unchanged.
  return Math.floor(input.event.baseXp * catchUpPpm / PPM);
}

function assertCommanderLevel(level: number): void {
  if (!Number.isInteger(level) || level < 1 || level > COMMANDER_MAX_LEVEL) {
    throw new RangeError(`Commander level must be an integer from 1 to ${COMMANDER_MAX_LEVEL}`);
  }
}

function assertNonnegativeInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a nonnegative integer`);
  }
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive integer`);
  }
}

function isCatchUpEligibleKind(kind: string): boolean {
  return kind === "development" || kind === "exploration" || kind === "fresh-intelligence";
}
