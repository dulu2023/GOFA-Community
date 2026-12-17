import type {Fleet,GalaxyMapSnapshot,PlanetOverview,SectorSnapshot,OwnFleetMovement,ScanMissionLiveItem} from "@gofa/contracts";
import {speciesPlanetAffinity,type PlayerSpecies} from "@gofa/content/planet-base-rules";
import {formatRemainingDuration} from "../../features/fleet-movement/movement-time.js";
import {battleWindowAt,fleetHangarLoad,fleetTonnageLoad} from "@gofa/domain";
import type {PreviewPlanet} from "./legacy-system-planets.js";
import type {StarListRow} from "./LegacyStarListRows.js";
import type {FleetListRow} from "./LegacyFleetListRows.js";
import type {StarMapSystem} from "./LegacyStarMap.js";
import {projectLiveInventory} from "../../features/planet/live-economy.js";
import {carrierLevelLabel,carrierThumbnail} from "./carrier-presentation.js";
import {Delaunay} from "d3-delaunay";

const appearances={oceanic:["海洋星球","ocean"],rocky:["岩石星球","rocky"],icy:["冰原星球","ice"],jungle:["丛林星球","forest"],volcanic:["火山星球","volcanic"],desert:["沙漠星球","desert"],citadel:["堡垒星球","barren"]} as const;
const citadelAppearances={blue:['蓝色堡垒','citadel-blue'],yellow:['黄色堡垒','citadel-yellow'],red:['红色堡垒','citadel-red']} as const;
export function planetAppearance(planet:SectorSnapshot['systems'][number]['planets'][number]){
 return planet.planetType==='citadel'&&planet.citadelType?citadelAppearances[planet.citadelType]:appearances[planet.planetType];
}
export const carrierName=(fleet:Fleet)=>fleet.name??({carrierMk1:"航母 MK I",carrierMk2:"航母 MK II",carrierMk3:"航母 MK III",carrierVoid:"VOID 航母"})[fleet.carrierModel];
export function livePlanets(sector:SectorSnapshot,viewerId:string,commanderName:string,fleets:readonly Fleet[],viewerSpecies:PlayerSpecies):PreviewPlanet[]{
 const fleetCountByPlanet=new Map<string,number>();
 for(const fleet of fleets){
  if(fleet.ownerId!==viewerId||fleet.status==="destroyed"||fleet.stationedPlanetId===null)continue;
  const planetId=fleet.stationedPlanetId;
  fleetCountByPlanet.set(planetId,(fleetCountByPlanet.get(planetId)??0)+1);
 }
 return sector.systems.flatMap(system=>system.planets.map(planet=>({id:planet.id,name:planet.name,systemName:system.name,kind:planetAppearance(planet)[0],image:planetAppearance(planet)[1],owner:planet.ownerId===viewerId?commanderName:planet.ownerId?"归属资料读取中":"",own:planet.ownerId===viewerId,slots:planet.slots,abundance:[planet.abundance.metal,planet.abundance.gas,planet.abundance.crystal] as const,fleets:fleetCountByPlanet.get(planet.id)??0,liveStats:{speciesBonus:(speciesPlanetAffinity(planet.planetType,viewerSpecies).bonusPpm-10_000)/10_000,efficiency:planet.efficiency,headquartersLevel:null,alliedFleets:null}})));
}
const compact=new Intl.NumberFormat("en-US",{notation:"compact",maximumFractionDigits:1});
export function liveStarRows(planets:readonly PreviewPlanet[],overview:PlanetOverview,now=Date.now()):StarListRow[]{
 const byId=new Map(overview.planets.map(row=>[row.planet.id,row]));
 const order=new Map(overview.planets.map((row,index)=>[row.planet.id,index]));
 const acquired=planets.filter(p=>p.own).sort((a,b)=>(order.get(a.id)??Infinity)-(order.get(b.id)??Infinity));
 const systemKey=(p:PreviewPlanet)=>byId.get(p.id)?.planet.systemId??p.systemName;
 const groups=new Map<string,PreviewPlanet[]>();
 for(const planet of acquired){const key=systemKey(planet);if(!groups.has(key))groups.set(key,[]);groups.get(key)!.push(planet);}
 const ordinal=(p:PreviewPlanet)=>{const suffix=/(\d+)$/.exec(p.name);return suffix?Number(suffix[1]):null;};
 return [...groups.values()].flatMap(group=>group.sort((a,b)=>{const x=ordinal(a),y=ordinal(b);return x===y?0:x===null?1:y===null?-1:x-y;})).map(planet=>{
  const entry=byId.get(planet.id);
  const inventory=entry?.economy?projectLiveInventory(entry.economy,now):null;
  // Work state comes from the private overview; missing or idle stays blank.
  const ready=entry?.workStatus==="readyToClaim";
  const work=ready?"工作等候验收":entry?.workStatus==="inProgress"?"工作进行中":null;
  const full=(["metal","gas","crystal"] as const).map(key=>!!inventory&&!!entry?.economy&&inventory[key]>=entry.economy.capacity[key]);
  return {planet,inventory:(["metal","gas","crystal"] as const).map(key=>inventory?compact.format(inventory[key]):"—") as [string,string,string],full,units:[entry?.ships===undefined?"—":compact.format(entry.ships),entry?.troops===undefined?"—":compact.format(entry.troops),entry?.spyDrones===undefined?"—":compact.format(entry.spyDrones)],work,ready};
 });
}
export function liveFleetRows(fleets:readonly Fleet[],planets:readonly PreviewPlanet[],movements:readonly OwnFleetMovement[]=[],now=Date.now(),missions:readonly ScanMissionLiveItem[]=[]):FleetListRow[]{
 const byId=new Map(planets.map(p=>[p.id,p]));
 const moveByFleet=new Map<string,OwnFleetMovement>();
 for(const movement of movements)if(!moveByFleet.has(movement.fleetId))moveByFleet.set(movement.fleetId,movement);
 const execByFleet=new Map<string,ScanMissionLiveItem>();
 for(const mission of missions)if(mission.status==='executing'&&mission.fleetId&&!execByFleet.has(mission.fleetId))execByFleet.set(mission.fleetId,mission);
 return fleets.filter(f=>f.status!=="destroyed").map(f=>{
  const movement=moveByFleet.get(f.id);
  const mission=f.status==='traveling'?execByFleet.get(f.id):undefined;
  const planet=byId.get(movement?.targetPlanetId??mission?.planetId??f.stationedPlanetId??"");
  const remaining=mission?.completesAt?Date.parse(mission.completesAt)-now:null;
const movementRemaining=movement?Date.parse(movement.dueAt)-now:null;
return {id:f.id,now,combatAt:movement?.kind==='attack'?(movement.combatAt??new Date(battleWindowAt(Date.parse(movement.dueAt))).toISOString()):undefined,name:carrierName(f),level:carrierLevelLabel(f.carrierModel,f.carrierLevel),target:mission?'正在执行任务':planet?.name??(movement?"航行中":f.status==="docked"?"母舰安全港":"位置资料未获取"),eta:remaining!==null?(remaining>0?formatRemainingDuration(remaining):'等待结算'):movementRemaining!==null?(movementRemaining>0?formatRemainingDuration(movementRemaining):'等待结算'):"",planet:planet?.image??"",planetId:planet?.id,power:fleetHangarLoad(f.ships),powerMax:f.capacity,cargo:fleetTonnageLoad(f),cargoMax:f.cargoCapacity,moving:f.status==="traveling"||!!movement,avoiding:f.avoidCombat,stone:f.carrierGodstoneType,vesselImage:carrierThumbnail(f.carrierModel)};
 });
}
// Build scan-picker rows once instead of rebuilding all indexes for each visible fleet.
// Keep caller ID order and fall back to undefined for candidates missing from the roster.
export function scanPickerFleetRows(ids:readonly string[], roster:ReadonlyMap<string,Fleet>, avoidance:ReadonlyMap<string,boolean>, planets:readonly PreviewPlanet[], now:number, missions:readonly ScanMissionLiveItem[]){
 const visible=ids.flatMap(id=>{
  const fleet=roster.get(id);
  if(!fleet)return [];
  return [avoidance.has(fleet.id)?{...fleet,avoidCombat:avoidance.get(fleet.id)}:fleet];
 });
 return new Map(liveFleetRows(visible,planets,[],now,missions).map(row=>[row.id,row]));
}
function typicalNearestSpacing(points:readonly {x:number;y:number}[]):number|null{
 if(points.length<2)return null;
 const delaunay=Delaunay.from(points,point=>point.x,point=>point.y);
 const distances=points.flatMap((point,index)=>{
  const nearest=Math.min(...[...delaunay.neighbors(index)]
   .map(neighbor=>Math.hypot(point.x-points[neighbor]!.x,point.y-points[neighbor]!.y))
   .filter(distance=>distance>1e-6));
  return Number.isFinite(nearest)?[nearest]:[];
 }).sort((a,b)=>a-b);
 return distances.length?distances[Math.floor((distances.length-1)/2)]!:null;
}
export function liveMapSystems(sector:SectorSnapshot,map:GalaxyMapSnapshot,ownerLabels:ReadonlyMap<string,string>=new Map()):StarMapSystem[]{
 const byId=new Map(map.systems.map(s=>[s.systemId,s]));
 const mapRegion=(system:SectorSnapshot['systems'][number])=>system.mapRegion??byId.get(system.id)?.mapRegion??"main";
 const mainSystems=sector.systems.filter(system=>mapRegion(system)==="main");
 const fortressSystems=sector.systems.filter(system=>mapRegion(system)==="voidFortress");
 const positions=new Map<string,{x:number;y:number}>();
 if(mainSystems.length){
  const minX=Math.min(...mainSystems.map(s=>s.x)),maxX=Math.max(...mainSystems.map(s=>s.x));
  const minY=Math.min(...mainSystems.map(s=>s.y)),maxY=Math.max(...mainSystems.map(s=>s.y));
  const scale=Math.min(1500/Math.max(1,maxX-minX),900/Math.max(1,maxY-minY));
  // Main geography retains its existing angles, distance ratios and exact
  // projection even when independently rendered map regions are appended.
  const centerX=(minX+maxX)/2,centerY=(minY+maxY)/2;
  for(const system of mainSystems)positions.set(system.id,{x:900+(system.x-centerX)*scale,y:600+(system.y-centerY)*scale});
 }
 if(fortressSystems.length){
  const minX=Math.min(...fortressSystems.map(s=>s.x)),maxX=Math.max(...fortressSystems.map(s=>s.x));
  const minY=Math.min(...fortressSystems.map(s=>s.y)),maxY=Math.max(...fortressSystems.map(s=>s.y));
  const centerX=(minX+maxX)/2,centerY=(minY+maxY)/2;
  const sourceSpacing=typicalNearestSpacing(fortressSystems)??1;
  const mainSpacing=typicalNearestSpacing(mainSystems.map(system=>positions.get(system.id)!));
  // Keep the detached cluster's Voronoi cells at the same density as normal
  // systems. The cap prevents a tiny/sparse fixture from inflating the remote
  // region back into the oversized island that this projection avoids.
  const targetSpacing=Math.min(32,mainSpacing??26);
  const scale=targetSpacing/sourceSpacing;
  for(const system of fortressSystems)positions.set(system.id,{
   x:230+(system.x-centerX)*scale,
   y:180+(system.y-centerY)*scale
  });
 }
 return sector.systems.flatMap(system=>{
  const intelligence=byId.get(system.id); if(!intelligence)return [];
  // UI territory belongs to a single player with a strict majority of all
  // planets. Do not aggregate different members of an alliance into one owner.
  const counts=new Map<string,number>();
  for(const planet of system.planets)if(planet.ownerId)counts.set(planet.ownerId,(counts.get(planet.ownerId)??0)+1);
  const majority=[...counts].find(([,count])=>count>system.planets.length/2)?.[0]??null;
  const ownerId=majority;
  // A player's strict majority also establishes their alliance's majority.
  // Use the authoritative alliance ID only after that ownership check.
  const allianceId=ownerId?intelligence.controllerAllianceId:null;
  const affiliation=ownerId===map.viewer.playerId?"self":ownerId?(intelligence.controlAffinity??"neutral"):"neutral";
  return [{id:system.id,name:system.name,mapRegion:mapRegion(system),x:positions.get(system.id)!.x,y:positions.get(system.id)!.y,affiliation,ownerId,allianceId,owner:ownerId?ownerLabels.get(ownerId)??"":"",voidPresence:intelligence.voidPresence,activity:intelligence.markers.attack||intelligence.markers.defend?1:0,planets:intelligence.planetCount,empty:intelligence.colonization.emptyPlanets,citadels:intelligence.colonization.citadelPlanets,colonization:intelligence.colonization,metal:intelligence.ownAssets.inventory.metal,gas:intelligence.ownAssets.inventory.gas,crystal:intelligence.ownAssets.inventory.crystal,ships:intelligence.ownAssets.ships,troops:intelligence.ownAssets.marines,drones:intelligence.ownAssets.spyDrones}];
 });
}
// Map assets contain depot ships only; the roster contains loaded ships,
// including ships currently in transit. Never borrow another viewer's snapshot.
export function commanderShipCount(map:GalaxyMapSnapshot|null|undefined,fleets:readonly Pick<Fleet,"ownerId"|"status"|"ships">[],viewerId:string):number|null {
 if(!map||map.viewer.playerId!==viewerId)return null;
 return map.systems.reduce((sum,s)=>sum+s.ownAssets.ships,0)+fleets.filter(f=>f.ownerId===viewerId&&f.status!=="destroyed").reduce((sum,f)=>sum+Object.values(f.ships).reduce((n,count)=>n+count,0),0);
}
