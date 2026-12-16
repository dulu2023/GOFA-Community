import { createGameEventId } from "./game-events.js";
import { randomUUID, createHash } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import {
  chooseVoidOutpost,
  commanderCumulativeXp,
  isVoidAttackEligible,
  isVoidMilitaryQuietTimeForProfile,
  resolveCarrierBattleShipPhase,
  resolveBattlePhase,
  type CarrierBattleFleet,
  voidFortressCombatCap,
  voidFortressRetaliationPlan,
  voidMainDifficulty,
  voidMainTierAssignments,
  voidProduction,
  voidRules,
  type VoidMainDifficultyTier,
  type VoidMainPopulationSnapshot,
  type VoidProductionProfile
} from '@gofa/domain';
import { currentBattleRules, sliceBattleRules } from '@gofa/content/battle-rules';
import { CARRIER_MODELS } from '@gofa/content/carrier-rules';
import type { BattleReport } from '@gofa/contracts';
import type { Database } from './db.js';
import { lockAllianceGovernanceShared } from './alliance-lock.js';
import { appendGameEvent } from './game-events.js';
import { accrueLockedPlanetEconomy, refreshLockedPlanetEconomyRates } from './planet-economy.js';
import { createFleetOrderInTransaction } from './fleet-orders.js';
import { createFleetDispatchBatchInTransaction } from './fleet-dispatch-batches.js';
import { FleetCommandError } from './fleet-command-error.js';
import { readVoidTacticalPlan, finishVoidAmbush, deferVoidObservation, readVoidProbeReport, readVoidProbeCooldownTargets, voidProbeRules } from './void-tactics.js';
import { lockFleetCommand, lockFleetCommands } from './fleet-travel.js';
import { originHasActiveShield } from './dispatch-shield.js';
import { isRecoveryProtectedTarget } from './mothership-recovery.js';
import {
  players, alliances, allianceMembers, allianceOffices, commanderSeasons, accountPermanentExpansionLicenses, voidNpcPlayers, voidOutposts, voidFleetOrigins,
  playerActivity, planets, systems, planetBirthSlots, planetStructures, planetEconomies, planetGarrisons,
  planetGarrisonShips, fleets, fleetShips, battleEngagements, battleEngagementParticipants, fleetOrders, outboxEvents, voidHostilityEvents, sectorMetadata, voidTacticalPlans
} from './schema.js';

type Tx=Parameters<Parameters<Database['orm']['transaction']>[0]>[0];
type Outpost=typeof voidOutposts.$inferSelect;
const COMBAT=['fighterMk2','bomberMk2','interceptorMk2'] as const;
const SHIPS=[...COMBAT,'freighterMk2'] as const;
const FIELDABLE_COMBAT_MODELS=Object.entries(sliceBattleRules.shipPower)
  .filter(([,power])=>power>0)
  .map(([model])=>model);
const EMPTY_MAIN_POPULATION:VoidMainPopulationSnapshot={
  activePlayers:0,p95FieldablePower:0,p99FieldablePower:0,maxFieldablePower:0
};
export const VOID_NPC_PLAYER_ID='void-npc-faction';
const VOID_FORTRESS_CONTENT_VERSION='void-fortress-2';
let voidProductionFleetCursor:string|null=null;
const VOID_FLEET_TICK_BATCH_LIMIT=1024;
const VOID_STANDARD_GARRISON_RESERVE=250_000;
const VOID_FORTRESS_GARRISON_RESERVE=250_000;
const VOID_TROOPS_PER_TRANSPORT=13_200;
const VOID_FORTRESS_PLANETS_PER_SYSTEM=6;
const VOID_FORTRESS_CENTER={x:-4400,y:-4400} as const;
const VOID_FORTRESS_RING_RADIUS=360;
const VOID_FORTRESS_SYSTEM_NAMES=['Abyss Crown','Nadir','Erebus','Tenebrae','Nyx','Umbra','Oblivion'] as const;
const VOID_ATTACK_WAVE_FLEET_LIMIT=8;
const VOID_PROBE_COMBAT_SHIPS_PER_FLEET=1200;

function roundedCoordinate(value:number){return Math.round(value*1000)/1000;}

export function planVoidFortressRegion(){
  const plannedSystems=VOID_FORTRESS_SYSTEM_NAMES.map((name,index)=>{
    const position=index===0?VOID_FORTRESS_CENTER:{
      x:roundedCoordinate(VOID_FORTRESS_CENTER.x+Math.cos((index-1)*Math.PI/3)*VOID_FORTRESS_RING_RADIUS),
      y:roundedCoordinate(VOID_FORTRESS_CENTER.y+Math.sin((index-1)*Math.PI/3)*VOID_FORTRESS_RING_RADIUS)
    };
    const id=`void-fortress-system-${index}`;
    return {id,name,kind:'public',mapRegion:'voidFortress',...position,
      planets:Array.from({length:VOID_FORTRESS_PLANETS_PER_SYSTEM},(_,orbit)=>({
        id:`${id}-planet-${orbit+1}`,systemId:id,name:`${name}${orbit+1}`,
        ownerId:null,ownerAcquiredAt:null,planetType:'citadel',speciesBonusSpecies:'all',speciesBonusValue:0.1,
        slots:12,efficiency:10,abundanceMetal:5,abundanceGas:5,abundanceCrystal:5,
        citadelType:(['red','blue','yellow'] as const)[(index+orbit)%3]!
      }))};
  });
  const plan={version:VOID_FORTRESS_CONTENT_VERSION,systems:plannedSystems};
  return {plan,planHash:createHash('sha256').update(JSON.stringify(plan)).digest('hex')};
}

export function assertVoidFortressPlanHash(reviewedPlanHash:string):string{
  const {planHash}=planVoidFortressRegion();
  if(reviewedPlanHash!==planHash)throw new Error('VOID_FORTRESS_PLAN_HASH_MISMATCH');
  return planHash;
}

async function lockController(tx:Tx) {
  await lockAllianceGovernanceShared(tx);
  await tx.execute(sql`select pg_advisory_xact_lock(19870121)`);
  await tx.execute(sql`set local lock_timeout = '4s'`);
}
async function audit(tx:Tx,kind:string,id:string,now:Date,payload:Record<string,unknown>={}) {
  await tx.insert(outboxEvents).values({id: createGameEventId(),type:`void.${kind}`,entityId:id,eventVersion:'void-1',
    ruleVersion:voidRules.ruleVersion,payload,createdAt:now,publishedAt:now});
}

function nearestRank(values:number[],percentile:number):number{
  if(values.length===0)return 0;
  const sorted=[...values].sort((a,b)=>a-b);
  return sorted[Math.max(0,Math.ceil(sorted.length*percentile)-1)]??0;
}

async function readVoidMainPopulationSnapshotInTransaction(tx:Tx,now:Date):Promise<VoidMainPopulationSnapshot>{
  const cutoff=new Date(now.getTime()-voidRules.inactiveAfterMs);
  const active=await tx.select({playerId:playerActivity.playerId}).from(playerActivity)
    .where(and(ne(playerActivity.playerId,VOID_NPC_PLAYER_ID),gte(playerActivity.lastActiveAt,cutoff)));
  const activeIds=active.map(row=>row.playerId);
  if(activeIds.length===0)return {...EMPTY_MAIN_POPULATION};
  const fleetInventory=await tx.select({
    playerId:fleets.ownerId,model:fleetShips.shipModel,count:sql<number>`sum(${fleetShips.count})::integer`
  }).from(fleets).innerJoin(fleetShips,eq(fleetShips.fleetId,fleets.id))
    .where(and(inArray(fleets.ownerId,activeIds),ne(fleets.status,'destroyed'),inArray(fleetShips.shipModel,FIELDABLE_COMBAT_MODELS)))
    .groupBy(fleets.ownerId,fleetShips.shipModel);
  const planetInventory=await tx.select({
    playerId:planets.ownerId,model:planetGarrisonShips.shipModel,count:sql<number>`sum(${planetGarrisonShips.count})::integer`
  }).from(planets).innerJoin(planetGarrisonShips,eq(planetGarrisonShips.planetId,planets.id))
    .where(and(inArray(planets.ownerId,activeIds),inArray(planetGarrisonShips.shipModel,FIELDABLE_COMBAT_MODELS)))
    .groupBy(planets.ownerId,planetGarrisonShips.shipModel);
  const carrierCapacity=await tx.select({
    playerId:fleets.ownerId,capacity:sql<number>`coalesce(sum(${fleets.capacity}),0)::integer`
  }).from(fleets).where(and(inArray(fleets.ownerId,activeIds),ne(fleets.status,'destroyed')))
    .groupBy(fleets.ownerId);
  const inventory=new Map<string,Map<string,number>>();
  for(const row of [...fleetInventory,...planetInventory]){
    if(!row.playerId)continue;
    const current=inventory.get(row.playerId)??new Map<string,number>();
    current.set(row.model,(current.get(row.model)??0)+row.count);
    inventory.set(row.playerId,current);
  }
  const capacityByPlayer=new Map(carrierCapacity.map(row=>[row.playerId,row.capacity]));
  const fieldable=activeIds.map(playerId=>{
    let remainingCapacity=Math.max(0,capacityByPlayer.get(playerId)??0);
    let power=0;
    const models=[...(inventory.get(playerId)?.entries()??[])].map(([model,count])=>({model,count,
      power:sliceBattleRules.shipPower[model as keyof typeof sliceBattleRules.shipPower]??0}))
      .sort((a,b)=>b.power-a.power||a.model.localeCompare(b.model));
    for(const model of models){
      const loaded=Math.min(model.count,remainingCapacity);
      power+=loaded*model.power;
      remainingCapacity-=loaded;
      if(remainingCapacity<=0)break;
    }
    return power;
  }).filter(power=>power>0);
  return {
    activePlayers:fieldable.length,
    p95FieldablePower:nearestRank(fieldable,0.95),
    p99FieldablePower:nearestRank(fieldable,0.99),
    maxFieldablePower:fieldable.length?Math.max(...fieldable):0
  };
}

/** Aggregated, non-identifying population input used by main-map Void balancing. */
export async function readVoidMainPopulationSnapshot(db:Database,now:Date):Promise<VoidMainPopulationSnapshot>{
  return db.orm.transaction(tx=>readVoidMainPopulationSnapshotInTransaction(tx,now));
}

/** Explicit administrative provisioning, never called from a public endpoint. */
export async function provisionVoidFaction(db:Database,now:Date) {
  await db.orm.transaction(async tx=>{
    await lockController(tx);
    const [season]=await tx.select().from(commanderSeasons).where(eq(commanderSeasons.status,'active'));
    if(!season)throw new Error('Void requires an active season');
    const existingHumanMembers=await tx.select({playerId:allianceMembers.playerId,name:players.name})
      .from(allianceMembers).innerJoin(players,eq(players.id,allianceMembers.playerId))
      .where(and(eq(allianceMembers.allianceId,'alliance-void'),ne(allianceMembers.playerId,VOID_NPC_PLAYER_ID)));
    const legacyMembers=existingHumanMembers.filter(member=>member.playerId==='player-beta'&&member.name==='Commander Beta');
    if(existingHumanMembers.length!==legacyMembers.length)throw new Error('VOID_ALLIANCE_MEMBER_CONFLICT');
    await tx.insert(players).values({id:VOID_NPC_PLAYER_ID,name:'VOID #1309',nameKey:'void #1309',species:'vossk',
      commanderSeasonId:season.id,commanderLevel:20,totalXpUnits:commanderCumulativeXp(20)}).onConflictDoNothing();
    // The old preview seeded a human "Commander Beta" as the Void alliance
    // leader. Keep the alliance identity, but make its leader the explicit
    // NPC faction player used by Void gameplay.
    await tx.insert(alliances).values({id:'alliance-void',name:'~The Voids~',tag:'~V~',color:'#ae0692'})
      .onConflictDoUpdate({target:alliances.id,set:{name:'~The Voids~',tag:'~V~',color:'#ae0692'}});
    if(legacyMembers.length){
      const legacyIds=legacyMembers.map(member=>member.playerId);
      await tx.delete(allianceOffices).where(inArray(allianceOffices.playerId,legacyIds));
      await tx.delete(allianceMembers).where(and(eq(allianceMembers.allianceId,'alliance-void'),inArray(allianceMembers.playerId,legacyIds)));
    }
    await tx.insert(allianceMembers).values({playerId:VOID_NPC_PLAYER_ID,allianceId:'alliance-void'})
      .onConflictDoUpdate({target:allianceMembers.playerId,set:{allianceId:'alliance-void'}});
    await tx.insert(allianceOffices).values({playerId:VOID_NPC_PLAYER_ID,role:'leader'})
      .onConflictDoUpdate({target:allianceOffices.playerId,set:{role:'leader'}});
    await tx.insert(voidNpcPlayers).values({playerId:VOID_NPC_PLAYER_ID,enabled:false,nextRespawnAt:now}).onConflictDoNothing();
    for(let ordinal=1;ordinal<=4;ordinal++)await tx.insert(accountPermanentExpansionLicenses)
      .values({playerId:VOID_NPC_PLAYER_ID,ordinal,receiptId:`void-bootstrap-license-${ordinal}`,acquiredAt:now}).onConflictDoNothing();
  });
}

async function configureOutpost(
  tx:Tx,
  planet:typeof planets.$inferSelect,
  now:Date,
  initial:boolean,
  profile:VoidProductionProfile='standard'
):Promise<Outpost> {
  const defense=createHash('sha256').update(planet.id).digest()[0]!%2===0;
  const initialCombat=profile==='fortress'?30_000:defense?3000:4000;
  const initialTroops=profile==='fortress'?300_000:5000;
  const types=['headquarters','barracks',...(defense?['planetaryDefense']:[])];
  while(types.length<planet.slots)types.push('shipyard');
  const existingStructures=await tx.select({id:planetStructures.id}).from(planetStructures)
    .where(eq(planetStructures.planetId,planet.id));
  const [lastOccupation]=initial?[]:await tx.select({defenderId:battleEngagements.defenderId})
    .from(battleEngagements)
    .where(and(
      eq(battleEngagements.targetPlanetId,planet.id),
      eq(battleEngagements.attackerId,VOID_NPC_PLAYER_ID),
      eq(battleEngagements.status,'resolved')
    ))
    .orderBy(desc(battleEngagements.resolvedAt),desc(battleEngagements.createdAt))
    .limit(1);
  // Empty worlds receive the full NPC base. A conquered developed world keeps
  // the structures and damage that survived occupation as building loot. The
  // occupation path creates a starter headquarters even on an unowned world,
  // so the frozen defender identity is the authoritative distinction.
  const colonizedUnownedWorld=lastOccupation!==undefined&&lastOccupation.defenderId===null;
  if(initial||existingStructures.length===0||colonizedUnownedWorld){
    if(existingStructures.length)await tx.delete(planetStructures).where(eq(planetStructures.planetId,planet.id));
    await tx.insert(planetStructures).values(types.map((type,slotIndex)=>({id:randomUUID(),planetId:planet.id,
      slotIndex,type,level:20,ruleVersion:'slice-planet-base-4'})));
  }
  await tx.update(planets).set({ownerId:VOID_NPC_PLAYER_ID,ownerAcquiredAt:now}).where(eq(planets.id,planet.id));
  const [base]=await tx.insert(voidOutposts).values({id:randomUUID(),planetId:planet.id,npcPlayerId:VOID_NPC_PLAYER_ID,
    profile,productionAt:now,decisionAt:new Date(now.getTime()+voidRules.decisionIntervalMs),createdAt:now})
    .onConflictDoUpdate({target:voidOutposts.planetId,set:{profile,productionAt:now,decisionAt:new Date(now.getTime()+voidRules.decisionIntervalMs),lostAt:null}}).returning();
  await tx.insert(planetGarrisons).values({planetId:planet.id,troops:initial?initialTroops:0}).onConflictDoNothing();
  if(initial){
    await tx.update(planetGarrisons).set({troops:initialTroops}).where(eq(planetGarrisons.planetId,planet.id));
    for(const model of SHIPS)await tx.insert(planetGarrisonShips).values({planetId:planet.id,shipModel:model,count:model==='freighterMk2'?64:initialCombat})
      .onConflictDoUpdate({target:[planetGarrisonShips.planetId,planetGarrisonShips.shipModel],set:{count:model==='freighterMk2'?64:initialCombat}});
  }
  await refreshLockedPlanetEconomyRates(tx,{planet:{...planet,ownerId:VOID_NPC_PLAYER_ID},ownerId:VOID_NPC_PLAYER_ID,now});
  if(initial){
    await commissionCarriers(tx,base!,planet,16,now);
    // The advertised initial garrison is the force left on the fortress, not a
    // pool that is reduced while its initial carriers are being equipped. Void
    // has NPC-only resources, so carrier landing troops are an additional
    // starting load and the planet keeps its full configured ground force.
    await tx.update(planetGarrisons).set({troops:initialTroops})
      .where(eq(planetGarrisons.planetId,planet.id));
  }
  await audit(tx,'outpost-established',planet.id,now,{initial,profile});
  await appendGameEvent(tx,{id: createGameEventId(),type:'planet.changed',entityId:planet.id,eventVersion:'planet-changed-1',payload:{planetId:planet.id},createdAt:now});
  return base!;
}

/**
 * Applies the reviewed static fortress plan once. Existing rows are verified,
 * never overwritten; a rerun therefore cannot restore captured planets or
 * replace ships and troops lost after the first provisioning transaction.
 */
export async function provisionVoidFortressRegion(db:Database,input:{now:Date;reviewedPlanHash:string}){
  const {plan}=planVoidFortressRegion();
  const planHash=assertVoidFortressPlanHash(input.reviewedPlanHash);
  return db.orm.transaction(async tx=>{
    await lockController(tx);
    const [npc]=await tx.select({playerId:voidNpcPlayers.playerId}).from(voidNpcPlayers)
      .where(eq(voidNpcPlayers.playerId,VOID_NPC_PLAYER_ID));
    if(!npc)throw new Error('Void faction must be provisioned before its fortress region');
    const systemValues=plan.systems.map(({planets:ignored,...system})=>system);
    const planetValues=plan.systems.flatMap(system=>system.planets);
    const createdSystems=await tx.insert(systems).values(systemValues).onConflictDoNothing().returning({id:systems.id});
    const createdPlanets=await tx.insert(planets).values(planetValues).onConflictDoNothing().returning({id:planets.id});
    const systemRows=await tx.select().from(systems).where(inArray(systems.id,systemValues.map(system=>system.id)));
    const planetRows=await tx.select().from(planets).where(inArray(planets.id,planetValues.map(planet=>planet.id)));
    const actualSystemById=new Map(systemRows.map(system=>[system.id,system]));
    const actualPlanetById=new Map(planetRows.map(planet=>[planet.id,planet]));
    for(const expected of systemValues){
      const actual=actualSystemById.get(expected.id);
      if(!actual||actual.name!==expected.name||actual.kind!==expected.kind||actual.mapRegion!==expected.mapRegion
        ||actual.x!==expected.x||actual.y!==expected.y)throw new Error(`VOID_FORTRESS_TOPOLOGY_CONFLICT:${expected.id}`);
    }
    for(const expected of planetValues){
      const actual=actualPlanetById.get(expected.id);
      if(!actual||actual.systemId!==expected.systemId||actual.name!==expected.name||actual.planetType!==expected.planetType
        ||actual.speciesBonusSpecies!==expected.speciesBonusSpecies||actual.speciesBonusValue!==expected.speciesBonusValue
        ||actual.slots!==expected.slots||actual.efficiency!==expected.efficiency
        ||actual.abundanceMetal!==expected.abundanceMetal||actual.abundanceGas!==expected.abundanceGas
        ||actual.abundanceCrystal!==expected.abundanceCrystal||actual.citadelType!==expected.citadelType){
        throw new Error(`VOID_FORTRESS_TOPOLOGY_CONFLICT:${expected.id}`);
      }
    }
    const initializedPlanetIds=[] as string[];
    const createdPlanetIds=new Set(createdPlanets.map(planet=>planet.id));
    for(const expected of planetValues){
      if(!createdPlanetIds.has(expected.id))continue;
      const planet=actualPlanetById.get(expected.id)!;
      await configureOutpost(tx,planet,input.now,true,'fortress');
      initializedPlanetIds.push(expected.id);
    }
    const [metadata]=await tx.update(sectorMetadata).set({
      contentVersion:sql`case when ${VOID_FORTRESS_CONTENT_VERSION} = any(string_to_array(${sectorMetadata.contentVersion}, '+'))
        then ${sectorMetadata.contentVersion} else ${sectorMetadata.contentVersion} || ${`+${VOID_FORTRESS_CONTENT_VERSION}`} end`
    }).where(eq(sectorMetadata.id,'active')).returning({contentVersion:sectorMetadata.contentVersion});
    if(!metadata)throw new Error('Active sector metadata is missing');
    await audit(tx,'fortress-provisioned',VOID_NPC_PLAYER_ID,input.now,{planHash,createdSystems:createdSystems.length,
      createdPlanets:createdPlanets.length,initializedOutposts:initializedPlanetIds.length});
    return {planHash,createdSystems:createdSystems.length,createdPlanets:createdPlanets.length,
      initializedOutposts:initializedPlanetIds.length,contentVersion:metadata.contentVersion};
  });
}

/** New carrier loads are taken from actual local stock; no duplicate ship credit. */
async function commissionCarriers(tx:Tx,base:Outpost,planet:typeof planets.$inferSelect,amount:number,now:Date) {
  if(amount<=0)return;
  const [existing]=await tx.select({count:sql<number>`count(*)::integer`}).from(voidFleetOrigins).where(eq(voidFleetOrigins.outpostId,base.id));
  const stock=await tx.select().from(planetGarrisonShips).where(eq(planetGarrisonShips.planetId,planet.id)).for('update');
  const counts=Object.fromEntries(stock.map(s=>[s.shipModel,s.count]));
  const [garrison]=await tx.select().from(planetGarrisons).where(eq(planetGarrisons.planetId,planet.id)).for('update');
  let troops=garrison?.troops??0;
  const carrierRows:(typeof fleets.$inferInsert)[]=[];
  const originRows:(typeof voidFleetOrigins.$inferInsert)[]=[];
  const shipRows:(typeof fleetShips.$inferInsert)[]=[];
  for(let n=0;n<amount;n++){
    const loaded:Record<string,number>={};
    const transports=Math.min(4,counts.freighterMk2??0);
    loaded.freighterMk2=transports; counts.freighterMk2=(counts.freighterMk2??0)-transports;
    let room=800-transports;
    // Balanced loading, last pass consumes any remaining model without exceeding hangar.
    for(const model of COMBAT){const take=Math.min(counts[model]??0,Math.floor(room/(3-COMBAT.indexOf(model))));loaded[model]=take;counts[model]=(counts[model]??0)-take;room-=take;}
    for(const model of COMBAT){const take=Math.min(counts[model]??0,room);loaded[model]+=take;counts[model]=(counts[model]??0)-take;room-=take;}
    const reserve=base.profile==='fortress'?VOID_FORTRESS_GARRISON_RESERVE:VOID_STANDARD_GARRISON_RESERVE;
    const availableForFleet=Math.max(0,troops-reserve);
    const carriedTroops=Math.min(availableForFleet,transports*VOID_TROOPS_PER_TRANSPORT);troops-=carriedTroops;
    const id=randomUUID();
    carrierRows.push({id,name:'Void',ownerId:base.npcPlayerId,carrierModel:'carrierVoid',carrierLevel:20,
      carrierGodstoneType:((existing?.count??0)+n)%2?'blueGodstone':'redGodstone',capacity:800,systemId:planet.systemId,stationedPlanetId:planet.id,
      status:'idle',troops:carriedTroops,cargoMetal:0,cargoGas:0,cargoCrystal:0,createdAt:now});
    originRows.push({fleetId:id,outpostId:base.id});
    shipRows.push(...Object.entries(loaded).filter(([,count])=>count>0).map(([shipModel,count])=>({fleetId:id,shipModel,count})));
  }
  await tx.insert(fleets).values(carrierRows);
  await tx.insert(voidFleetOrigins).values(originRows);
  if(shipRows.length)await tx.insert(fleetShips).values(shipRows);
  for(const row of stock)await tx.update(planetGarrisonShips).set({count:counts[row.shipModel]??0})
    .where(and(eq(planetGarrisonShips.planetId,planet.id),eq(planetGarrisonShips.shipModel,row.shipModel)));
  await tx.update(planetGarrisons).set({troops}).where(eq(planetGarrisons.planetId,planet.id));
}

async function refillStationedCarriers(tx:Tx,base:Outpost,planetId:string,lockedFleetIds:readonly string[],now:Date){
  if(lockedFleetIds.length===0)return;
  const local=await tx.select({fleet:fleets}).from(fleets)
    .where(and(eq(fleets.ownerId,base.npcPlayerId),eq(fleets.stationedPlanetId,planetId),eq(fleets.status,'idle'),inArray(fleets.id,[...lockedFleetIds]))).orderBy(asc(fleets.id));
  if(local.length===0)return;
  const localFleetIds=local.map(({fleet})=>fleet.id);
  const [economyBefore]=await tx.select().from(planetEconomies)
    .where(eq(planetEconomies.planetId,planetId)).for('update');
  if(!economyBefore)throw new Error(`Void outpost economy missing: ${planetId}`);
  const economy=await accrueLockedPlanetEconomy(tx,planetId,now);
  const [garrison]=await tx.select().from(planetGarrisons).where(eq(planetGarrisons.planetId,planetId)).for('update');
  const allFleetShips=await tx.select().from(fleetShips).where(inArray(fleetShips.fleetId,localFleetIds))
    .orderBy(asc(fleetShips.fleetId),asc(fleetShips.shipModel)).for('update');
  const fleetShipsByFleet=new Map<string,typeof allFleetShips>();
  for(const row of allFleetShips){const rows=fleetShipsByFleet.get(row.fleetId)??[];rows.push(row);fleetShipsByFleet.set(row.fleetId,rows);}
  const stock=await tx.select().from(planetGarrisonShips).where(eq(planetGarrisonShips.planetId,planetId))
    .orderBy(asc(planetGarrisonShips.shipModel)).for('update');
  const counts=Object.fromEntries(stock.map(s=>[s.shipModel,s.count]));
  let troops=garrison?.troops??0;
  const shipUpserts:({fleetId:string;shipModel:string;count:number})[]=[];
  const fleetUpdates:({fleetId:string;troops:number;cargoMetal:number;cargoGas:number;cargoCrystal:number;cargoSpyDrones:number})[]=[];
  let unloadedMetal=0,unloadedGas=0,unloadedCrystal=0,unloadedSpyDrones=0;
  for(const {fleet} of local){
    const rows=fleetShipsByFleet.get(fleet.id)??[];
    const loaded=Object.fromEntries(rows.map(s=>[s.shipModel,s.count]));
    let room=Math.max(0,fleet.capacity-rows.reduce((n,s)=>n+s.count,0));
    const transportTake=Math.min(room,Math.max(0,4-(loaded.freighterMk2??0)),counts.freighterMk2??0);
    loaded.freighterMk2=(loaded.freighterMk2??0)+transportTake;counts.freighterMk2=(counts.freighterMk2??0)-transportTake;room-=transportTake;
    for(const model of COMBAT){const take=Math.min(counts[model]??0,Math.floor(room/(3-COMBAT.indexOf(model))));loaded[model]=(loaded[model]??0)+take;counts[model]=(counts[model]??0)-take;room-=take;}
    for(const model of COMBAT){const take=Math.min(counts[model]??0,room);loaded[model]=(loaded[model]??0)+take;counts[model]=(counts[model]??0)-take;room-=take;}
    for(const model of SHIPS)if((loaded[model]??0)!==(rows.find(s=>s.shipModel===model)?.count??0))shipUpserts.push(
      {fleetId:fleet.id,shipModel:model,count:loaded[model]??0});
    const reserve=base.profile==='fortress'?VOID_FORTRESS_GARRISON_RESERVE:VOID_STANDARD_GARRISON_RESERVE;
    unloadedMetal+=fleet.cargoMetal; unloadedGas+=fleet.cargoGas; unloadedCrystal+=fleet.cargoCrystal;
    unloadedSpyDrones+=fleet.cargoSpyDrones;
    const troopCapacity=Math.max(0,(loaded.freighterMk2??0)*VOID_TROOPS_PER_TRANSPORT);
    const carriedTroops=Math.min(fleet.troops,troopCapacity);
    const recoveredTroops=fleet.troops-carriedTroops;
    if(recoveredTroops>0)troops+=recoveredTroops;
    const takeTroops=Math.min(Math.max(0,troops-reserve),Math.max(0,troopCapacity-carriedTroops));
    if(takeTroops){
      troops-=takeTroops;
    }
    const nextTroops=carriedTroops+takeTroops;
    if(recoveredTroops>0||takeTroops>0||fleet.cargoMetal>0||fleet.cargoGas>0||fleet.cargoCrystal>0||fleet.cargoSpyDrones>0){
      fleetUpdates.push({fleetId:fleet.id,troops:nextTroops,cargoMetal:0,cargoGas:0,cargoCrystal:0,cargoSpyDrones:0});
    }
  }
  if(shipUpserts.length)await tx.insert(fleetShips).values(shipUpserts).onConflictDoUpdate({
    target:[fleetShips.fleetId,fleetShips.shipModel],set:{count:sql`excluded.count`}
  });
  if(fleetUpdates.length)await tx.execute(sql`
    update ${fleets} as fleet set troops=updates.troops,cargo_metal=updates.cargo_metal,
      cargo_gas=updates.cargo_gas,cargo_crystal=updates.cargo_crystal,cargo_spy_drones=updates.cargo_spy_drones
    from (values ${sql.join(fleetUpdates.map(row=>sql`(${row.fleetId}::text,${row.troops}::integer,${row.cargoMetal}::integer,
      ${row.cargoGas}::integer,${row.cargoCrystal}::integer,${row.cargoSpyDrones}::integer)`),sql`,`)})
      as updates(fleet_id,troops,cargo_metal,cargo_gas,cargo_crystal,cargo_spy_drones)
    where fleet.id=updates.fleet_id
  `);
  for(const row of stock)if(counts[row.shipModel]!==row.count)await tx.update(planetGarrisonShips).set({count:counts[row.shipModel]??0})
    .where(and(eq(planetGarrisonShips.planetId,planetId),eq(planetGarrisonShips.shipModel,row.shipModel)));
  if(unloadedMetal||unloadedGas||unloadedCrystal)await tx.update(planetEconomies).set({
    inventoryMetal:economy.inventoryMetal+unloadedMetal,inventoryGas:economy.inventoryGas+unloadedGas,
    inventoryCrystal:economy.inventoryCrystal+unloadedCrystal,stateVersion:economyBefore.stateVersion+1
  }).where(eq(planetEconomies.planetId,planetId));
  if(troops!==garrison?.troops||unloadedSpyDrones>0)await tx.update(planetGarrisons).set({troops,spyDrones:(garrison?.spyDrones??0)+unloadedSpyDrones})
    .where(eq(planetGarrisons.planetId,planetId));
  if(unloadedMetal||unloadedGas||unloadedCrystal||unloadedSpyDrones>0)
    await appendGameEvent(tx,{id:createGameEventId(),type:'planet.changed',entityId:planetId,eventVersion:'planet-changed-1',
      payload:{planetId,reason:'void-carrier-reconciled'},createdAt:now});
}

async function plantInitialOutposts(tx:Tx,now:Date) {
  const candidates=await tx.select({planet:planets,x:systems.x,y:systems.y,kind:systems.kind,mapRegion:systems.mapRegion}).from(planets).innerJoin(systems,eq(planets.systemId,systems.id));
  const reservations=await tx.select({id:planetBirthSlots.planetId}).from(planetBirthSlots);
  const blocked=new Set(reservations.map(r=>r.id));
  const visiting=await tx.select({id:fleets.stationedPlanetId}).from(fleets).where(ne(fleets.status,'destroyed'));
  visiting.forEach(v=>{if(v.id)blocked.add(v.id);});
  const incoming=await tx.select({id:fleetOrders.targetPlanetId}).from(fleetOrders).where(inArray(fleetOrders.status,['scheduled','traveling','resolving','arrived']));
  incoming.forEach(v=>blocked.add(v.id));
  const built=await tx.select({id:planetStructures.planetId}).from(planetStructures);
  built.forEach(v=>blocked.add(v.id));
  const activity=await tx.select().from(playerActivity);
  const inactive=new Set(activity.filter(a=>now.getTime()-a.lastActiveAt.getTime()>=voidRules.inactiveAfterMs).map(a=>a.playerId));
  const avoid=candidates.filter(c=>c.planet.ownerId!==null&&!inactive.has(c.planet.ownerId)).map(c=>({x:c.x,y:c.y}));
  for(let n=0;n<voidRules.initialOutposts;n++){
    const pick=chooseVoidOutpost(candidates.map(c=>({...c,id:c.planet.id,eligible:c.kind==='public'&&c.mapRegion==='main'&&c.planet.ownerId===null&&c.planet.slots>=6&&!blocked.has(c.planet.id)})),avoid);
    if(!pick)break;
    const [current]=await tx.select().from(planets).where(eq(planets.id,pick.id)).for('no key update');
    blocked.add(pick.id);
    if(!current||current.ownerId!==null)continue;
    await configureOutpost(tx,current,now,true);
    avoid.push({x:pick.x,y:pick.y});
  }
}

export async function tickVoidProduction(db:Database,now:Date) {
  const result=await db.orm.transaction(async tx=>{
    await lockController(tx);
    const [npc]=await tx.select().from(voidNpcPlayers).where(eq(voidNpcPlayers.playerId,VOID_NPC_PLAYER_ID));
    if(!npc?.enabled)return {produced:0,trimmed:0,repatriated:0,mainPopulation:{...EMPTY_MAIN_POPULATION}};
    // Rotate bounded fleet windows across ticks. Apply the limit after the
    // cursor so large outposts cannot permanently hide fleets past a rank cap.
    const productionFleetRows=await tx.execute(sql`
      with candidates as (
        select f.id,outpost.id as outpost_id
        from ${voidOutposts} outpost
        join ${planets} planet on planet.id=outpost.planet_id
        join ${fleets} f on f.stationed_planet_id=planet.id
        where outpost.npc_player_id=${npc.playerId} and outpost.lost_at is null
          and planet.owner_id=${npc.playerId} and f.owner_id=${npc.playerId}
          and f.status='idle' and f.stationed_planet_id=planet.id
      ) select id,outpost_id as "outpostId" from candidates
      order by case when ${voidProductionFleetCursor}::text is null or id>${voidProductionFleetCursor} then 0 else 1 end,id
      limit ${VOID_FLEET_TICK_BATCH_LIMIT}
    `) as unknown as Array<{id:string;outpostId:string}>;
    const activeFleetIds=productionFleetRows.map(fleet=>fleet.id).sort();
    await lockFleetCommands(tx,activeFleetIds);
    if(activeFleetIds.length)await tx.select({id:fleets.id}).from(fleets).where(inArray(fleets.id,activeFleetIds))
      .orderBy(asc(fleets.id)).for('update');
    const mainPopulation=await readVoidMainPopulationSnapshotInTransaction(tx,now);
    const owned=await tx.select().from(planets).where(eq(planets.ownerId,npc.playerId));
    const ownedSystemIds=[...new Set(owned.map(planet=>planet.systemId))];
    const ownedSystems=ownedSystemIds.length?await tx.select().from(systems)
      .where(inArray(systems.id,ownedSystemIds)):[];
    const ownedSystemById=new Map(ownedSystems.map(system=>[system.id,system]));
    const existing=await tx.select().from(voidOutposts).where(eq(voidOutposts.npcPlayerId,npc.playerId));
    const ownedIds=new Set(owned.map(planet=>planet.id));
    const standardExisting=existing.filter(base=>base.profile==='standard');
    const activeStandard=standardExisting.filter(base=>base.lostAt===null&&ownedIds.has(base.planetId));
    const mainTiers=voidMainTierAssignments(activeStandard.map(base=>base.planetId));
    if(!activeStandard.length){
      const lastLoss=standardExisting.reduce((last,b)=>Math.max(last,b.lostAt?.getTime()??0),0);
      const staleActive=standardExisting.filter(base=>base.lostAt===null);
      if(staleActive.length){
        await tx.update(voidOutposts).set({lostAt:now,productionAt:now}).where(inArray(voidOutposts.id,staleActive.map(base=>base.id)));
        await tx.update(voidNpcPlayers).set({nextRespawnAt:new Date(now.getTime()+voidRules.respawnDelayMs)}).where(eq(voidNpcPlayers.playerId,npc.playerId));
      }else if(now>=npc.nextRespawnAt&&(!standardExisting.length||now.getTime()-lastLoss>=voidRules.respawnDelayMs)){
        await plantInitialOutposts(tx,now);
      }
    }
    // Newly won planets become production outposts only after occupation commits.
    for(const planet of owned){
      const base=existing.find(b=>b.planetId===planet.id);
      if(!base||base.lostAt){
        const [locked]=await tx.select().from(planets).where(eq(planets.id,planet.id)).for('no key update');
        if(locked?.ownerId===npc.playerId){
          const system=ownedSystemById.get(locked.systemId);
          await configureOutpost(tx,locked,now,false,base?.profile==='fortress'||system?.mapRegion==='voidFortress'?'fortress':'standard');
        }
      }
    }
    let produced=0,trimmed=0;
    const refillOutpostIds=new Set(productionFleetRows.map(fleet=>fleet.outpostId));
    for(const base of existing.sort((a,b)=>a.planetId.localeCompare(b.planetId))){
      if(base.lostAt)continue;
      const productionStepMs=base.profile==='fortress'?voidRules.fortressProductionStepMs:voidRules.productionStepMs;
      const productionDue=now.getTime()-base.productionAt.getTime()>=productionStepMs;
      // Lost outposts still need the locked ownership check below so decision
      // ticks can observe lostAt and schedule retaliation, even between refills.
      if(ownedIds.has(base.planetId)&&!productionDue&&!refillOutpostIds.has(base.id))continue;
      const [planet]=await tx.select().from(planets).where(eq(planets.id,base.planetId)).for('no key update');
      if(planet?.ownerId!==npc.playerId){
        if(!base.lostAt)await tx.update(voidOutposts).set({lostAt:now,productionAt:now}).where(eq(voidOutposts.id,base.id));
        continue;
      }
      if(base.lostAt)continue;
      const [battle]=await tx.select({id:battleEngagements.id}).from(battleEngagements)
        .where(and(eq(battleEngagements.targetPlanetId,planet.id),eq(battleEngagements.status,'active')));
      if(battle){if(productionDue)await tx.update(voidOutposts).set({productionAt:now}).where(eq(voidOutposts.id,base.id));continue;}
      if(!productionDue){
        if(refillOutpostIds.has(base.id))await refillStationedCarriers(tx,base,planet.id,
          productionFleetRows.filter(fleet=>fleet.outpostId===base.id).map(fleet=>fleet.id),now);
        continue;
      }
      const difficulty=base.profile==='standard'
        ?voidMainDifficulty({...mainPopulation,tier:mainTiers[base.planetId]!})
        :undefined;
      const combatCap=base.profile==='fortress'
        ?voidFortressCombatCap(ownedSystemById.get(planet.systemId)?.name??'')
        :difficulty?.combatCap;
      const localDefense=difficulty
        ?await trimPlanetVoidCombatToCap(tx,planet.id,difficulty.combatCap)
        :base.profile==='fortress'
          ?{trimmed:0,totals:(await planetCombatTotals(tx,[planet.id])).get(planet.id)??{}}
          :undefined;
      if(localDefense)trimmed+=localDefense.trimmed;
      const deployed=await tx.select({model:fleetShips.shipModel,count:fleetShips.count}).from(voidFleetOrigins)
        .innerJoin(fleets,eq(fleets.id,voidFleetOrigins.fleetId)).innerJoin(fleetShips,eq(fleetShips.fleetId,fleets.id))
        .where(and(eq(voidFleetOrigins.outpostId,base.id),ne(fleets.status,'destroyed')));
      const stock=await tx.select().from(planetGarrisonShips).where(eq(planetGarrisonShips.planetId,planet.id));
      const totals:Record<string,number>={};
      for(const s of deployed)totals[s.model]=(totals[s.model]??0)+s.count;
      for(const s of stock)totals[s.shipModel]=(totals[s.shipModel]??0)+s.count;
      const originShipTotal=Object.values(totals).reduce((sum,count)=>sum+count,0);
      // Combat production is bounded by the force actually defending this planet,
      // including reinforcements born at other outposts. Origin totals remain the
      // correct accounting basis for transports and carrier-capacity decisions.
      if(localDefense)for(const model of COMBAT){
        const stationed=localDefense.totals[model]??0;
        totals[model]=difficulty?stationed:Math.max(totals[model]??0,stationed);
      }
      const carriers=await tx.select({troops:fleets.troops,capacity:fleets.capacity}).from(voidFleetOrigins).innerJoin(fleets,eq(fleets.id,voidFleetOrigins.fleetId))
        .where(and(eq(voidFleetOrigins.outpostId,base.id),ne(fleets.status,'destroyed')));
      const [garrison]=await tx.select().from(planetGarrisons).where(eq(planetGarrisons.planetId,planet.id));
      const yards=await tx.select({level:planetStructures.level}).from(planetStructures).where(and(
        eq(planetStructures.planetId,planet.id),eq(planetStructures.type,'shipyard'),
        base.profile==='fortress'?sql`${planetStructures.level}>0`:eq(planetStructures.level,20)));
      const start=Math.max(base.productionAt.getTime(),now.getTime()-voidRules.maximumCatchupMs);
      const output=voidProduction({profile:base.profile as VoidProductionProfile,elapsedMs:now.getTime()-start,offsetMs:start-base.createdAt.getTime(),shipyards:yards.length,
        ...(base.profile==='fortress'?{shipyardLevels:yards.map(yard=>yard.level)}:{}),totals,
        combatCap,combatPerYardHour:difficulty?.combatPerYardHour,
        carriers:carriers.length,totalCarrierCapacity:carriers.reduce((sum,carrier)=>sum+carrier.capacity,0),
        carrierCapacityShipTotal:originShipTotal,newCarrierCapacity:800,
        troops:(garrison?.troops??0)+carriers.reduce((a,f)=>a+f.troops,0)});
      for(const model of SHIPS)if(output[model]>0)await tx.insert(planetGarrisonShips).values({planetId:planet.id,shipModel:model,count:output[model]})
        .onConflictDoUpdate({target:[planetGarrisonShips.planetId,planetGarrisonShips.shipModel],set:{count:sql`${planetGarrisonShips.count}+${output[model]}`}});
      await tx.update(planetGarrisons).set({troops:sql`${planetGarrisons.troops}+${output.troops}`}).where(eq(planetGarrisons.planetId,planet.id));
      await commissionCarriers(tx,base,planet,output.carriers,now);
      // Equip this minute's output immediately, rather than waiting another
      // production interval. Both transfers consume the same locked stock.
      if(refillOutpostIds.has(base.id))await refillStationedCarriers(tx,base,planet.id,
        productionFleetRows.filter(fleet=>fleet.outpostId===base.id).map(fleet=>fleet.id),now);
      await tx.update(voidOutposts).set({productionAt:now}).where(eq(voidOutposts.id,base.id));
      produced+=SHIPS.reduce((sum,m)=>sum+output[m],0);
    }
    return {produced,trimmed,repatriated:0,mainPopulation,
      productionCursor:productionFleetRows.at(-1)?.id??voidProductionFleetCursor??null};
  });
  voidProductionFleetCursor=result.productionCursor??null;
  return {produced:result.produced,trimmed:result.trimmed,repatriated:result.repatriated,mainPopulation:result.mainPopulation};
}

export type VoidOpportunity={
  id:string;
  kind:'wait'|'expand'|'reinforce'|'defend'|'retaliate'|'attackInactive';
  targetPlanetId?:string;
  threatOrderId?:string;
  distance?:number;
  sourceFleetCount?:number;
  targetFleetCount?:number;
  tactic?:'bait'|'probe'|'strike'|'retarget';
  reportNumeric?:Record<string,number>;
  targetCombatShips?:number;
  fortressTarget?:boolean;
  crossRegion?:boolean;
};
export type VoidDecision={decisionId:string;outpostId:string;originPlanetId:string;profile:VoidProductionProfile;
  difficultyTier:VoidMainDifficultyTier|'fortress';combatCap:number;ownSummary:Record<string,number>;
  candidates:VoidOpportunity[];fallbackActionId:string};

/** Main-map forces may reinforce and fight in the fortress region. */
function canDeployVoidForce(originRegion:string,targetRegion:string):boolean {
  return originRegion===targetRegion||(originRegion==='main'&&targetRegion==='voidFortress');
}

/** Fortress losses remain reclaimable; ordinary outposts retain their retaliation window. */
function hasVoidRetaliationClaim(outpost:Pick<Outpost,'profile'|'lostAt'>|undefined,now:Date):boolean{
  return outpost?.lostAt!=null&&(outpost.profile==='fortress'
    ||now.getTime()-outpost.lostAt.getTime()<=voidRules.retaliationMs);
}

async function eligibleTarget(tx:Tx,target:typeof planets.$inferSelect,now:Date):Promise<boolean>{
  if(target.ownerId===VOID_NPC_PLAYER_ID)return false;
  const [activity]=target.ownerId?await tx.select().from(playerActivity).where(eq(playerActivity.playerId,target.ownerId)):[];
  const [lost]=await tx.select().from(voidOutposts).where(eq(voidOutposts.planetId,target.id));
  const retaliation=hasVoidRetaliationClaim(lost,now);
  const [hostility]=target.ownerId?await tx.select({orderId:voidHostilityEvents.orderId}).from(voidHostilityEvents)
    .where(eq(voidHostilityEvents.attackerPlayerId,target.ownerId)).limit(1):[];
  const safeRetaliation=retaliation&&(target.ownerId===null||hostility!==undefined);
  return isVoidAttackEligible({now:now.getTime(),ownerId:target.ownerId,lastActiveAt:activity?.lastActiveAt.getTime()??null,retaliation:safeRetaliation,
    hasAttackedVoid:hostility!==undefined,
    protected:await originHasActiveShield(tx,target.id,now)||await isRecoveryProtectedTarget(tx,target.id,now)});
}

async function outpostShipTotals(tx:Tx,base:Outpost):Promise<Record<string,number>>{
  const deployed=await tx.select({model:fleetShips.shipModel,count:sql<number>`sum(${fleetShips.count})::integer`})
    .from(voidFleetOrigins)
    .innerJoin(fleets,eq(fleets.id,voidFleetOrigins.fleetId))
    .innerJoin(fleetShips,eq(fleetShips.fleetId,fleets.id))
    .where(and(eq(voidFleetOrigins.outpostId,base.id),ne(fleets.status,'destroyed')))
    .groupBy(fleetShips.shipModel);
  const stock=await tx.select().from(planetGarrisonShips).where(eq(planetGarrisonShips.planetId,base.planetId));
  const totals:Record<string,number>={};
  for(const row of deployed)totals[row.model]=(totals[row.model]??0)+row.count;
  for(const row of stock)totals[row.shipModel]=(totals[row.shipModel]??0)+row.count;
  return totals;
}

async function planetCombatTotals(tx:Tx,planetIds:string[]):Promise<Map<string,Record<string,number>>>{
  const totals=new Map<string,Record<string,number>>();
  if(planetIds.length===0)return totals;
  const stock=await tx.select({planetId:planetGarrisonShips.planetId,model:planetGarrisonShips.shipModel,
    count:sql<number>`sum(${planetGarrisonShips.count})::integer`})
    .from(planetGarrisonShips)
    .where(and(inArray(planetGarrisonShips.planetId,planetIds),inArray(planetGarrisonShips.shipModel,[...COMBAT])))
    .groupBy(planetGarrisonShips.planetId,planetGarrisonShips.shipModel);
  const stationed=await tx.select({planetId:fleets.stationedPlanetId,model:fleetShips.shipModel,
    count:sql<number>`sum(${fleetShips.count})::integer`})
    .from(fleets).innerJoin(fleetShips,eq(fleetShips.fleetId,fleets.id))
    .where(and(eq(fleets.ownerId,VOID_NPC_PLAYER_ID),ne(fleets.status,'destroyed'),
      inArray(fleets.stationedPlanetId,planetIds),inArray(fleetShips.shipModel,[...COMBAT])))
    .groupBy(fleets.stationedPlanetId,fleetShips.shipModel);
  for(const row of [...stock,...stationed]){
    if(!row.planetId)continue;
    const current=totals.get(row.planetId)??{};
    current[row.model]=(current[row.model]??0)+row.count;
    totals.set(row.planetId,current);
  }
  return totals;
}

async function liveFortressDefenseSources(tx:Tx,targetPlanetId:string):Promise<{
  eligiblePlanetIds:Set<string>;
}>{
  const outposts=await tx.select({
    planetId:voidOutposts.planetId,systemId:planets.systemId,mapRegion:systems.mapRegion
  }).from(voidOutposts).innerJoin(planets,eq(planets.id,voidOutposts.planetId))
    .innerJoin(systems,eq(systems.id,planets.systemId)).where(and(
      eq(voidOutposts.npcPlayerId,VOID_NPC_PLAYER_ID),
      isNull(voidOutposts.lostAt),eq(planets.ownerId,VOID_NPC_PLAYER_ID)
    ));
  const target=outposts.find(outpost=>outpost.planetId===targetPlanetId);
  if(!target||target.mapRegion!=='voidFortress')return {eligiblePlanetIds:new Set()};
  const planetIds=outposts.map(outpost=>outpost.planetId);
  // One snapshot must count every idle carrier (including empty/transports-only
  // carriers) while summing only combat ships. Separate statements could split
  // one transfer landing across the two eligibility thresholds.
  const availability=planetIds.length?await tx.select({
    planetId:fleets.stationedPlanetId,fleetCount:sql<number>`count(distinct ${fleets.id})::integer`,
    combatShips:sql<number>`coalesce(sum(${fleetShips.count}),0)::integer`
  }).from(fleets).leftJoin(fleetShips,and(eq(fleetShips.fleetId,fleets.id),
    inArray(fleetShips.shipModel,[...COMBAT]))).where(and(
    eq(fleets.ownerId,VOID_NPC_PLAYER_ID),eq(fleets.status,'idle'),inArray(fleets.stationedPlanetId,planetIds)
  )).groupBy(fleets.stationedPlanetId):[];
  const availableByPlanet=new Map(availability.map(row=>[row.planetId,row]));
  const eligible=outposts.filter(outpost=>outpost.planetId!==targetPlanetId
    &&canDeployVoidForce(outpost.mapRegion,target.mapRegion)
    &&(availableByPlanet.get(outpost.planetId)?.fleetCount??0)>=4
    &&(availableByPlanet.get(outpost.planetId)?.combatShips??0)>=1600);
  return {eligiblePlanetIds:new Set(eligible.map(source=>source.planetId))};
}

type VoidTargetDefense={remainingCombatShips:number;remainingGround:number;defensePpm:number;fleets:CarrierBattleFleet[];defendingFleetCount:number};

/** Planning intelligence is a terminal battle report, never current player state.
 * Unknown future reinforcement, carrier upgrades and new defenses remain unknown.
 */
function reportTargetDefense(report:BattleReport):VoidTargetDefense{
  const survivors=(report.participants??[]).filter(participant=>participant.side==='defender');
  const loaded:Record<string,number>={};
  const strength=report.activityModifiers?.some(modifier=>modifier.side==='defender')?2_000_000:1_000_000;
  const withUncertainty=(ships:Record<string,number>)=>Object.fromEntries(Object.entries(ships)
    .filter(([model])=>FIELDABLE_COMBAT_MODELS.includes(model)).map(([model,count])=>[model,Math.ceil(count*1.25)]));
  const defenderFleets:CarrierBattleFleet[]=survivors.map(participant=>{
    for(const [model,count] of Object.entries(participant.shipsAfter))loaded[model]=(loaded[model]??0)+count;
    return {fleetId:participant.fleetId,ships:withUncertainty(participant.shipsAfter),
      ...(participant.carrierModel?{carrierModel:participant.carrierModel}:{}),combatStrengthPpm:strength};
  });
  const garrison=Object.fromEntries(Object.entries(report.defenderAfter).map(([model,count])=>[model,Math.max(0,count-(loaded[model]??0))]));
  defenderFleets.push({fleetId:`report-garrison:${report.id}`,ships:withUncertainty(garrison),combatStrengthPpm:strength});
  return {remainingCombatShips:defenderFleets.reduce((sum,fleet)=>sum+combatCount(fleet.ships),0),
    remainingGround:Math.ceil(report.groundDefenseAfter*1.25),defensePpm:10_000,
    fleets:defenderFleets,defendingFleetCount:survivors.length};
}

function probeReportNumbers(report:BattleReport,now:Date):Record<string,number>{
  return {reportAgeMs:Math.max(0,now.getTime()-Date.parse(report.createdAt)),
    reportedEnemyShips:combatCount(report.defenderAfter),reportedEnemyGround:report.groundDefenseAfter,
    probeShipsLost:Math.max(0,combatCount(report.attackerBefore)-combatCount(report.attackerAfter)),
    enemyShipsDestroyed:Math.max(0,combatCount(report.defenderBefore)-combatCount(report.defenderAfter)),
    probeWonSpace:report.spaceWinner==='attacker'?1:0};
}

function combatCount(ships:Record<string,number>):number{
  return Object.entries(ships).reduce((sum,[model,count])=>sum+(FIELDABLE_COMBAT_MODELS.includes(model)?count:0),0);
}

function combatValue(ships:Record<string,number>):number{
  return Object.entries(ships).reduce((sum,[model,count])=>sum+(FIELDABLE_COMBAT_MODELS.includes(model)
    ?count*(sliceBattleRules.shipPower[model as keyof typeof sliceBattleRules.shipPower]??0):0),0);
}

function limitVoidCombatLoadout(ships:Record<string,number>,limit:number,keepTransports=false):Record<string,number>{
  const total=combatCount(ships);
  const ratio=total>0?Math.min(1,limit/total):0;
  return Object.fromEntries(Object.entries(ships).map(([model,count])=>[
    model,FIELDABLE_COMBAT_MODELS.includes(model)?Math.floor(count*ratio):keepTransports?count:0
  ]));
}

function voidCarrierBattleFleet(fleet:Pick<typeof fleets.$inferSelect,'id'|'carrierModel'|'carrierLevel'|'carrierGodstoneType'>,
  ships:Record<string,number>):CarrierBattleFleet{
  const carrierModel=CARRIER_MODELS.find(model=>model===fleet.carrierModel);
  return {fleetId:fleet.id,ships,carrierModel,carrierLevel:fleet.carrierLevel,
    carrierEffectVersion:'void-red65-blue65-2',
    carrierGodstoneType:fleet.carrierGodstoneType as CarrierBattleFleet['carrierGodstoneType']};
}

type VoidSortieAssessment={viable:boolean;reason:string;raidOnly:boolean;combatShips:number;
  survivingCombatShips:number;defendingCombatShips:number;defendingGround:number;defensePpm:number;
  bombardmentDamage:number;landingTroops:number;expectedCombatLossValue:number;
  expectedEnemyCombatLossValue:number;estimatedNetValue:number};

/** Pure planning: no commands, random hull-loss rolls or gameplay mutations. */
function assessVoidSortie(attackers:CarrierBattleFleet[],landingTroops:number,defense:VoidTargetDefense,
  occupationCapRaid:boolean):VoidSortieAssessment{
  const combatShips=attackers.reduce((sum,fleet)=>sum+combatCount(fleet.ships),0);
  const phase=resolveCarrierBattleShipPhase({ruleVersion:currentBattleRules.ruleVersion,carrierRuleVersion:'slice-carrier-2',
    seed:'void-sortie-planning',attackerFleets:attackers,defenderFleets:defense.fleets,
    groundAttack:landingTroops,groundDefense:defense.remainingGround,defenderDefensePpm:defense.defensePpm});
  const state=phase.commit.state;
  const survivingCombatShips=combatCount(state.attacker);
  const expectedCombatLossValue=Math.max(0,attackers.reduce((sum,fleet)=>sum+combatValue(fleet.ships),0)
    -combatValue(state.attacker));
  const expectedEnemyCombatLossValue=Math.max(0,defense.fleets.reduce((sum,fleet)=>sum+combatValue(fleet.ships),0)
    -combatValue(state.defender));
  const base={combatShips,survivingCombatShips,defendingCombatShips:defense.remainingCombatShips,
    defendingGround:defense.remainingGround,defensePpm:defense.defensePpm,landingTroops,
    expectedCombatLossValue,expectedEnemyCombatLossValue};
  // A predicted space victory is enough; do not require a survival margin.
  if(state.spaceWinner!=='attacker')
    return {...base,viable:false,reason:'insufficient-space-force',raidOnly:true,bombardmentDamage:0,
      estimatedNetValue:expectedEnemyCombatLossValue-expectedCombatLossValue};
  const bombarded=resolveBattlePhase({...state,ruleVersion:currentBattleRules.ruleVersion,seed:'void-sortie-planning',phase:'bombardment'});
  const bombardmentDamage=defense.remainingGround-bombarded.state.groundDefense;
  const ground=resolveBattlePhase({...bombarded.state,ruleVersion:currentBattleRules.ruleVersion,seed:'void-sortie-planning',phase:'ground'});
  const canOccupy=!occupationCapRaid&&ground.state.groundDefense===0&&ground.state.groundAttack>0;
  // Compare projected combat power exchanged, with each ground troop valued
  // at one unit. This is a tactical heuristic, not a claim of resource prices.
  const siegeNet=expectedEnemyCombatLossValue+bombardmentDamage-expectedCombatLossValue;
  const captureBonus=Math.max(1,defense.remainingGround
    +defense.fleets.reduce((sum,fleet)=>sum+combatValue(fleet.ships),0))*0.1;
  const occupationNet=expectedEnemyCombatLossValue+defense.remainingGround+captureBonus
    -expectedCombatLossValue-Math.max(0,landingTroops-ground.state.groundAttack);
  const worthwhileOccupation=canOccupy&&occupationNet>0;
  const usefulRaid=siegeNet>0;
  return {...base,viable:worthwhileOccupation||usefulRaid,
    reason:worthwhileOccupation?'occupation':usefulRaid?'siege':'exchange-not-worthwhile',
    raidOnly:!worthwhileOccupation,bombardmentDamage,
    estimatedNetValue:worthwhileOccupation?occupationNet:siegeNet};
}

export function selectFortressRetaliationFleets<T extends Pick<typeof fleets.$inferSelect,'id'|'stationedPlanetId'|'troops'>>(input:{
  fleets:T[];
  ships:Array<Pick<typeof fleetShips.$inferSelect,'fleetId'|'shipModel'|'count'>>;
  targetCombatShips:number;
  targetGround:number;
  maximumFleets?:number;
}):T[]{
  const plan=voidFortressRetaliationPlan({remainingCombatShips:input.targetCombatShips,remainingGround:input.targetGround});
  const weights=plan.compositionWeights;
  const combatByFleet=new Map<string,number>();
  for(const ship of input.ships)if((COMBAT as readonly string[]).includes(ship.shipModel))
    combatByFleet.set(ship.fleetId,(combatByFleet.get(ship.fleetId)??0)+ship.count);
  const eligible=input.fleets.filter(fleet=>fleet.troops>0&&(combatByFleet.get(fleet.id)??0)>=200);
  const shipsByFleet=Map.groupBy(input.ships,ship=>ship.fleetId);
  const fleetData=eligible.map(fleet=>({fleet,score:(shipsByFleet.get(fleet.id)??[]).reduce((sum,ship)=>
    sum+ship.count*(weights[ship.shipModel as keyof typeof weights]??0),0)}));
  const targetFleetCount=Math.min(eligible.length,input.maximumFleets??plan.maximumFleets);
  const selected:T[]=[];
  // Sort once per source. Re-sorting the entire remaining force for every
  // selection becomes quadratic when main-map reserves join the operation.
  const groups=new Map<string,{items:typeof fleetData;used:number;limit:number}>();
  for(const item of fleetData){
    const originId=item.fleet.stationedPlanetId??'';
    let group=groups.get(originId);
    if(!group){group={items:[],used:0,limit:0};groups.set(originId,group);}
    group.items.push(item);
  }
  for(const group of groups.values()){
    group.items.sort((left,right)=>right.score-left.score||left.fleet.id.localeCompare(right.fleet.id));
    group.limit=Math.max(0,group.items.length-2);
  }
  while(selected.length<targetFleetCount){
    const heads=[...groups].filter(([,group])=>group.used<group.limit)
      .map(([originId,group])=>({originId,group,item:group.items[group.used]!}));
    if(!heads.length)break;
    const weighted=heads.filter(head=>head.item.score>0);
    const next=weighted.length?weighted.sort((left,right)=>left.group.used-right.group.used
      ||right.item.score-left.item.score||left.originId.localeCompare(right.originId)
      ||left.item.fleet.id.localeCompare(right.item.fleet.id))[0]!
      :heads.sort((left,right)=>left.item.fleet.id.localeCompare(right.item.fleet.id))[0]!;
    selected.push(next.item.fleet);
    next.group.used++;
  }
  return selected;
}

/** Keep ordinary Void attacks to a bounded wave even when an outpost has a large reserve. */
export function selectVoidAttackFleets<T>(ready:readonly T[]):T[] {
  return ready.slice(0,Math.min(VOID_ATTACK_WAVE_FLEET_LIMIT,Math.floor(ready.length/2)));
}

export function buildFortressRetaliationLoadouts(input:{
  fleets:Array<Pick<typeof fleets.$inferSelect,'id'|'stationedPlanetId'|'capacity'>>;
  ships:Array<Pick<typeof fleetShips.$inferSelect,'fleetId'|'shipModel'|'count'>>;
  stock:Array<Pick<typeof planetGarrisonShips.$inferSelect,'planetId'|'shipModel'|'count'>>;
  compositionWeights:{fighterMk2:number;bomberMk2:number;interceptorMk2:number};
}):Map<string,Record<string,number>>{
  const result=new Map<string,Record<string,number>>();
  const byOrigin=Map.groupBy(input.fleets,fleet=>fleet.stationedPlanetId??'');
  const shipsByFleet=Map.groupBy(input.ships,ship=>ship.fleetId);
  for(const [originId,originFleets] of byOrigin){
    const available=Object.fromEntries(COMBAT.map(model=>[model,
      input.stock.filter(row=>row.planetId===originId&&row.shipModel===model).reduce((sum,row)=>sum+row.count,0)
    ])) as Record<typeof COMBAT[number],number>;
    // Dispatch reconciles loadouts in request order. A later carrier's ships
    // are not in the hangar yet and cannot fund an earlier carrier's loadout.
    for(const fleet of originFleets){
      const existing=shipsByFleet.get(fleet.id)??[];
      for(const row of existing){
        if((COMBAT as readonly string[]).includes(row.shipModel)){
          available[row.shipModel as typeof COMBAT[number]]+=row.count;
        }
      }
      const nonCombat=Object.fromEntries(existing.filter(row=>!(COMBAT as readonly string[]).includes(row.shipModel))
        .map(row=>[row.shipModel,row.count]));
      const room=Math.max(0,fleet.capacity-Object.values(nonCombat).reduce((sum,count)=>sum+count,0));
      const assigned={fighterMk2:0,bomberMk2:0,interceptorMk2:0};
      let remaining=room;
      while(remaining>0){
        const next=COMBAT.filter(model=>available[model]>0).sort((left,right)=>
          assigned[left]/Math.max(1,input.compositionWeights[left])
            -assigned[right]/Math.max(1,input.compositionWeights[right])
          ||COMBAT.indexOf(left)-COMBAT.indexOf(right))[0];
        if(!next)break;
        assigned[next]+=1;
        available[next]-=1;
        remaining-=1;
      }
      result.set(fleet.id,{...nonCombat,...assigned});
    }
  }
  return result;
}

/** Keeps live main-map defense inside its dynamic tier without touching fleets in flight or active combat. */
async function trimPlanetVoidCombatToCap(tx:Tx,planetId:string,combatCap:number):Promise<{
  trimmed:number;totals:Record<typeof COMBAT[number],number>
}>{
  let trimmed=0;
  const totals={fighterMk2:0,bomberMk2:0,interceptorMk2:0};
  const stocks=await tx.select().from(planetGarrisonShips).where(and(
    eq(planetGarrisonShips.planetId,planetId),inArray(planetGarrisonShips.shipModel,[...COMBAT])
  )).for('update');
  const loaded=await tx.select({fleetId:fleetShips.fleetId,model:fleetShips.shipModel,count:fleetShips.count}).from(fleetShips)
    .innerJoin(fleets,eq(fleets.id,fleetShips.fleetId))
    .where(and(eq(fleets.ownerId,VOID_NPC_PLAYER_ID),eq(fleets.stationedPlanetId,planetId),eq(fleets.status,'idle'),
      inArray(fleetShips.shipModel,[...COMBAT]))).orderBy(asc(fleetShips.fleetId),asc(fleetShips.shipModel));
  for(const model of COMBAT){
    const stock=stocks.find(row=>row.shipModel===model),modelLoaded=loaded.filter(row=>row.model===model);
    const before=(stock?.count??0)+modelLoaded.reduce((sum,row)=>sum+row.count,0);
    totals[model]=Math.min(before,combatCap);
    let excess=Math.max(0,before-combatCap);
    if(excess===0)continue;
    if(stock&&stock.count>0){
      const reduction=Math.min(excess,stock.count);
      await tx.update(planetGarrisonShips).set({count:stock.count-reduction}).where(and(
        eq(planetGarrisonShips.planetId,planetId),eq(planetGarrisonShips.shipModel,model)
      ));
      excess-=reduction;trimmed+=reduction;
    }
    for(const row of modelLoaded){
      if(excess===0)break;
      const reduction=Math.min(excess,row.count),remaining=row.count-reduction;
      if(remaining===0)await tx.delete(fleetShips).where(and(eq(fleetShips.fleetId,row.fleetId),eq(fleetShips.shipModel,model)));
      else await tx.update(fleetShips).set({count:remaining}).where(and(eq(fleetShips.fleetId,row.fleetId),eq(fleetShips.shipModel,model)));
      excess-=reduction;trimmed+=reduction;
    }
  }
  return {trimmed,totals};
}

/** Claim a durable decision slot, then release ALL database locks before calling the model. */
export async function takeVoidDecision(db:Database,now:Date,mainPopulation?:VoidMainPopulationSnapshot):Promise<VoidDecision|null>{
  return db.orm.transaction(async tx=>{
    await lockController(tx);
    const [npc]=await tx.select().from(voidNpcPlayers).where(eq(voidNpcPlayers.playerId,VOID_NPC_PLAYER_ID));
    if(!npc?.enabled)return null;
    let tacticalPlan=await readVoidTacticalPlan(tx,npc.playerId,now);
    let probeReport:BattleReport|undefined;
    if(tacticalPlan?.phase==='observing'&&tacticalPlan.observeAfter<=now){
      const intelligence=await readVoidProbeReport(tx,tacticalPlan,now);
      if(intelligence.state==='ready')probeReport=intelligence.report;
      else if(intelligence.state==='invalid'){
        await finishVoidAmbush(tx,tacticalPlan,now,intelligence.reason);
        tacticalPlan={...tacticalPlan,phase:'cooldown',reservedFleetIds:[],
          cooldownUntil:new Date(now.getTime()+voidProbeRules.targetCooldownMs)};
      }else await deferVoidObservation(tx,tacticalPlan,now);
    }
    const owned=await tx.select().from(planets).where(eq(planets.ownerId,npc.playerId));
    const outposts=await tx.select().from(voidOutposts).where(and(eq(voidOutposts.npcPlayerId,npc.playerId),isNull(voidOutposts.lostAt)))
      .orderBy(asc(voidOutposts.decisionAt));
    const dueOutposts=outposts.filter(b=>b.decisionAt<=now&&owned.some(p=>p.id===b.planetId));
    const [probeTarget]=tacticalPlan?.phase==='observing'&&probeReport?await tx.select({planet:planets,
      mapRegion:systems.mapRegion,x:systems.x,y:systems.y}).from(planets)
      .innerJoin(systems,eq(systems.id,planets.systemId)).where(eq(planets.id,tacticalPlan.targetPlanetId)):[];
    const probeRegionSources=probeTarget&&dueOutposts.length?await tx.select({id:voidOutposts.id}).from(voidOutposts)
      .innerJoin(planets,eq(planets.id,voidOutposts.planetId)).innerJoin(systems,eq(systems.id,planets.systemId))
      .where(and(inArray(voidOutposts.id,dueOutposts.map(base=>base.id)),or(eq(systems.mapRegion,probeTarget.mapRegion),sql`${probeTarget.mapRegion}='voidFortress' and ${systems.mapRegion}='main'`))):[];
    const probeSourceIds=new Set(probeRegionSources.map(source=>source.id));
    const base=dueOutposts.find(base=>probeSourceIds.has(base.id))??dueOutposts[0];
    if(!base)return null;
    const decisionIntervalMs=base.profile==='fortress'?voidRules.fortressDecisionIntervalMs:voidRules.decisionIntervalMs;
    await tx.update(voidOutposts).set({decisionAt:new Date(now.getTime()+decisionIntervalMs)}).where(eq(voidOutposts.id,base.id));
    const origin=owned.find(p=>p.id===base.planetId)!;
    const [system]=await tx.select().from(systems).where(eq(systems.id,origin.systemId));
    const mainTiers=voidMainTierAssignments(outposts.filter(outpost=>outpost.profile==='standard'
      &&owned.some(planet=>planet.id===outpost.planetId)).map(outpost=>outpost.planetId));
    const difficulty=base.profile==='fortress'
      ?{tier:'fortress' as const,combatCap:voidFortressCombatCap(system?.name??'')}
      :voidMainDifficulty({...(mainPopulation??await readVoidMainPopulationSnapshotInTransaction(tx,now)),
        tier:mainTiers[base.planetId]!});
    const localFleets=await tx.select().from(fleets).where(and(eq(fleets.ownerId,npc.playerId),eq(fleets.stationedPlanetId,origin.id),eq(fleets.status,'idle')));
    let candidates:VoidOpportunity[]=[{id:'wait',kind:'wait'}];
    const localShips=localFleets.length?await tx.select().from(fleetShips).where(inArray(fleetShips.fleetId,localFleets.map(f=>f.id))):[];
    const combatShips=localShips.filter(s=>(COMBAT as readonly string[]).includes(s.shipModel)).reduce((n,s)=>n+s.count,0);
    const totals=await outpostShipTotals(tx,base);
    const saturatedCombatModels=COMBAT.filter(model=>(totals[model]??0)>=difficulty.combatCap).length;
    const [standardOwnedRow]=await tx.select({count:sql<number>`count(*)::integer`}).from(planets)
      .innerJoin(systems,eq(systems.id,planets.systemId))
      .where(and(eq(planets.ownerId,npc.playerId),eq(systems.mapRegion,'main')));
    const standardOwned=standardOwnedRow?.count??0;
    if(system&&localFleets.length>=4&&combatShips>=1600){
      const activeTargets=new Set((await tx.select({id:fleetOrders.targetPlanetId}).from(fleetOrders)
        .where(and(eq(fleetOrders.actorId,npc.playerId),inArray(fleetOrders.status,['scheduled','traveling','resolving','arrived'])))).map(p=>p.id));
      const incomingFortressRows = await tx.select({id:fleetOrders.id,targetPlanetId:fleetOrders.targetPlanetId,
            submittedAt:fleetOrders.submittedAt}).from(fleetOrders)
            .innerJoin(voidOutposts,and(eq(voidOutposts.planetId,fleetOrders.targetPlanetId),eq(voidOutposts.profile,'fortress'),isNull(voidOutposts.lostAt)))
            .where(and(ne(fleetOrders.actorId,npc.playerId),eq(fleetOrders.kind,'attack'),
              inArray(fleetOrders.status,['scheduled','resolving'])))
            .orderBy(asc(fleetOrders.submittedAt),asc(fleetOrders.id));
      const incomingFortressTargets=new Map<string,{id:string;submittedAt:Date}>();
      for(const row of incomingFortressRows)if(!incomingFortressTargets.has(row.targetPlanetId)){
        incomingFortressTargets.set(row.targetPlanetId,{id:row.id,submittedAt:row.submittedAt});
      }
      if(saturatedCombatModels>0||incomingFortressTargets.size>0||base.profile==='standard'){
        const reinforcementOutposts=await tx.select({
          id:voidOutposts.id,profile:voidOutposts.profile,planetId:voidOutposts.planetId,
          systemId:planets.systemId,systemName:systems.name,mapRegion:systems.mapRegion,x:systems.x,y:systems.y
        }).from(voidOutposts)
          .innerJoin(planets,eq(planets.id,voidOutposts.planetId))
          .innerJoin(systems,eq(systems.id,planets.systemId))
          .where(and(eq(voidOutposts.npcPlayerId,npc.playerId),isNull(voidOutposts.lostAt),eq(planets.ownerId,npc.playerId)));
        const reinforcementPlanetIds=reinforcementOutposts.map(outpost=>outpost.planetId);
        const stationedCounts=reinforcementPlanetIds.length?await tx.select({
          planetId:fleets.stationedPlanetId,count:sql<number>`count(*)::integer`
        }).from(fleets).where(and(
          eq(fleets.ownerId,npc.playerId),eq(fleets.status,'idle'),inArray(fleets.stationedPlanetId,reinforcementPlanetIds)
        )).groupBy(fleets.stationedPlanetId):[];
        const counts=new Map(stationedCounts.map(row=>[row.planetId,row.count]));
        const defenseTotals=await planetCombatTotals(tx,reinforcementPlanetIds);
        const earliestThreatAt=incomingFortressRows[0]?.submittedAt;
        const priorDefenseRows=earliestThreatAt&&incomingFortressTargets.size?await tx.select({
          originPlanetId:fleetOrders.originPlanetId,targetPlanetId:fleetOrders.targetPlanetId,
          submittedAt:fleetOrders.submittedAt
        }).from(fleetOrders).where(and(eq(fleetOrders.actorId,npc.playerId),eq(fleetOrders.kind,'transfer'),
          inArray(fleetOrders.targetPlanetId,[...incomingFortressTargets.keys()]),gte(fleetOrders.submittedAt,earliestThreatAt))):[];
        const priorDefensePairs=new Set(priorDefenseRows.filter(row=>
          row.submittedAt>=(incomingFortressTargets.get(row.targetPlanetId)?.submittedAt??row.submittedAt)
        ).map(row=>`${row.originPlanetId}:${row.targetPlanetId}`));
        const reinforcement=reinforcementOutposts
          .filter(outpost=>canDeployVoidForce(system.mapRegion,outpost.mapRegion)
            &&(outpost.profile==='fortress'||(outpost.profile===base.profile
              &&!isVoidMilitaryQuietTimeForProfile(base.profile as VoidProductionProfile,now)
              &&mainTiers[outpost.planetId]===difficulty.tier))
            &&outpost.planetId!==origin.id
            &&(!activeTargets.has(outpost.planetId)||incomingFortressTargets.has(outpost.planetId))
            &&(incomingFortressTargets.has(outpost.planetId)
              ?!priorDefensePairs.has(`${origin.id}:${outpost.planetId}`)
              :outpost.profile==='fortress'||COMBAT.some(model=>(defenseTotals.get(outpost.planetId)?.[model]??0)<difficulty.combatCap)))
          .map(outpost=>({...outpost,fleetCount:counts.get(outpost.planetId)??0,
            distance:Math.hypot(outpost.x-system.x,outpost.y-system.y),
            defending:incomingFortressTargets.has(outpost.planetId)}))
          .filter(outpost=>outpost.defending||outpost.mapRegion==='voidFortress'||outpost.fleetCount+1<localFleets.length)
          .sort((a,b)=>Number(b.defending)-Number(a.defending)||a.fleetCount-b.fleetCount
            ||a.distance-b.distance||a.planetId.localeCompare(b.planetId))[0];
        if(reinforcement)candidates.push({id:reinforcement.defending?'defend-1':'reinforce-1',
          kind:reinforcement.defending?'defend':'reinforce',targetPlanetId:reinforcement.planetId,
          threatOrderId:incomingFortressTargets.get(reinforcement.planetId)?.id,
          fortressTarget:reinforcement.mapRegion==='voidFortress',crossRegion:reinforcement.mapRegion!==system.mapRegion,
          distance:Math.round(reinforcement.distance),sourceFleetCount:localFleets.length,targetFleetCount:reinforcement.fleetCount});
      }
      const nearby=await tx.select({planet:planets,x:systems.x,y:systems.y,mapRegion:systems.mapRegion}).from(planets).innerJoin(systems,eq(systems.id,planets.systemId))
        .where(and(eq(systems.kind,'public'),sql`${planets.ownerId} is distinct from ${npc.playerId}`));
      const coolingTargets=await readVoidProbeCooldownTargets(tx,npc.playerId,nearby.filter(row=>canDeployVoidForce(system.mapRegion,row.mapRegion)
        &&(row.mapRegion==='voidFortress'||(!isVoidMilitaryQuietTimeForProfile(base.profile as VoidProductionProfile,now)
          &&Math.hypot(row.x-system.x,row.y-system.y)<=650))).map(row=>row.planet.id),now);
      const reserved=new Set((await tx.select({id:planetBirthSlots.planetId}).from(planetBirthSlots)).map(p=>p.id));
      const lost=await tx.select().from(voidOutposts).where(eq(voidOutposts.npcPlayerId,npc.playerId));
      const reclaimablePlanetIds=new Set(lost.filter(outpost=>hasVoidRetaliationClaim(outpost,now)).map(outpost=>outpost.planetId));
      const searchRadius=base.profile==='fortress'?10_000:650;
      const candidateLimit=base.profile==='fortress'?20:7;
      let fortressRetaliationSources:{planetId:string;systemId:string;x:number;y:number;readyFleetCount:number}[]=[];
      {
        const sourceRows=await tx.select({planetId:voidOutposts.planetId,systemId:systems.id,x:systems.x,y:systems.y})
          .from(voidOutposts).innerJoin(planets,eq(planets.id,voidOutposts.planetId))
          .innerJoin(systems,eq(systems.id,planets.systemId))
          .where(and(eq(voidOutposts.npcPlayerId,npc.playerId),
            isNull(voidOutposts.lostAt),eq(planets.ownerId,npc.playerId),inArray(systems.mapRegion,['main','voidFortress'])));
        const sourcePlanetIds=sourceRows.map(row=>row.planetId);
        const threatened=new Set((await tx.select({planetId:fleetOrders.targetPlanetId}).from(fleetOrders)
          .where(and(ne(fleetOrders.actorId,npc.playerId),eq(fleetOrders.kind,'attack'),
            inArray(fleetOrders.status,['scheduled','resolving'])))).map(row=>row.planetId));
        const readyRows=sourcePlanetIds.length?await tx.select({planetId:fleets.stationedPlanetId,fleetId:fleets.id,
          troops:fleets.troops,shipModel:fleetShips.shipModel,count:fleetShips.count}).from(fleets)
          .leftJoin(fleetShips,eq(fleetShips.fleetId,fleets.id)).where(and(eq(fleets.ownerId,npc.playerId),
            eq(fleets.status,'idle'),eq(fleets.avoidCombat,false),inArray(fleets.stationedPlanetId,sourcePlanetIds))):[];
        const readyByPlanet=new Map<string,Set<string>>();
        const combatByFleet=new Map<string,number>();
        for(const row of readyRows){
          if(!row.planetId||row.troops<=0||threatened.has(row.planetId))continue;
          if(row.shipModel&&(COMBAT as readonly string[]).includes(row.shipModel))
            combatByFleet.set(row.fleetId,(combatByFleet.get(row.fleetId)??0)+(row.count??0));
        }
        for(const row of readyRows){
          if(row.planetId&&row.troops>0&&!threatened.has(row.planetId)&&(combatByFleet.get(row.fleetId)??0)>=200){
            if(!readyByPlanet.has(row.planetId))readyByPlanet.set(row.planetId,new Set());
            readyByPlanet.get(row.planetId)!.add(row.fleetId);
          }
        }
        fortressRetaliationSources=sourceRows.filter(source=>!threatened.has(source.planetId))
          .map(source=>({...source,readyFleetCount:readyByPlanet.get(source.planetId)?.size??0}))
          .filter(source=>source.readyFleetCount>=3);
      }
      for(const target of nearby.map(p=>({...p,distance:Math.hypot(p.x-system.x,p.y-system.y)}))
        .filter(p=>canDeployVoidForce(system.mapRegion,p.mapRegion)
          &&(p.mapRegion==='voidFortress'||(!isVoidMilitaryQuietTimeForProfile(base.profile as VoidProductionProfile,now)
            &&p.distance<=searchRadius)))
        .sort((a,b)=>Number(tacticalPlan?.phase==='observing'&&b.planet.id===tacticalPlan.targetPlanetId)
          -Number(tacticalPlan?.phase==='observing'&&a.planet.id===tacticalPlan.targetPlanetId)
          ||Number(reclaimablePlanetIds.has(b.planet.id))-Number(reclaimablePlanetIds.has(a.planet.id))
          ||a.distance-b.distance||a.planet.id.localeCompare(b.planet.id))){
        if(candidates.length>=candidateLimit)break;
        const baseLost=lost.find(b=>b.planetId===target.planet.id);
        const reclaimableLoss=hasVoidRetaliationClaim(baseLost,now);
        const kind:VoidOpportunity['kind']=reclaimableLoss?'retaliate':target.planet.ownerId===null?'expand':'attackInactive';
        if(kind==='retaliate'&&target.mapRegion==='voidFortress'){
          const sortieFleetCount=fortressRetaliationSources
            .sort((left,right)=>Number(right.systemId===target.planet.systemId)-Number(left.systemId===target.planet.systemId)
              ||Math.hypot(left.x-target.x,left.y-target.y)-Math.hypot(right.x-target.x,right.y-target.y)
              ||left.planetId.localeCompare(right.planetId))
            .reduce((total,source)=>total+Math.max(0,source.readyFleetCount-2),0);
          if(sortieFleetCount<2)continue;
        }
        if(kind==='expand'&&target.mapRegion==='main'&&standardOwned>=voidRules.maximumOutposts)continue;
        if(tacticalPlan?.phase==='observing'&&tacticalPlan.targetPlanetId===target.planet.id
          &&tacticalPlan.observeAfter>now)continue;
        if(coolingTargets.has(target.planet.id))continue;
        if(tacticalPlan?.phase==='cooldown'&&tacticalPlan.cooldownUntil>now
          &&tacticalPlan.targetPlanetId===target.planet.id)continue;
        if(reserved.has(target.planet.id)||activeTargets.has(target.planet.id)||!await eligibleTarget(tx,target.planet,now))continue;
        candidates.push({id:`target-${candidates.length}`,kind,
          targetPlanetId:target.planet.id,distance:Math.round(target.distance),
          fortressTarget:target.mapRegion==='voidFortress',crossRegion:target.mapRegion!==system.mapRegion,
          ...(target.planet.ownerId?{tactic:'probe' as const}:{})});
      }
      if(candidates.some(candidate=>candidate.kind!=='wait')){
        candidates=candidates.filter(candidate=>candidate.kind!=='wait');
      }
    }
    // An active probe is evaluated from its own completed report. A failed
    // target cools down individually; other planets can be probed immediately.
    if(candidates.some(candidate=>candidate.kind==='defend')){
      candidates=candidates.filter(candidate=>candidate.kind==='defend');
    }else if(tacticalPlan?.phase==='observing'){
      // A completed probe must not depend on this base's general search radius,
      // candidate limit or local strength. Execution checks our available force.
      const [birthSlot]=probeTarget?await tx.select({id:planetBirthSlots.planetId}).from(planetBirthSlots)
        .where(eq(planetBirthSlots.planetId,probeTarget.planet.id)):[];
      const [lostProbeTarget]=probeTarget?await tx.select().from(voidOutposts)
        .where(eq(voidOutposts.planetId,probeTarget.planet.id)):[];
      const canStrike=probeTarget&&system&&canDeployVoidForce(system.mapRegion,probeTarget.mapRegion)
        &&(probeTarget.mapRegion==='voidFortress'||!isVoidMilitaryQuietTimeForProfile(base.profile as VoidProductionProfile,now))
        &&probeTarget.planet.ownerId===tacticalPlan.targetOwnerId&&!birthSlot
        &&await eligibleTarget(tx,probeTarget.planet,now);
      const reportNumeric=probeReport?probeReportNumbers(probeReport,now):undefined;
      candidates=probeReport?[
        ...(canStrike?[{id:'probe-main-strike',kind:hasVoidRetaliationClaim(lostProbeTarget,now)
          ?'retaliate' as const:'attackInactive' as const,tactic:'strike' as const,targetPlanetId:tacticalPlan.targetPlanetId,
          distance:Math.round(Math.hypot(probeTarget.x-system!.x,probeTarget.y-system!.y)),
          fortressTarget:probeTarget.mapRegion==='voidFortress',crossRegion:probeTarget.mapRegion!==system!.mapRegion,
          targetCombatShips:combatCount(probeReport.defenderAfter),
          targetFleetCount:probeReport.participants?.filter(participant=>participant.side==='defender').length??0,
          reportNumeric}]:[]),
        {id:'probe-next-target',kind:'wait',tactic:'retarget',targetPlanetId:tacticalPlan.targetPlanetId,reportNumeric}
      ]:[{id:'probe-await-report',kind:'wait'}];
    }else if(base.profile==='fortress'&&candidates.some(candidate=>candidate.kind==='retaliate')){
      candidates=candidates.filter(candidate=>candidate.kind==='retaliate');
    }
    const fallback=candidates.find(c=>c.kind==='defend')??candidates.find(c=>c.kind==='retaliate')??candidates.find(c=>c.kind==='reinforce')
      ??candidates.find(c=>c.kind==='attackInactive')??candidates.find(c=>c.kind==='expand')??candidates[0]!;
    return {decisionId:`${base.id}:${now.getTime()}`,outpostId:base.id,originPlanetId:base.planetId,profile:base.profile as VoidProductionProfile,
      difficultyTier:difficulty.tier,combatCap:difficulty.combatCap,
      ownSummary:{carriers:localFleets.length,combatShips,ownedPlanets:owned.length,standardOutposts:standardOwned,saturatedCombatModels},candidates,fallbackActionId:fallback.id};
  });
}

/** Revalidate the decision against live state; every attack uses the player order path. */
export async function executeVoidDecision(db:Database,decision:VoidDecision,actionId:string,now:Date):Promise<{
  orders:number;holdReason?:string;assessment?:VoidSortieAssessment;tactic?:'probe'|'observe'|'strike'|'abort'
}> {
  const action=decision.candidates.find(a=>a.id===actionId);
  if(!action)throw new Error('Void action is not allowlisted');
  if(action.kind==='wait'){
    if(action.tactic==='retarget')return db.orm.transaction(async tx=>{
      await lockController(tx);
      const [npc]=await tx.select().from(voidNpcPlayers).where(eq(voidNpcPlayers.playerId,VOID_NPC_PLAYER_ID));
      if(!npc?.enabled)return {orders:0};
      const plan=await readVoidTacticalPlan(tx,VOID_NPC_PLAYER_ID,now);
      if(plan?.phase!=='observing'||plan.targetPlanetId!==action.targetPlanetId)return {orders:0};
      const intelligence=await readVoidProbeReport(tx,plan,now);
      if(intelligence.state==='pending')return {orders:0,holdReason:'probe-awaiting-report',tactic:'observe' as const};
      await finishVoidAmbush(tx,plan,now,'probe-model-chose-next-target');
      return {orders:0,holdReason:'probe-model-chose-next-target',tactic:'abort' as const};
    });
    return {orders:0,...(action.id==='probe-await-report'?{holdReason:'probe-awaiting-report',tactic:'observe' as const}:{})};
  }
  return db.orm.transaction(async tx=>{
    await lockController(tx);
    const [npc]=await tx.select().from(voidNpcPlayers).where(eq(voidNpcPlayers.playerId,VOID_NPC_PLAYER_ID));
    if(!npc?.enabled)return {orders:0};
    let tacticalPlan=await readVoidTacticalPlan(tx,npc.playerId,now);
    const [origin]=await tx.select().from(planets).where(eq(planets.id,decision.originPlanetId));
    const [originSystem]=origin?await tx.select({mapRegion:systems.mapRegion}).from(systems).where(eq(systems.id,origin.systemId)):[];
    const [target]=await tx.select({planet:planets,mapRegion:systems.mapRegion,systemName:systems.name,x:systems.x,y:systems.y}).from(planets)
      .innerJoin(systems,eq(systems.id,planets.systemId)).where(eq(planets.id,action.targetPlanetId!));
    if(origin?.ownerId!==npc.playerId||!originSystem||!target||!canDeployVoidForce(originSystem.mapRegion,target.mapRegion))return {orders:0};
    const militaryProfile=target.mapRegion==='voidFortress'?'fortress':decision.profile;
    if(isVoidMilitaryQuietTimeForProfile(militaryProfile,now))return {orders:0};
    const playerAttack=target.planet.ownerId!==null&&target.planet.ownerId!==npc.playerId
      &&action.kind!=='defend'&&action.kind!=='reinforce';
    if(action.tactic==='probe'&&!playerAttack)return {orders:0,holdReason:'probe-target-changed'};
    if(playerAttack){
      if(tacticalPlan?.phase==='observing'){
        if(action.tactic!=='strike'||tacticalPlan.targetPlanetId!==target.planet.id)
          return {orders:0,holdReason:'probe-awaiting-report',tactic:'observe'};
      }else{
        const coolingTargets=await readVoidProbeCooldownTargets(tx,npc.playerId,[target.planet.id],now);
        if(coolingTargets.has(target.planet.id)||(tacticalPlan&&tacticalPlan.cooldownUntil>now
          &&tacticalPlan.targetPlanetId===target.planet.id))return {orders:0,holdReason:'probe-target-cooldown'};
        if(action.tactic!=='probe')return {orders:0,holdReason:'probe-required'};
      }
    }
    if(action.tactic==='strike'&&!(tacticalPlan?.phase==='observing'&&tacticalPlan.targetPlanetId===target.planet.id))
      return {orders:0,holdReason:'probe-required'};
    // Legacy reservations have been released by readVoidTacticalPlan.
    const reservedFleetIds=new Set<string>();
    let reinforcementTargetOutpost:Pick<Outpost,'id'|'profile'>|undefined;
    let reinforcementSourceOutpost:Pick<Outpost,'id'|'profile'>|undefined;
    if(action.kind==='reinforce'||action.kind==='defend'){
      const [sourceOutpost]=await tx.select({id:voidOutposts.id,profile:voidOutposts.profile}).from(voidOutposts).where(and(
        eq(voidOutposts.id,decision.outpostId),eq(voidOutposts.planetId,origin.id),isNull(voidOutposts.lostAt)
      ));
      const [targetOutpost]=await tx.select({id:voidOutposts.id,profile:voidOutposts.profile}).from(voidOutposts).where(and(
        eq(voidOutposts.planetId,target.planet.id),eq(voidOutposts.npcPlayerId,npc.playerId),isNull(voidOutposts.lostAt)
      ));
      reinforcementSourceOutpost=sourceOutpost;
      reinforcementTargetOutpost=targetOutpost;
      if(target.planet.ownerId!==npc.playerId||!sourceOutpost||sourceOutpost.profile!==decision.profile
        ||!targetOutpost||(targetOutpost.profile!==decision.profile&&target.mapRegion!=='voidFortress')
        ||await originHasActiveShield(tx,target.planet.id,now))return {orders:0};
      if(action.kind==='defend'){
        const [incomingAttack]=await tx.select({id:fleetOrders.id,submittedAt:fleetOrders.submittedAt}).from(fleetOrders).where(and(
          ne(fleetOrders.actorId,npc.playerId),eq(fleetOrders.kind,'attack'),
          eq(fleetOrders.targetPlanetId,target.planet.id),
          action.threatOrderId?eq(fleetOrders.id,action.threatOrderId):sql`true`,
          inArray(fleetOrders.status,['scheduled','resolving'])
        )).orderBy(asc(fleetOrders.submittedAt),asc(fleetOrders.id)).limit(1).for('update');
        if(!incomingAttack)return {orders:0};
        const [priorResponse]=await tx.select({id:fleetOrders.id}).from(fleetOrders).where(and(
          eq(fleetOrders.actorId,npc.playerId),eq(fleetOrders.kind,'transfer'),eq(fleetOrders.originPlanetId,origin.id),
          eq(fleetOrders.targetPlanetId,target.planet.id),gte(fleetOrders.submittedAt,incomingAttack.submittedAt)
        )).limit(1);
        if(priorResponse)return {orders:0};
        const liveSources=await liveFortressDefenseSources(tx,target.planet.id);
        if(!liveSources.eligiblePlanetIds.has(origin.id))return {orders:0};
      }
      if(decision.profile==='standard'&&target.mapRegion!=='voidFortress'){
        const activeMain=await tx.select({planetId:voidOutposts.planetId}).from(voidOutposts)
          .innerJoin(planets,eq(planets.id,voidOutposts.planetId))
          .where(and(eq(voidOutposts.npcPlayerId,npc.playerId),eq(voidOutposts.profile,'standard'),
            isNull(voidOutposts.lostAt),eq(planets.ownerId,npc.playerId)));
        const currentTiers=voidMainTierAssignments(activeMain.map(outpost=>outpost.planetId));
        if(currentTiers[origin.id]!==decision.difficultyTier
          ||currentTiers[target.planet.id]!==decision.difficultyTier)return {orders:0};
      }
    }else if(!await eligibleTarget(tx,target.planet,now))return {orders:0};
    const [activeStandard]=await tx.select({count:sql<number>`count(*)::integer`}).from(planets)
      .innerJoin(systems,eq(systems.id,planets.systemId))
      .where(and(eq(planets.ownerId,npc.playerId),eq(systems.mapRegion,'main')));
    const pending=await tx.select({id:fleetOrders.targetPlanetId,kind:fleetOrders.kind,ownerId:planets.ownerId,
      mapRegion:systems.mapRegion,troops:fleets.troops}).from(fleetOrders)
      .innerJoin(fleets,eq(fleets.id,fleetOrders.fleetId))
      .innerJoin(planets,eq(planets.id,fleetOrders.targetPlanetId)).innerJoin(systems,eq(systems.id,planets.systemId))
      .where(and(eq(fleetOrders.actorId,npc.playerId),inArray(fleetOrders.status,['scheduled','traveling','resolving','arrived'])));
    if(action.kind!=='defend'&&pending.some(p=>p.id===target.planet.id))return {orders:0};
    const pendingOccupationTargets=new Set(pending.filter(p=>p.kind==='attack'&&p.mapRegion==='main'
      &&p.ownerId!==npc.playerId&&p.troops>0).map(p=>p.id));
    const mainOccupationFull=(activeStandard?.count??0)+pendingOccupationTargets.size>=voidRules.maximumOutposts;
    if(action.kind==='expand'&&target.mapRegion==='main'&&mainOccupationFull)return {orders:0};
    const local=(await tx.select().from(fleets).where(and(eq(fleets.ownerId,npc.playerId),eq(fleets.stationedPlanetId,origin.id),eq(fleets.status,'idle')))
      .orderBy(asc(fleets.id))).filter(fleet=>!reservedFleetIds.has(fleet.id));
    const shipRows=local.length?await tx.select().from(fleetShips).where(inArray(fleetShips.fleetId,local.map(f=>f.id))):[];
    if(action.kind==='reinforce'||action.kind==='defend'){
      const [sourceBase]=reinforcementSourceOutpost
        ?await tx.select().from(voidOutposts).where(eq(voidOutposts.id,reinforcementSourceOutpost.id)):[];
      if(!sourceBase)return {orders:0};
      const totals=await outpostShipTotals(tx,sourceBase);
      if(action.kind==='reinforce'&&target.mapRegion!=='voidFortress'&&!COMBAT.some(model=>(totals[model]??0)>=decision.combatCap))return {orders:0};
      const targetLocal=await tx.select({id:fleets.id}).from(fleets).where(and(
        eq(fleets.ownerId,npc.playerId),eq(fleets.stationedPlanetId,target.planet.id),eq(fleets.status,'idle')
      ));
      if(!reinforcementTargetOutpost)return {orders:0};
      // One statement-level snapshot prevents a transfer from landing between
      // separate stationed and in-flight reads and disappearing from both.
      const committedRows=await tx.execute(sql`
        select combined.model,coalesce(sum(combined.count),0)::integer as count
        from (
          select stock.ship_model as model,stock.count as count
          from ${planetGarrisonShips} stock
          where stock.planet_id=${target.planet.id} and stock.ship_model=any(${sql.param([...COMBAT])}::text[])
          union all
          select ships.ship_model as model,ships.count as count
          from ${fleets} fleet
          join ${fleetShips} ships on ships.fleet_id=fleet.id
          where fleet.owner_id=${npc.playerId}
            and fleet.stationed_planet_id=${target.planet.id}
            and fleet.status<>'destroyed'
            and ships.ship_model=any(${sql.param([...COMBAT])}::text[])
          union all
          select ships.ship_model as model,ships.count as count
          from ${fleetOrders} orders
          join ${fleetShips} ships on ships.fleet_id=orders.fleet_id
          where orders.actor_id=${npc.playerId}
            and orders.kind='transfer'
            and orders.target_planet_id=${target.planet.id}
            and orders.status in ('scheduled','traveling','resolving','arrived')
            and ships.ship_model=any(${sql.param([...COMBAT])}::text[])
        ) combined
        group by combined.model
      `) as unknown as Array<{model:string;count:number}>;
      const committedByModel=new Map(committedRows.map(row=>[row.model,row.count]));
      // Allied fortress reinforcements are not limited by the local production cap.
      const targetCombatCap=target.mapRegion==='voidFortress'?Number.POSITIVE_INFINITY:decision.combatCap;
      const remaining=Object.fromEntries(COMBAT.map(model=>[model,
        Math.max(0,targetCombatCap-(committedByModel.get(model)??0))])) as Record<typeof COMBAT[number],number>;
      const movable=local.map(fleet=>({fleet,ships:shipRows.filter(ship=>ship.fleetId===fleet.id
        &&(COMBAT as readonly string[]).includes(ship.shipModel))}))
        .filter(candidate=>candidate.ships.reduce((sum,ship)=>sum+ship.count,0)>=200);
      const balanceCount=action.kind==='defend'||target.mapRegion==='voidFortress'
        ?Math.max(1,Math.floor(Math.max(0,local.length-2)/2))
        :Math.ceil(Math.max(0,local.length-targetLocal.length)/2);
      const selected=[] as typeof local;
      const selectionLimit=Math.min(balanceCount,Math.max(0,local.length-2));
      for(const candidate of movable){
        if(selected.length>=selectionLimit)break;
        if(candidate.ships.some(ship=>ship.count>remaining[ship.shipModel as typeof COMBAT[number]]))continue;
        selected.push(candidate.fleet);
        for(const ship of candidate.ships){
          remaining[ship.shipModel as typeof COMBAT[number]]-=ship.count;
        }
      }
      if(selected.length<1)return {orders:0};
      if(selected.length===1){
        const [fleet]=selected;
        await lockFleetCommand(tx,fleet!.id);
        await createFleetOrderInTransaction(tx,{actorId:npc.playerId,submittedAt:now,
          validateLockedTarget:async locked=>{
            if(isVoidMilitaryQuietTimeForProfile(militaryProfile,now))throw new Error('Void military quiet time');
            const [activeOutpost]=await tx.select({id:voidOutposts.id}).from(voidOutposts).where(and(
              eq(voidOutposts.planetId,locked.id),eq(voidOutposts.npcPlayerId,npc.playerId),isNull(voidOutposts.lostAt)
            ));
            if(locked.ownerId!==npc.playerId||!activeOutpost)throw new Error('Void reinforcement target changed');
          },request:{kind:'transfer',fleetId:fleet!.id,originPlanetId:origin.id,targetPlanetId:target.planet.id,
            idempotencyKey:`void:${action.kind==='defend'?`defend:${action.threatOrderId??'incoming'}`:decision.decisionId}:${fleet!.id}`.slice(0,128)}});
      }else{
        await createFleetDispatchBatchInTransaction(tx,{actorId:npc.playerId,submittedAt:now,syncMode:'independent',
          idempotencyKey:`void:${action.kind==='defend'?`defend:${action.threatOrderId??'incoming'}`:decision.decisionId}:reinforce-batch`.slice(0,128),
          orders:selected.map(fleet=>({kind:'transfer' as const,fleetId:fleet.id,originPlanetId:origin.id,
            targetPlanetId:target.planet.id,
            idempotencyKey:`void:${action.kind==='defend'?`defend:${action.threatOrderId??'incoming'}`:decision.decisionId}:${fleet.id}`.slice(0,128)}))});
      }
      await audit(tx,'decision',decision.outpostId,now,{decisionId:decision.decisionId,profile:decision.profile,
        difficultyTier:decision.difficultyTier,combatCap:decision.combatCap,
        kind:action.kind,targetPlanetId:target.planet.id,orders:selected.length});
      return {orders:selected.length};
    }
    let attackLocal=local;
    let attackShipRows=shipRows;
    let retaliationSourcePlanetIds:string[]=[];
    // Both probes and their later main strikes use the same real
    // main-map and fortress sources, independent of the decision slot origin.
    const fortressCounterattack=target.mapRegion==='voidFortress'
      &&(action.kind==='retaliate'||action.kind==='attackInactive');
    if(fortressCounterattack){
      const threatenedSourcePlanetIds=new Set((await tx.select({planetId:fleetOrders.targetPlanetId}).from(fleetOrders)
        .where(and(ne(fleetOrders.actorId,npc.playerId),eq(fleetOrders.kind,'attack'),
          inArray(fleetOrders.status,['scheduled','resolving'])))).map(order=>order.planetId));
      const activeSources=await tx.select({planetId:voidOutposts.planetId,systemId:planets.systemId,x:systems.x,y:systems.y})
        .from(voidOutposts)
        .innerJoin(planets,eq(planets.id,voidOutposts.planetId))
        .innerJoin(systems,eq(systems.id,planets.systemId))
        .where(and(eq(voidOutposts.npcPlayerId,npc.playerId),
          isNull(voidOutposts.lostAt),eq(planets.ownerId,npc.playerId),inArray(systems.mapRegion,['main','voidFortress'])));
      // Pool available forces across both regions, retaining local defenders
      // and excluding outposts that are already under attack.
      const availableFleetRows=(activeSources.length?await tx.select({fleet:fleets,shipModel:fleetShips.shipModel,count:fleetShips.count})
        .from(fleets).leftJoin(fleetShips,eq(fleetShips.fleetId,fleets.id)).where(and(
          eq(fleets.ownerId,npc.playerId),eq(fleets.status,'idle'),eq(fleets.avoidCombat,false),
          inArray(fleets.stationedPlanetId,activeSources.map(source=>source.planetId))
        )):[]).filter(row=>!reservedFleetIds.has(row.fleet.id));
      const readyFleetIdsByPlanet=new Map<string,Set<string>>();
      const combatByFleet=new Map<string,number>();
      for(const row of availableFleetRows){
        const fleet=row.fleet;
        if(!fleet.stationedPlanetId||fleet.troops<=0)continue;
        if(!readyFleetIdsByPlanet.has(fleet.stationedPlanetId))readyFleetIdsByPlanet.set(fleet.stationedPlanetId,new Set());
        if(row.shipModel&&(COMBAT as readonly string[]).includes(row.shipModel)){
          combatByFleet.set(fleet.id,(combatByFleet.get(fleet.id)??0)+(row.count??0));
        }
      }
      for(const row of availableFleetRows){
        if(row.fleet.stationedPlanetId&&row.fleet.troops>0&&(combatByFleet.get(row.fleet.id)??0)>=200){
          readyFleetIdsByPlanet.get(row.fleet.stationedPlanetId)?.add(row.fleet.id);
        }
      }
      const contribution=(planetId:string)=>{
        const ids=[...(readyFleetIdsByPlanet.get(planetId)??[])];
        return ids.map(id=>combatByFleet.get(id)??0).sort((a,b)=>b-a)
          .slice(0,Math.max(0,ids.length-2)).reduce((sum,count)=>sum+count,0);
      };
      const contributionByPlanet=new Map(activeSources.map(source=>[source.planetId,contribution(source.planetId)]));
      retaliationSourcePlanetIds=activeSources.filter(source=>!threatenedSourcePlanetIds.has(source.planetId)
        // Keep two idle carriers behind at each source. Three ready carriers
        // can contribute one fleet to a multi-source sortie.
        &&(readyFleetIdsByPlanet.get(source.planetId)?.size??0)>=3)
        .sort((left,right)=>(contributionByPlanet.get(right.planetId)??0)-(contributionByPlanet.get(left.planetId)??0)
          ||Number(right.systemId===target.planet.systemId)-Number(left.systemId===target.planet.systemId)
          ||Math.hypot(left.x-target.x,left.y-target.y)-Math.hypot(right.x-target.x,right.y-target.y)
          ||left.planetId.localeCompare(right.planetId))
        .map(source=>source.planetId);
      attackLocal=retaliationSourcePlanetIds.length?await tx.select().from(fleets).where(and(
        eq(fleets.ownerId,npc.playerId),inArray(fleets.stationedPlanetId,retaliationSourcePlanetIds),
        eq(fleets.status,'idle'),eq(fleets.avoidCombat,false)
      )).orderBy(asc(fleets.stationedPlanetId),asc(fleets.id)):[];
      attackLocal=attackLocal.filter(fleet=>!reservedFleetIds.has(fleet.id));
      attackShipRows=attackLocal.length?await tx.select().from(fleetShips)
        .where(inArray(fleetShips.fleetId,attackLocal.map(fleet=>fleet.id))):[];
    }
    const attackShipsByFleet=Map.groupBy(attackShipRows,ship=>ship.fleetId);
    const ready=attackLocal.filter(f=>!f.avoidCombat&&f.troops>0&&(attackShipsByFleet.get(f.id)??[]).filter(row=>
      (COMBAT as readonly string[]).includes(row.shipModel)).reduce((total,row)=>total+row.count,0)>=200);
    const observingPlan=tacticalPlan?.phase==='observing'&&tacticalPlan.targetPlanetId===target.planet.id?tacticalPlan:undefined;
    const isProbe=action.tactic==='probe'&&playerAttack;
    let report:BattleReport|undefined;
    let probeFleetCount=0;
    if(observingPlan){
      if(target.planet.ownerId!==observingPlan.targetOwnerId){
        await finishVoidAmbush(tx,observingPlan,now,'probe-owner-changed');
        return {orders:0,tactic:'abort',holdReason:'probe-owner-changed'};
      }
      const intelligence=await readVoidProbeReport(tx,observingPlan,now);
      if(intelligence.state==='invalid'){
        await finishVoidAmbush(tx,observingPlan,now,intelligence.reason);
        return {orders:0,tactic:'abort',holdReason:intelligence.reason};
      }
      if(observingPlan.observeAfter>now||intelligence.state==='pending'){
        await deferVoidObservation(tx,observingPlan,now);
        return {orders:0,holdReason:'probe-awaiting-report',tactic:'observe'};
      }
      report=intelligence.report;
      probeFleetCount=intelligence.probeFleetCount;
    }
    if(playerAttack&&!isProbe&&!report)return {orders:0,holdReason:'probe-required'};
    // An unoccupied planet is assumed empty, not inspected. A player defense
    // can only be estimated from this operation's own terminal report.
    const retaliationIntel:VoidTargetDefense=report?reportTargetDefense(report):{
      remainingCombatShips:0,remainingGround:0,defensePpm:10_000,fleets:[],defendingFleetCount:0};
    const reportNumbers=report?probeReportNumbers(report,now):undefined;
    let selected=target.mapRegion==='voidFortress'
      ?fortressCounterattack?selectFortressRetaliationFleets({fleets:ready,ships:attackShipRows,
        targetCombatShips:retaliationIntel.remainingCombatShips,targetGround:retaliationIntel.remainingGround,
        maximumFleets:ready.length}):ready.slice(0,Math.max(0,ready.length-2))
      :playerAttack?ready.slice(0,Math.max(0,ready.length-2)):selectVoidAttackFleets(ready);
    const available=selected;
    const occupationCapRaid=target.mapRegion==='main'&&mainOccupationFull;
    let retaliationLoadouts:Map<string,Record<string,number>>|undefined;
    let assessment:VoidSortieAssessment|undefined;
    let chosenWeights:{fighterMk2:number;bomberMk2:number;interceptorMk2:number}|undefined;
    let estimatedFleetLimit:number|undefined;
    if(isProbe){
      // Probe strength depends only on our own ready force. It does not require
      // pre-knowledge of defenders or a pre-assessed winning main army.
      const probeCount=Math.min(voidProbeRules.maximumFleets,
        Math.max(voidProbeRules.minimumFleets,Math.floor(available.length/voidProbeRules.ownForceDivisor)));
      if(available.length<probeCount*2)return {orders:0,holdReason:'insufficient-probe-fleets'};
      selected=[...available].sort((left,right)=>
        Math.abs(combatCount(Object.fromEntries((attackShipsByFleet.get(left.id)??[]).map(row=>[row.shipModel,row.count])))
          -VOID_PROBE_COMBAT_SHIPS_PER_FLEET)
        -Math.abs(combatCount(Object.fromEntries((attackShipsByFleet.get(right.id)??[]).map(row=>[row.shipModel,row.count])))
          -VOID_PROBE_COMBAT_SHIPS_PER_FLEET)
        ||left.id.localeCompare(right.id)).slice(0,probeCount);
      if(selected.length<voidProbeRules.minimumFleets)return {orders:0,holdReason:'insufficient-probe-fleets'};
      retaliationLoadouts=new Map(selected.map(fleet=>[fleet.id,limitVoidCombatLoadout(
        Object.fromEntries((attackShipsByFleet.get(fleet.id)??[]).map(row=>[row.shipModel,row.count])),
        VOID_PROBE_COMBAT_SHIPS_PER_FLEET)]));
    }else{
      const minimumStrikeFleets=2;
      if(available.length<minimumStrikeFleets){
        if(observingPlan)await finishVoidAmbush(tx,observingPlan,now,'probe-main-force-unavailable');
        return {orders:0,holdReason:'probe-main-force-unavailable',...(observingPlan?{tactic:'abort' as const}:{})};
      }
      const plan=fortressCounterattack||report?voidFortressRetaliationPlan({
        remainingCombatShips:retaliationIntel.remainingCombatShips,remainingGround:retaliationIntel.remainingGround,
        defenderDefensePpm:retaliationIntel.defensePpm}):undefined;
      estimatedFleetLimit=plan?.maximumFleets;
      const originIds=[...new Set(available.flatMap(fleet=>fleet.stationedPlanetId?[fleet.stationedPlanetId]:[]))];
      const stock=plan&&originIds.length?await tx.select({planetId:planetGarrisonShips.planetId,
        shipModel:planetGarrisonShips.shipModel,count:planetGarrisonShips.count}).from(planetGarrisonShips)
        .where(and(inArray(planetGarrisonShips.planetId,originIds),inArray(planetGarrisonShips.shipModel,[...COMBAT]))):[];
      const compositions=plan?[plan.compositionWeights,
        ...(plan.bomberFocused?[{fighterMk2:34,bomberMk2:33,interceptorMk2:33}]:[])]:[undefined];
      for(const weights of compositions){
        const plannedLoadouts=weights?buildFortressRetaliationLoadouts({fleets:available,ships:attackShipRows,
          stock,compositionWeights:weights}):undefined;
        const lightLimit=report?Math.min(VOID_PROBE_COMBAT_SHIPS_PER_FLEET*1.5,Math.max(200,
          Math.ceil(combatCount(report.attackerBefore)/Math.max(1,probeFleetCount)*1.5))):undefined;
        const lightLoadouts=lightLimit===undefined?undefined:new Map(available.map(fleet=>[
          fleet.id,limitVoidCombatLoadout(plannedLoadouts?.get(fleet.id)
            ??Object.fromEntries((attackShipsByFleet.get(fleet.id)??[]).map(row=>[row.shipModel,row.count])),
            lightLimit,true)
        ]));
        // Compare a lightly loaded wave with normal loading. Neither the probe
        // multiplier nor its aircraft load is a hard follow-up ceiling.
        const loadingOptions=lightLoadouts?[lightLoadouts,plannedLoadouts]:[plannedLoadouts];
        for(const loadouts of loadingOptions){
          let count=Math.min(available.length,minimumStrikeFleets);
          while(true){
            const wave=available.slice(0,count);
            const attackers=wave.map(fleet=>voidCarrierBattleFleet(fleet,loadouts?.get(fleet.id)
              ??Object.fromEntries((attackShipsByFleet.get(fleet.id)??[]).map(row=>[row.shipModel,row.count]))));
            // Larger prefixes only add aircraft. Once an option exceeds a
            // known worthwhile wave it cannot improve the selection objective.
            if(assessment?.viable&&attackers.reduce((sum,fleet)=>sum+combatCount(fleet.ships),0)
              >assessment.combatShips)break;
            const evaluated=assessVoidSortie(attackers,
              wave.reduce((total,fleet)=>total+fleet.troops,0),retaliationIntel,occupationCapRaid);
            if(evaluated.viable){
              // Stop growing once this loading option is worthwhile. Choose
              // among viable options by deployed aircraft, then expected loss.
              if(!assessment?.viable||evaluated.combatShips<assessment.combatShips
                ||(evaluated.combatShips===assessment.combatShips
                  &&evaluated.expectedCombatLossValue<assessment.expectedCombatLossValue)){
                assessment=evaluated;selected=wave;retaliationLoadouts=loadouts;chosenWeights=weights;
              }
              break;
            }
            if(!assessment?.viable)assessment=evaluated;
            if(count>=available.length)break;
            count=Math.min(available.length,Math.max(count+1,Math.ceil(count*1.5)));
          }
        }
      }
      if(!assessment?.viable){
        if(observingPlan)await finishVoidAmbush(tx,observingPlan,now,'probe-report-main-force-insufficient');
        return {orders:0,holdReason:report?'probe-report-main-force-insufficient':assessment?.reason??'insufficient-force',
          assessment,...(observingPlan?{tactic:'abort' as const}:{})};
      }
    }
    const tactic=isProbe?'probe' as const:observingPlan?'strike' as const:undefined;
    // A siege carries no landing army. The normal dispatch loadout path leaves
    // unselected troops at the source rather than sacrificing them on arrival.
    const raidOnly=isProbe||occupationCapRaid||assessment?.raidOnly===true;
    const selectedOriginIds=[...new Set(selected.flatMap(fleet=>fleet.stationedPlanetId?[fleet.stationedPlanetId]:[]))];
    const selectedSourceRegions=await tx.select({mapRegion:systems.mapRegion}).from(planets)
      .innerJoin(systems,eq(systems.id,planets.systemId)).where(inArray(planets.id,selectedOriginIds));
    const economies=await tx.select().from(planetEconomies).where(inArray(planetEconomies.planetId,selectedOriginIds));
    const economyVersionByPlanetId=new Map(economies.map(economy=>[economy.planetId,economy.stateVersion]));
    const orderRequest=(fleet:typeof selected[number])=>{
      const originPlanetId=fleet.stationedPlanetId!;
      const ships=retaliationLoadouts?.get(fleet.id)
        ??Object.fromEntries((attackShipsByFleet.get(fleet.id)??[]).map(row=>[row.shipModel,row.count]));
      return {kind:'attack' as const,fleetId:fleet.id,originPlanetId,targetPlanetId:target.planet.id,
        idempotencyKey:`void:${decision.decisionId}:${fleet.id}`.slice(0,128),
        expectedLoadoutStateVersion:economyVersionByPlanetId.get(originPlanetId)??0,
        composition:{ships,troops:raidOnly?0:fleet.troops,
          cargo:{metal:fleet.cargoMetal,gas:fleet.cargoGas,crystal:fleet.cargoCrystal}}};
    };
    let dispatched:Awaited<ReturnType<typeof createFleetDispatchBatchInTransaction>>;
    try{
      dispatched=await createFleetDispatchBatchInTransaction(tx,{actorId:npc.playerId,submittedAt:now,
        syncMode:'slowest',idempotencyKey:`void:${decision.decisionId}:retaliate-batch`.slice(0,128),
        validateLockedTarget:async locked=>{
          if(isVoidMilitaryQuietTimeForProfile(militaryProfile,now))throw new Error('Void military quiet time');
          if(locked.ownerId)await tx.select().from(playerActivity).where(eq(playerActivity.playerId,locked.ownerId)).for('update');
          const reserved=await tx.select({id:planetBirthSlots.planetId}).from(planetBirthSlots).where(eq(planetBirthSlots.planetId,locked.id));
          if(reserved.length||locked.ownerId!==target.planet.ownerId)return false;
          if(selectedOriginIds.length>1&&action.kind==='retaliate'){
            const [lostOutpost]=await tx.select().from(voidOutposts).where(and(eq(voidOutposts.planetId,locked.id),
              eq(voidOutposts.npcPlayerId,npc.playerId),eq(voidOutposts.profile,'fortress'),sql`${voidOutposts.lostAt} is not null`));
            if(!hasVoidRetaliationClaim(lostOutpost,now))return false;
          }
          if(!await eligibleTarget(tx,locked,now))return false;
          // Recheck permissions and report age, never read current enemy force.
          if(locked.ownerId!==null&&!isProbe&&!report)return false;
          if(report&&(locked.ownerId!==observingPlan!.targetOwnerId
            ||Date.now()-Date.parse(report.createdAt)>voidProbeRules.reportMaxAgeMs))return false;
          return true;
        },orders:selected.map(orderRequest)});
    }catch(error){
      if(error instanceof FleetCommandError&&error.code==='BATCH_TARGET_REJECTED')return {orders:0,holdReason:'probe-target-changed'};
      throw error;
    }
    if(isProbe){
      const arrivalAt=Math.max(...dispatched.orders.map(order=>Date.parse(order.dueAt)));
      const state={npcPlayerId:npc.playerId,targetPlanetId:target.planet.id,targetOwnerId:target.planet.ownerId!,
        phase:'observing',baselineCombatShips:0,baselineFleetCount:0,
        baitOrderIds:dispatched.orders.map(order=>order.id),reservedFleetIds:[],
        observeAfter:new Date(arrivalAt+voidProbeRules.reportPollMs),
        expiresAt:new Date(arrivalAt+voidProbeRules.reportWindowMs),cooldownUntil:now,
        lastOutcome:'probe-dispatched',updatedAt:now};
      await tx.insert(voidTacticalPlans).values(state).onConflictDoUpdate({target:voidTacticalPlans.npcPlayerId,set:state});
    }else if(observingPlan)await finishVoidAmbush(tx,observingPlan,now,'probe-report-main-strike-dispatched');
    await audit(tx,'decision',decision.outpostId,now,{decisionId:decision.decisionId,profile:decision.profile,
      difficultyTier:decision.difficultyTier,combatCap:decision.combatCap,kind:action.kind,
      targetPlanetId:target.planet.id,orders:selected.length,raidOnly,tactic:tactic??null,
      intelligenceSource:report?'probe-battle-report':isProbe?'unknown-until-probe':'unoccupied-assumption',
      ...(report?{reportId:report.id,...reportNumbers}:{}),retaliationAssessment:assessment??null,
      sourcePlanets:selectedOriginIds.length,retaliationFleetLimit:estimatedFleetLimit??null,
      mainMapSourcePlanets:selectedSourceRegions.filter(source=>source.mapRegion==='main').length,
      fortressSourcePlanets:selectedSourceRegions.filter(source=>source.mapRegion==='voidFortress').length,
      landingTroops:raidOnly?0:selected.reduce((total,fleet)=>total+fleet.troops,0),
      retaliationLoadoutFocus:chosenWeights?.bomberMk2===70?'bombers':'balanced'});
    return {orders:selected.length,...(assessment?{assessment}:{}),...(tactic?{tactic}:{})};
  });
}
