import type { StructureFunctionKind } from "@gofa/content/structure-function-rules";

export const ALLIED_TECH_EVENT_START = "2026-10-05T16:00:00.000Z";
export const ALLIED_TECH_EVENT_END = "2026-10-07T16:00:00.000Z";
export const ALLIED_TECH_COMBAT_STRENGTH_PPM = 2_000_000;
export const ALLIED_TECH_PRODUCTION_PPM = 5_000;
export const ALLIED_TECH_COMBAT_MODIFIER = "allied-tech-void-offense-2026-10" as const;

const START_MS = Date.parse(ALLIED_TECH_EVENT_START);
const END_MS = Date.parse(ALLIED_TECH_EVENT_END);

export type AlliedTechEventConfig = Readonly<{
  enabled: boolean;
  startsAt: string;
  endsAt: string;
}>;

export function isAlliedTechEventActive(now: Date | number, config?: AlliedTechEventConfig): boolean {
  const at = typeof now === "number" ? now : now.getTime();
  if (config) return config.enabled && at >= Date.parse(config.startsAt) && at < Date.parse(config.endsAt);
  return at >= START_MS && at < END_MS;
}

export function alliedTechVoidCombatStrengthPpm(input: {
  combatAt: Date;
  targetIsVoid: boolean;
  attackerIsVoid: boolean;
  config?: AlliedTechEventConfig;
}): number {
  return alliedTechPlayerCombatStrengthPpm({
    combatAt: input.combatAt,
    playerIsVoid: input.attackerIsVoid,
    opponentIsVoid: input.targetIsVoid,
    config: input.config
  });
}

export function alliedTechPlayerCombatStrengthPpm(input: {
  combatAt: Date;
  playerIsVoid: boolean;
  opponentIsVoid: boolean;
  config?: AlliedTechEventConfig;
}): number {
  return input.opponentIsVoid && !input.playerIsVoid && isAlliedTechEventActive(input.combatAt, input.config)
    ? ALLIED_TECH_COMBAT_STRENGTH_PPM
    : 1_000_000;
}

export function alliedTechProductionPpm(input: {
  submittedAt: Date;
  kind: StructureFunctionKind;
  config?: AlliedTechEventConfig;
}): number {
  return isAlliedTechEventActive(input.submittedAt, input.config)
    && (input.kind === "buildShip" || input.kind === "buildCarrier")
    ? ALLIED_TECH_PRODUCTION_PPM
    : 10_000;
}
