import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {SHORT_STAR_NAMES,sectorConfig} from '@gofa/content';
import {createRandom,generateSectorStaticFields} from '@gofa/domain';
import {stableJson} from '@gofa/contracts';
import {asc,eq,sql} from 'drizzle-orm';
import {createDatabase,type Database} from './db.js';
import {systems,planets,sectorMetadata,planetEconomies} from './schema.js';
import {calculateStoredPlanetCapacity,calculateStoredPlanetRates,configuredPlanetEconomyRuleVersion,STARTING_PLANET_RESOURCE_AMOUNT} from './planet-economy.js';

export const FILLED_GALAXY_VERSION='live-galaxy-720-filled-circle-v1';
export const FILLED_SYSTEM_COUNT=720;
const SOURCE_VERSION='live-galaxy-360-circular-v1';
const RADIUS=3150;
type Point={x:number;y:number};
const squared=(a:Point,b:Point)=>(a.x-b.x)**2+(a.y-b.y)**2;

/** Fill largest holes throughout the disk, not just its circumference. */
export function fillCircularPositions(seed:string,existing:readonly Point[],count:number):Point[]{
 const random=createRandom(seed+':filled-circle-v1');
 const candidates:Point[]=[];
 for(let y=-RADIUS;y<=RADIUS;y+=55)for(let x=-RADIUS;x<=RADIUS;x+=55){
  const p={x:Math.round(x+(random.next()-.5)*30),y:Math.round(y+(random.next()-.5)*30)};
  if(Math.hypot(p.x,p.y)<=RADIUS)candidates.push(p);
 }
 const distances=candidates.map(p=>Math.min(...existing.map(other=>squared(p,other))));
 const added:Point[]=[];
 for(let i=0;i<count;i++){
  let best=0;
  for(let j=1;j<distances.length;j++)if(distances[j]!>distances[best]!)best=j;
  if(distances[best]!<130**2)throw new Error('FILL_SPACING_EXHAUSTED');
  const p=candidates[best]!;added.push(p);
  for(let j=0;j<candidates.length;j++)distances[j]=Math.min(distances[j]!,squared(candidates[j]!,p));
 }
 return added;
}

/** Independent coverage samples and actual reachability, not merely nearest-neighbour distances. */
export function circularCoverage(points:readonly Point[]){
 let maximumHole=0;
 const sample=(p:Point)=>{maximumHole=Math.max(maximumHole,Math.sqrt(Math.min(...points.map(other=>squared(p,other)))));};
 for(let y=-RADIUS;y<=RADIUS;y+=100)for(let x=-RADIUS;x<=RADIUS;x+=100)if(Math.hypot(x,y)<=RADIUS)sample({x,y});
 for(let deg=0;deg<360;deg+=2)sample({x:RADIUS*Math.cos(deg*Math.PI/180),y:RADIUS*Math.sin(deg*Math.PI/180)});
 const seen=new Set<number>();let components=0;
 for(let i=0;i<points.length;i++){
  if(seen.has(i))continue;
  components++;seen.add(i);const queue=[i];
  for(let q=0;q<queue.length;q++)for(let j=0;j<points.length;j++)if(!seen.has(j)&&squared(points[queue[q]!]!,points[j]!)<=350**2){seen.add(j);queue.push(j);}
 }
 return {maximumHole:Math.round(maximumHole),components,connectionDistance:350};
}

export function nextSystemNames(existing:readonly string[],count:number){
 const used=new Set(existing.map(n=>n.toLowerCase())),names:string[]=[];
 // After the real-name catalogue is exhausted, use short alphabetic sector
 // suffixes. These are explicit playtest names, not claimed original lore.
 for(const suffix of ['',...'BCDEFGHIJKLMNOPQRSTUVWXYZ'])for(const base of SHORT_STAR_NAMES){
  const name=base+suffix;
  if(name.length>8||used.has(name.toLowerCase()))continue;
  used.add(name.toLowerCase());names.push(name);
  if(names.length===count)return names;
 }
 throw new Error('SYSTEM_NAME_CATALOG_EXHAUSTED');
}

export async function fillCircularGalaxy(db:Database,options:{apply?:boolean;expectedPlanHash?:string}={}){
 return db.orm.transaction(async tx=>{
  await tx.execute(sql`set local lock_timeout = '5s'`);
  if(options.apply)await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gofa:playtest-registration-placement'))`);
  const query=tx.select().from(sectorMetadata).where(eq(sectorMetadata.id,'active'));
  const [metadata]=options.apply?await query.for('update'):await query;
  if(!metadata)throw new Error('SECTOR_NOT_READY');
  const previousSystems=await tx.select().from(systems).orderBy(asc(systems.id));
  if(metadata.contentVersion===FILLED_GALAXY_VERSION){
   if(previousSystems.length!==FILLED_SYSTEM_COUNT)throw new Error('FILLED_WORLD_COUNT_MISMATCH');
   return {status:'already-applied' as const,totalSystems:previousSystems.length};
  }
  if(metadata.contentVersion!==SOURCE_VERSION||previousSystems.length!==360||previousSystems.some(s=>s.id.startsWith('expansion-v3-')))throw new Error('FILL_REQUIRES_INTACT_360_WORLD');
  const oldPlanets=await tx.select().from(planets).orderBy(asc(planets.id));
  const count=FILLED_SYSTEM_COUNT-previousSystems.length;
  const names=nextSystemNames(previousSystems.map(s=>s.name),count);
  const positions=fillCircularPositions(metadata.seed,previousSystems,count);
  const coverage=circularCoverage([...previousSystems,...positions]);
  if(coverage.maximumHole>280||coverage.components!==1)throw new Error('FILL_COVERAGE_FAILED:'+JSON.stringify(coverage));
  const generated=generateSectorStaticFields({...sectorConfig,seed:metadata.seed+':filled-circle-v1',contentVersion:FILLED_GALAXY_VERSION,publicSystemCount:count,publicSystemNames:names,publicPlanetCountWeights:[0,0,0,1,1,1,1,1],citadels:{red:0,blue:0,yellow:0}}).systems.filter(s=>s.kind==='public');
  const addedSystems=generated.map((s,i)=>({id:`expansion-v3-${String(i+1).padStart(3,'0')}`,name:s.name,kind:'public',...positions[i]!}));
  const addedPlanets:Array<typeof planets.$inferInsert>=generated.flatMap((s,i)=>s.planets.map((p,j)=>({id:`${addedSystems[i]!.id}-planet-${j+1}`,systemId:addedSystems[i]!.id,name:`${s.name}${j+1}`,ownerId:null,ownerAcquiredAt:null,planetType:p.planetType,speciesBonusSpecies:p.speciesBonus.species,speciesBonusValue:p.speciesBonus.value,slots:p.slots,efficiency:p.efficiency,abundanceMetal:p.abundance.metal,abundanceGas:p.abundance.gas,abundanceCrystal:p.abundance.crystal,citadelType:null})));
  const totalPlanets=oldPlanets.length+addedPlanets.length;
  const addedCitadels=Math.round(totalPlanets/8)-oldPlanets.filter(p=>p.citadelType!==null).length;
  if(addedCitadels<0||addedCitadels>count)throw new Error('FILL_CITADEL_RATIO_INVALID');
  for(let i=0;i<addedCitadels;i++){
   const system=addedSystems[Math.floor(i*count/addedCitadels)]!;
   const p=addedPlanets.find(p=>p.systemId===system.id)!;
   p.planetType='citadel';p.citadelType=(['red','blue','yellow'] as const)[i%3]!;p.speciesBonusSpecies='all';p.speciesBonusValue=.1;
  }
  const economyRuleVersion=configuredPlanetEconomyRuleVersion();
  const planHash=createHash('sha256').update(stableJson({metadata,previousSystems,staticPlanets:oldPlanets.map(({ownerId:_o,ownerAcquiredAt:_a,...p})=>p),addedSystems,addedPlanets,economyRuleVersion})).digest('hex');
  if(options.apply){
   if(options.expectedPlanHash!==planHash)throw new Error('PLAN_CHANGED');
   await tx.insert(systems).values(addedSystems);
   await tx.insert(planets).values(addedPlanets);
   const capacity=calculateStoredPlanetCapacity([],{},1_000_000,economyRuleVersion),now=new Date();
   await tx.insert(planetEconomies).values(addedPlanets.map(p=>{
    const rates=calculateStoredPlanetRates({planet:p as typeof planets.$inferSelect,ownerSpecies:null,structures:[],ruleVersion:economyRuleVersion});
    return {planetId:p.id,ownerId:null,economyRuleVersion,inventoryMetal:STARTING_PLANET_RESOURCE_AMOUNT,inventoryGas:STARTING_PLANET_RESOURCE_AMOUNT,inventoryCrystal:STARTING_PLANET_RESOURCE_AMOUNT,capacityMetal:capacity.metal,capacityGas:capacity.gas,capacityCrystal:capacity.crystal,perHourMetal:rates.metal,perHourGas:rates.gas,perHourCrystal:rates.crystal,lastAccruedAt:now};
   }));
   await tx.update(sectorMetadata).set({contentVersion:FILLED_GALAXY_VERSION}).where(eq(sectorMetadata.id,'active'));
  }
  return {status:options.apply?'applied' as const:'planned' as const,planHash,totalSystems:FILLED_SYSTEM_COUNT,totalPlanets,addedCitadels,coverage,previousSystems,addedSystems,addedPlanets};
 },{isolationLevel:'repeatable read'});
}

async function main(){
 const [mode,arg]=process.argv.slice(2);
 if(mode!=='--dry-run'&&mode!=='--apply')throw new Error('Usage: --dry-run [svg-path] | --apply <plan-hash>');
 if(mode==='--apply'&&!/^[a-f0-9]{64}$/.test(arg??''))throw new Error('Reviewed hash required');
 const db=createDatabase(process.env.DATABASE_URL!);
 try{
  const result=await fillCircularGalaxy(db,{apply:mode==='--apply',expectedPlanHash:mode==='--apply'?arg:undefined});
  if(result.status!=='already-applied'){
   if(mode==='--dry-run'&&arg){
    const dots=(points:Point[],color:string)=>points.map(p=>`<circle cx="${400+p.x/9}" cy="${400+p.y/9}" r="2.3" fill="${color}"/>`).join('');
    await writeFile(arg,`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><rect width="800" height="800" fill="#071321"/>${dots(result.previousSystems,'#8abfe0')}${dots(result.addedSystems,'#ffc24b')}<text x="20" y="30" fill="white">Existing: blue / Infill: gold / 720 systems</text></svg>`);
   }
   console.log(JSON.stringify({...result,previousSystems:result.previousSystems.length,addedSystems:result.addedSystems.length,addedPlanets:result.addedPlanets.length},null,2));
  }else console.log(JSON.stringify(result));
 }finally{await db.close();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e);process.exitCode=1;});
