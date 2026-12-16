import { workbookCombatModels, workbookCombatStats, workbookFiringOrder, sliceBattleRulesV2,
  type WorkbookCombatModel } from "@gofa/content/battle-rules";

type Ships = Record<string, number>;
type Role = "fighter" | "interceptor" | "bomber";
export type CombatKillsByOwner = Record<string, Record<string, number>>;
export type CombatKillsByOwnerAndModel = Record<
  string,
  Record<string, Partial<Record<WorkbookCombatModel, number>>>
>;
export type WorkbookFleet = {
  fleetId: string;
  /** Authoritative player identity used only for reward attribution, never combat math. */
  rewardOwnerId?: string;
  ships: Ships;
  attackPpm?: number;
  defensePpm?: number;
  attackPpmByRole?: Partial<Record<Role, number>>;
  defensePpmByRole?: Partial<Record<Role, number>>;
  supportDefensePpm?: number;
  planetDefenseBasisPoints?: number;
};
type Cohort = {
  model: WorkbookCombatModel;
  attackPpm: bigint;
  durability: bigint;
  health: bigint;
  members: { fleetId: string; ownerId: string; count: bigint }[];
  damageByOwner: Map<string, bigint>;
};
// Exactly represents all three product defense factors (ppm * ppm * basis points).
const SCALE = 10_000_000_000_000_000n;
const roleOf = (model: WorkbookCombatModel) => model.replace("Mk2", "") as Role;
const countOf = (c: Cohort) => (c.health + c.durability - 1n) / c.durability;
const sum = (values: bigint[]) => values.reduce((a,b) => a + b, 0n);
function integer(value: number, minimum = 0): bigint {
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error("Invalid workbook combat integer");
  return BigInt(value);
}

function cohorts(fleets: readonly WorkbookFleet[]): Cohort[] {
  const grouped = new Map<string, Cohort>();
  for (const fleet of [...fleets].sort((a,b) => a.fleetId.localeCompare(b.fleetId))) {
    for (const [rawModel, rawCount] of Object.entries(fleet.ships)) {
      const count = integer(rawCount);
      if (!count || rawModel === "freighterMk1" || rawModel === "freighterMk2") continue;
      if (!(workbookCombatModels as readonly string[]).includes(rawModel)) throw new Error(`Unsupported workbook combat ship: ${rawModel}`);
      const model = rawModel as WorkbookCombatModel;
      const role = roleOf(model);
      const stats = workbookCombatStats[model];
      const attackPpm = integer(fleet.attackPpmByRole?.[role] ?? fleet.attackPpm ?? 1_000_000, 1);
      const durability = BigInt(stats.hp * stats.shield)
        * integer(fleet.defensePpmByRole?.[role] ?? fleet.defensePpm ?? 1_000_000, 1)
        * integer(fleet.supportDefensePpm ?? 1_000_000, 1)
        * integer(fleet.planetDefenseBasisPoints ?? 10_000, 1);
      const key = `${model}:${attackPpm}:${durability}`;
      const cohort = grouped.get(key) ?? { model, attackPpm, durability, health: 0n, members: [], damageByOwner: new Map<string, bigint>() };
      cohort.health += count * durability;
      cohort.members.push({ fleetId: fleet.fleetId, ownerId: fleet.rewardOwnerId ?? fleet.fleetId, count });
      grouped.set(key, cohort);
    }
  }
  return [...grouped.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([,c]) => c);
}

/** Project reconstruction for unlike bonuses: equal incoming damage per current
 * ship, capped at each cohort's remaining health; redistribute excess. Identical
 * model/modifier fleets share health, so splitting does not grant extra rounding. */
function dealDamage(targets: Cohort[], amount: bigint, shooters: Map<string, bigint>): void {
  let remaining = amount;
  while (remaining > 0n) {
    const alive = targets.filter(c => c.health > 0n);
    const weights = alive.map(countOf);
    const total = sum(weights);
    if (total === 0n) throw new Error("Damage exceeded target health");
    const shares = weights.map(w => remaining * w / total);
    let dust = remaining - sum(shares);
    for (let i = 0; dust > 0n; i++, dust--) shares[i] = shares[i]! + 1n;
    let applied = 0n;
    for (let i = 0; i < alive.length; i++) {
      const c = alive[i]!;
      const damage = shares[i]! < c.health ? shares[i]! : c.health;
      c.health -= damage;
      creditDamage(c, damage, shooters);
      applied += damage;
    }
    remaining -= applied;
  }
}

/** Largest-remainder allocation after grouping by player, not by fleet. */
function allocate(amount: bigint, weights: Map<string, bigint>): Map<string, bigint> {
  const total = sum([...weights.values()]);
  if (amount === 0n || total === 0n) return new Map();
  const shares = [...weights].map(([id, weight]) => ({ id, value: amount * weight / total, remainder: amount * weight % total }));
  let dust = amount - sum(shares.map(share => share.value));
  for (const share of [...shares].sort((a, b) => a.remainder === b.remainder ? a.id.localeCompare(b.id) : a.remainder > b.remainder ? -1 : 1)) {
    if (dust === 0n) break;
    share.value++; dust--;
  }
  return new Map(shares.map(share => [share.id, share.value]));
}

function creditDamage(target: Cohort, damage: bigint, shooters: Map<string, bigint>) {
  for (const [ownerId, amount] of allocate(damage, shooters)) {
    target.damageByOwner.set(ownerId, (target.damageByOwner.get(ownerId) ?? 0n) + amount);
  }
}

function aliveShooters(cohorts: Cohort[]): Map<string, bigint> {
  const result = new Map<string, bigint>();
  for (const c of cohorts) {
    const initialByOwner = new Map<string, bigint>();
    for (const m of c.members) initialByOwner.set(m.ownerId, (initialByOwner.get(m.ownerId) ?? 0n) + m.count);
    for (const [ownerId, amount] of allocate(countOf(c), initialByOwner)) result.set(ownerId, (result.get(ownerId) ?? 0n) + amount);
  }
  return result;
}

function fire(shooters: Cohort[], targets: Cohort[]): void {
  for (const model of workbookFiringOrder) {
    const volleys = new Map<bigint, bigint>();
    for (const c of shooters.filter(c => c.model === model)) {
      volleys.set(c.attackPpm, (volleys.get(c.attackPpm) ?? 0n) + countOf(c));
    }
    // Unlike attack modifiers: strongest cohort first, independent of fleet input order.
    for (const [attackPpm, count] of [...volleys.entries()].sort(([a],[b]) => a > b ? -1 : a < b ? 1 : 0)) {
      const shootingOwners = aliveShooters(shooters.filter(c => c.model === model && c.attackPpm === attackPpm));
      let unfired = count;
      for (const role of sliceBattleRulesV2.targetPriorityByAttackerRole[roleOf(model)]) {
        for (const targetModel of [`${role}Mk2`, role] as WorkbookCombatModel[]) {
          if (unfired === 0n) break;
          const targetCohorts = targets.filter(c => c.model === targetModel && c.health > 0n);
          const health = sum(targetCohorts.map(c => c.health));
          if (health === 0n) continue;
          const stat = workbookCombatStats[model];
          const perShipDamage = BigInt(stat.attack * stat.hits[workbookCombatModels.indexOf(targetModel)]!) * attackPpm * (SCALE / 1_000_000n);
          const damage = unfired * perShipDamage;
          if (damage >= health) {
            for (const c of targetCohorts) { creditDamage(c, c.health, shootingOwners); c.health = 0n; }
            unfired = (damage - health) / perShipDamage;
          } else {
            dealDamage(targetCohorts, damage, shootingOwners);
            unfired = 0n;
          }
        }
      }
    }
  }
}

/** Allocate actual destroyed ships by effective damage; excluded overkill never enters damageByOwner. */
function killCredits(sides: Cohort[], survivorsByFleetId: Record<string, Ships>): {
  byOwner: CombatKillsByOwner;
  byOwnerAndModel: CombatKillsByOwnerAndModel;
} {
  const byOwner: CombatKillsByOwner = {};
  const byOwnerAndModel: CombatKillsByOwnerAndModel = {};
  for (const c of sides) {
    const deadByOwner = new Map<string, bigint>();
    for (const member of c.members) {
      const kept = BigInt(survivorsByFleetId[member.fleetId]?.[c.model] ?? 0);
      deadByOwner.set(member.ownerId, (deadByOwner.get(member.ownerId) ?? 0n) + member.count - kept);
    }
    for (const [targetOwner, killed] of deadByOwner) {
      for (const [sourceOwner, credited] of allocate(killed, c.damageByOwner)) {
        if (credited === 0n) continue;
        const totals = byOwner[sourceOwner] ??= {};
        totals[targetOwner] = (totals[targetOwner] ?? 0) + Number(credited);
        const targetModels = (byOwnerAndModel[sourceOwner] ??= {})[targetOwner] ??= {};
        targetModels[c.model] = (targetModels[c.model] ?? 0) + Number(credited);
      }
    }
  }
  return { byOwner, byOwnerAndModel };
}

function counts(cohorts: Cohort[]): Ships {
  const result: Ships = {};
  for (const c of cohorts) {
    const count = Number(countOf(c));
    if (count > 0) result[c.model] = (result[c.model] ?? 0) + count;
  }
  return result;
}

function survivors(fleets: readonly WorkbookFleet[], side: Cohort[]): Record<string, Ships> {
  const result = Object.fromEntries(fleets.map(f => [f.fleetId, Object.fromEntries(Object.entries(f.ships)
    .filter(([m,n]) => (m === "freighterMk1" || m === "freighterMk2") && n > 0))]));
  for (const c of side) {
    const count = countOf(c);
    const total = sum(c.members.map(m => m.count));
    const shares = c.members.map(m => ({ ...m, kept: count * m.count / total, remainder: count * m.count % total }));
    let dust = count - sum(shares.map(m => m.kept));
    for (const m of [...shares].sort((a,b) => a.remainder === b.remainder ? a.fleetId.localeCompare(b.fleetId) : a.remainder > b.remainder ? -1 : 1)) {
      if (dust === 0n) break;
      m.kept++; dust--;
    }
    for (const m of shares) if (m.kept > 0n) result[m.fleetId]![c.model] = Number(m.kept);
  }
  return result;
}

export function simulateWorkbookCombat(input: {
  attacker: readonly WorkbookFleet[];
  defender: readonly WorkbookFleet[];
  recordRounds?: boolean;
  maximumRounds?: number;
}) {
  const allFleets = [...input.attacker, ...input.defender];
  if (new Set(allFleets.map(f => f.fleetId)).size !== allFleets.length) throw new Error("Duplicate workbook fleet id");
  const attacker = cohorts(input.attacker);
  const defender = cohorts(input.defender);
  const rounds: { attacker: Ships; defender: Ships }[] = [];
  const maximumRounds = input.maximumRounds ?? 10_000;
  integer(maximumRounds, 1);
  let roundCount = 0;
  const alive = (side: Cohort[]) => side.some(c => c.health > 0n);
  while (alive(attacker) && alive(defender)) {
    if (roundCount >= maximumRounds) throw new Error("Workbook combat round limit exceeded; no result committed");
    fire(defender, attacker);
    fire(attacker, defender);
    roundCount++;
    if (input.recordRounds) rounds.push({ attacker: counts(attacker), defender: counts(defender) });
  }
  const survivorsByFleetId = { ...survivors(input.attacker, attacker), ...survivors(input.defender, defender) };
  const credits = killCredits([...attacker, ...defender], survivorsByFleetId);
  return {
    winner: (alive(defender) ? "defender" : "attacker") as "attacker" | "defender",
    attacker: counts(attacker), defender: counts(defender), roundCount, rounds,
    survivorsByFleetId,
    combatKillsByOwner: credits.byOwner,
    combatKillsByOwnerAndModel: credits.byOwnerAndModel
  };
}
