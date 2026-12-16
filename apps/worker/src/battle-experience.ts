import { seasonXpRules } from "@gofa/content/season-xp-rules";

export type CombatKillsByOwnerAndModel = Readonly<Record<
  string,
  Readonly<Record<string, Readonly<Record<string, number>>>>
>>;

export type BattleXpAward = {
  playerId: string;
  baseXp: number;
};

export function calculatePlaytestMk2BattleXpAwards(
  combatKillsByOwnerAndModel: CombatKillsByOwnerAndModel,
  eligiblePlayerIds: ReadonlySet<string>,
  npcPlayerIds: ReadonlySet<string>
): BattleXpAward[] {
  const unitXp = seasonXpRules.battle.mk2PerKillCandidate.perDestroyedShipXp;
  const awards: BattleXpAward[] = [];
  for (const playerId of Object.keys(combatKillsByOwnerAndModel).sort()) {
    if (!eligiblePlayerIds.has(playerId) || npcPlayerIds.has(playerId)) continue;
    let baseXp = 0;
    for (const killsByModel of Object.values(combatKillsByOwnerAndModel[playerId] ?? {})) {
      for (const [model, count] of Object.entries(killsByModel)) {
        if (!Number.isSafeInteger(count) || count < 0) {
          throw new RangeError(`Invalid combat kill count for ${model}`);
        }
        const perUnit = unitXp[model as keyof typeof unitXp];
        if (perUnit !== undefined) baseXp += count * perUnit;
      }
    }
    if (!Number.isSafeInteger(baseXp)) throw new RangeError("Battle XP exceeds the safe integer range");
    if (baseXp > 0) awards.push({ playerId, baseXp });
  }
  return awards;
}
