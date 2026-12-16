export const voidProductionProfiles = {
  standard: {
    combatPerYardHour: 120,
    transportsPerYardHour: 4,
    carriersPerHour: 8,
    troopsPerHour: 80_000
  },
  fortress: {
    // Keep fortress recovery fast enough to replace losses while preserving
    // the per-model combat caps used by the battle rules.
    combatPerYardHour: 8_000,
    transportsPerYardHour: 200,
    carriersPerHour: 480,
    troopsPerHour: 1_280_000
  }
} as const;

export type VoidProductionProfile = keyof typeof voidProductionProfiles;
export type VoidMainDifficultyTier = 'weak' | 'standard' | 'strong';

export type VoidMainPopulationSnapshot = {
  activePlayers: number;
  p95FieldablePower: number;
  p99FieldablePower: number;
  maxFieldablePower: number;
};

export type VoidMainDifficultyInput = VoidMainPopulationSnapshot & (
  | { tier: VoidMainDifficultyTier; tierRoll?: number }
  | { tier?: undefined; /** Stable 0..9999 roll derived from the outpost identity. */ tierRoll: number }
);

export type VoidMainDifficulty = {
  tier: VoidMainDifficultyTier;
  /** Balanced MK II power after rounding every combat model to one cap. */
  targetPower: number;
  /** Per-model cap; never exceeds the established 80,000 hard limit. */
  combatCap: number;
  combatPerYardHour: number;
};

/** Explicit playtest parameters, not inferred original-game production rates. */
export const voidRules = {
  ruleVersion: 'void-playtest-14',
  initialOutposts: 2,
  maximumOutposts: 32,
  fortressCountsTowardMaximumOutposts: false,
  combatCap: 320_000,
  abyssCrownCombatCap: 640_000,
  transportCap: 20_000,
  // Production ceiling per outpost, not a joint sortie limit.
  carrierCap: 10_000,
  inactiveAfterMs: 30 * 86400_000,
  productionStepMs: 600_000,
  fortressProductionStepMs: 30_000,
  maximumCatchupMs: 6 * 3600_000,
  decisionIntervalMs: 3600_000,
  fortressDecisionIntervalMs: 2 * 60_000,
  respawnDelayMs: 12 * 3600_000,
  retaliationMs: 7 * 86400_000,
  // Compatibility aliases for callers that still read the standard profile directly.
  combatPerYardHour: voidProductionProfiles.standard.combatPerYardHour,
  transportsPerYardHour: voidProductionProfiles.standard.transportsPerYardHour,
  carriersPerHour: voidProductionProfiles.standard.carriersPerHour,
  troopsPerHour: voidProductionProfiles.standard.troopsPerHour
} as const;

const MAIN_BALANCED_POWER_PER_MODEL = 6 + 4 + 8;
const MAIN_MAX_POWER = voidRules.combatCap * MAIN_BALANCED_POWER_PER_MODEL;

function finiteNonNegative(value:number):number {
  return Number.isFinite(value)?Math.max(0,Math.floor(value)):0;
}

function boundedPowerCap(targetPower:number):number {
  return Math.min(voidRules.combatCap,Math.max(1,Math.ceil(targetPower/MAIN_BALANCED_POWER_PER_MODEL)));
}

/**
 * Stable FNV-1a bucket keyed by immutable planet identity. The fixed salt keeps
 * the current 32 main-map outposts at 16/11/5 while future outposts follow the
 * same 50/35/15 bands without reshuffling existing tiers.
 */
export function voidMainTierRoll(identity:string):number {
  let hash=0x811c9dc5;
  const salted=`void-main-tier-v8:20:${identity}`;
  for(let index=0;index<salted.length;index++){
    hash^=salted.charCodeAt(index);
    hash=Math.imul(hash,0x01000193);
  }
  return (hash>>>0)%10_000;
}

function tierForRoll(roll:number):VoidMainDifficultyTier {
  return roll<5_000?'weak':roll<8_500?'standard':'strong';
}

/** Stable per-identity 50/35/15 assignment; other outposts cannot change it. */
export function voidMainTierAssignments(identities:readonly string[]):Record<string,VoidMainDifficultyTier>{
  const assigned:Record<string,VoidMainDifficultyTier>={};
  for(const identity of new Set(identities))assigned[identity]=tierForRoll(voidMainTierRoll(identity));
  return assigned;
}

/**
 * Dynamic main-map difficulty derived from fieldable human power. Fortress
 * outposts deliberately never call this function and retain their old rules.
 */
export function voidMainDifficulty(input:VoidMainDifficultyInput):VoidMainDifficulty {
  const roll=Math.min(9_999,Math.max(0,Math.floor(input.tierRoll??0)));
  const tier:VoidMainDifficultyTier=input.tier??tierForRoll(roll);
  const activePlayers=finiteNonNegative(input.activePlayers);
  const p95=finiteNonNegative(input.p95FieldablePower);
  const p99=Math.max(p95,finiteNonNegative(input.p99FieldablePower));
  const maximum=Math.max(p99,finiteNonNegative(input.maxFieldablePower));
  let requestedPower:number;
  if(activePlayers<10){
    requestedPower=tier==='weak'?72_000:tier==='standard'?180_000:360_000;
  }else if(tier==='weak'){
    requestedPower=Math.min(320_000,Math.max(180_000,p99*0.75));
  }else if(tier==='standard'){
    requestedPower=Math.min(720_000,Math.max(450_000,p99*2,p95*3));
  }else{
    requestedPower=Math.min(MAIN_MAX_POWER,Math.max(900_000,maximum*4.5,p99*5));
  }
  const combatCap=boundedPowerCap(requestedPower);
  return {tier,targetPower:combatCap*MAIN_BALANCED_POWER_PER_MODEL,combatCap,
    combatPerYardHour:tier==='weak'?480:tier==='standard'?960:1_920};
}

export function voidOutpostCountsTowardExpansionLimit(profile: VoidProductionProfile): boolean {
  return profile === 'fortress' ? voidRules.fortressCountsTowardMaximumOutposts : true;
}

export function voidFortressCombatCap(systemName:string):number {
  return systemName==='Abyss Crown'?voidRules.abyssCrownCombatCap:voidRules.combatCap;
}

/** Temporary per-model ceiling while a fortress planet has an active incoming attack. */
export function voidFortressDefenseCombatCap(systemName:string):number {
  return voidFortressCombatCap(systemName)*2;
}

export type VoidFortressRetaliationPlan={
  maximumFleets:number;
  bomberFocused:boolean;
  compositionWeights:Readonly<{fighterMk2:number;bomberMk2:number;interceptorMk2:number}>;
};

/**
 * Initial wave estimate; the real loaded wave must still pass combat planning.
 * Include planetary mitigation and a useful siege strike, even without aircraft.
 */
export function voidFortressRetaliationPlan(input:{remainingCombatShips:number;remainingGround:number;defenderDefensePpm?:number}):VoidFortressRetaliationPlan{
  const combatShips=finiteNonNegative(input.remainingCombatShips);
  const ground=Math.max(0,Math.floor(Number.isFinite(input.remainingGround)?input.remainingGround:0));
  const bomberFocused=ground>=5_000&&ground>=Math.max(1,combatShips*4);
  const defense=Math.max(1,finiteNonNegative(input.defenderDefensePpm??10_000)/10_000);
  const spaceFleets=Math.ceil(combatShips*defense*1.5/800);
  // Aim to remove 2% of the garrison per siege wave, allowing for half the
  // bombers surviving. Actual progress is checked using the battle rules.
  const groundFleets=Math.ceil(ground*0.02*defense/(800*0.7*4*0.5));
  const maximumFleets=Math.max(2,spaceFleets,groundFleets);
  return {maximumFleets,bomberFocused,
    compositionWeights:bomberFocused
      ?{fighterMk2:15,bomberMk2:70,interceptorMk2:15}
      :{fighterMk2:34,bomberMk2:33,interceptorMk2:33}};
}

export function shouldVoidSoftenGround(input:{
  defendingGround:number;
  landingTroops:number;
  bombardmentDamage:number;
}):boolean {
  const bombardment=Math.max(0,Math.floor(input.bombardmentDamage));
  if(bombardment===0)return false;
  const defenders=Math.max(0,Math.floor(input.defendingGround));
  const landing=Math.max(0,Math.floor(input.landingTroops));
  return defenders-Math.floor(bombardment/2)>landing;
}

export function chooseVoidOutpost<T extends {id:string;x:number;y:number;eligible:boolean}>(candidates:readonly T[], active:readonly {x:number;y:number}[]):T|undefined {
  if(!candidates.length) return undefined;
  const xs=candidates.map(p=>p.x), ys=candidates.map(p=>p.y);
  const center={x:(Math.max(...xs)+Math.min(...xs))/2,y:(Math.max(...ys)+Math.min(...ys))/2};
  const radius=Math.max(1,...candidates.map(p=>Math.hypot(p.x-center.x,p.y-center.y)));
  const score=(p:T)=> {
    const clearance=active.length?Math.min(...active.map(a=>Math.hypot(a.x-p.x,a.y-p.y))):radius;
    return clearance/radius*3+Math.hypot(p.x-center.x,p.y-center.y)/radius;
  };
  return [...candidates].filter(p=>p.eligible).sort((a,b)=>score(b)-score(a)||a.id.localeCompare(b.id))[0];
}

export type VoidCarrierProductionDeficitInput = {
  totalShips: number;
  totalCarrierCapacity: number;
  newCarrierCapacity: number;
};

/** Number of additional carriers required to cover a post-production ship total. */
export function voidCarrierProductionDeficit(input: VoidCarrierProductionDeficitInput): number {
  const totalShips = Math.max(0, Math.floor(Number.isFinite(input.totalShips) ? input.totalShips : 0));
  const totalCarrierCapacity = Math.max(0, Math.floor(Number.isFinite(input.totalCarrierCapacity) ? input.totalCarrierCapacity : 0));
  const newCarrierCapacity = Math.max(1, Math.floor(Number.isFinite(input.newCarrierCapacity) ? input.newCarrierCapacity : 0));
  return Math.ceil(Math.max(0, totalShips - totalCarrierCapacity) / newCarrierCapacity);
}

export type VoidProductionInput = {
  profile?: VoidProductionProfile;
  elapsedMs: number;
  offsetMs?: number;
  shipyards: number;
  /** Fortress yards retain proportional output after occupation damage. */
  shipyardLevels?: readonly number[];
  totals: Readonly<Record<string, number>>;
  carriers: number;
  troops: number;
  /** Main-map dynamic override, or an explicit special-fortress cap. */
  combatCap?: number;
  /** Main-map dynamic production-rate override. */
  combatPerYardHour?: number;
  /** Capacity of every non-destroyed carrier originating from this outpost. */
  totalCarrierCapacity?: number;
  /** Origin-owned ship total used only to decide whether another carrier is needed. */
  carrierCapacityShipTotal?: number;
  /** Capacity assigned to each newly commissioned carrier. */
  newCarrierCapacity?: number;
};

export function voidProduction(input: VoidProductionInput) {
  const profile = voidProductionProfiles[input.profile ?? 'standard'];
  const maximumCombatCap=input.profile==='fortress'?voidRules.abyssCrownCombatCap:voidRules.combatCap;
  const combatCap=Math.min(maximumCombatCap,Math.max(0,Math.floor(input.combatCap??voidRules.combatCap)));
  const fortress=input.profile==='fortress';
  const combatPerYardHour=Math.max(0,input.combatPerYardHour
    ??profile.combatPerYardHour*(fortress?combatCap/voidRules.combatCap:1));
  const hours=Math.max(0,Math.min(input.elapsedMs,voidRules.maximumCatchupMs))/3600_000;
  const offset=Math.max(0,input.offsetMs??0)/3600_000;
  const produced=(rate:number)=>Math.max(0,Math.floor(rate*(offset+hours))-Math.floor(rate*offset));
  const bounded=(rate:number,cap:number,existing:number)=>Math.max(0,Math.min(produced(rate),cap-existing));
  const yards=fortress&&input.shipyardLevels!==undefined
    ?Math.min(10,input.shipyardLevels.reduce((total,level)=>total+Math.min(20,finiteNonNegative(level))/20,0))
    :Math.max(0,Math.min(10,input.shipyards));
  const output = {
    fighterMk2:bounded(yards*combatPerYardHour,combatCap,input.totals.fighterMk2??0),
    bomberMk2:bounded(yards*combatPerYardHour,combatCap,input.totals.bomberMk2??0),
    interceptorMk2:bounded(yards*combatPerYardHour,combatCap,input.totals.interceptorMk2??0),
    freighterMk2:bounded(yards*profile.transportsPerYardHour,voidRules.transportCap,input.totals.freighterMk2??0),
    carriers:bounded(profile.carriersPerHour,voidRules.carrierCap,input.carriers),
    troops:produced(profile.troopsPerHour)
  };

  if (input.totalCarrierCapacity !== undefined) {
    const existingShips = input.carrierCapacityShipTotal===undefined
      ?Object.values(input.totals).reduce((total, count) =>
        total + Math.max(0, Math.floor(Number.isFinite(count) ? count : 0)), 0)
      :Math.max(0,Math.floor(Number.isFinite(input.carrierCapacityShipTotal)?input.carrierCapacityShipTotal:0));
    const producedShips = output.fighterMk2 + output.bomberMk2 + output.interceptorMk2 + output.freighterMk2;
    const carrierDeficit = voidCarrierProductionDeficit({
      totalShips: existingShips + producedShips,
      totalCarrierCapacity: input.totalCarrierCapacity,
      newCarrierCapacity: input.newCarrierCapacity ?? 800
    });
    output.carriers = Math.min(output.carriers, carrierDeficit);
  }

  return output;
}

/** Beijing time is UTC+08:00 year-round; production is intentionally unaffected. */
export function isVoidMilitaryQuietTime(now: number | Date): boolean {
  const timestamp = now instanceof Date ? now.getTime() : now;
  if (!Number.isFinite(timestamp)) return true;
  const beijingHour = new Date(timestamp + 8 * 3600_000).getUTCHours();
  return beijingHour < 9;
}

export function isVoidMilitaryQuietTimeForProfile(
  profile: VoidProductionProfile,
  now: number | Date
): boolean {
  return profile !== "fortress" && isVoidMilitaryQuietTime(now);
}

export type VoidAttackEligibilityInput = {
  now: number;
  ownerId: string | null;
  lastActiveAt: number | null;
  retaliation: boolean;
  /** Durable evidence that this player has attacked Void before. */
  hasAttackedVoid?: boolean;
  protected: boolean;
};

export function isVoidAttackEligible(input: VoidAttackEligibilityInput) {
  if(input.protected)return false;
  if(input.ownerId===null)return true;
  if(input.retaliation)return true;
  return input.hasAttackedVoid===true
    &&input.lastActiveAt!==null
    &&input.now-input.lastActiveAt>=voidRules.inactiveAfterMs;
}
