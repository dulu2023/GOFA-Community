import type {PlanetBaseSnapshot} from "@gofa/contracts";
import {originalBuildingOrder} from "./original-building-order.js";
import {structureFunctionLabel,type PreviewState,type PreviewJob} from "./planet-building-state.js";

const active=(status:string):status is NonNullable<PreviewJob["status"]>=>["scheduled","resolving","readyToClaim"].includes(status);
export function liveBuildingState(
 snapshot:PlanetBaseSnapshot,
 viewerId:string,
 credits:number,
 now:()=>number,
 pending=false,
 error:string|null=null,
 isPending:(operationKey:string)=>boolean=()=>false
):PreviewState{
 const jobs:PreviewJob[]=[];
 for(const job of snapshot.jobs)if(active(job.status))jobs.push({id:job.id,buildingId:job.structureId,kind:job.kind,label:{build:"建造中",upgrade:"升级中",remove:"拆除中"}[job.kind],quantity:1,paidCost:job.paidCost,startedAt:Date.parse(job.submittedAt),endsAt:Date.parse(job.completesAt),targetLevel:job.targetLevel,refund:job.refund,status:job.status});
 for(const job of snapshot.functionJobs)if(active(job.status))jobs.push({id:job.id,buildingId:job.structureId,kind:"function",label:structureFunctionLabel(job.itemKey),itemKey:job.itemKey,quantity:job.quantity,paidCost:job.paidCost,startedAt:Date.parse(job.submittedAt),endsAt:Date.parse(job.completesAt),status:job.status});
 const relic=snapshot.relicProduction,center=snapshot.structures.find(b=>b.type==="citadelRelicCenter");
 if(relic&&center)jobs.push({id:relic.jobId,buildingId:center.id,kind:"function",relic:true,label:({redGodstone:"红色神石",blueGodstone:"蓝色神石",yellowGodstone:"黄色神石"})[relic.godstone],itemKey:relic.godstone,quantity:1,paidCost:{metal:0,gas:0,crystal:0},startedAt:Date.parse(relic.dueAt)-relic.intervalMs,endsAt:Date.parse(relic.dueAt),status:relic.status});
 const buildings=snapshot.structures.slice().sort((a,b)=>a.slotIndex-b.slotIndex).map(b=>({id:b.id,type:b.type,level:b.level}));
 for(const job of snapshot.jobs)if(active(job.status)&&job.kind==="build"&&!buildings.some(b=>b.id===job.structureId))buildings.push({id:job.structureId,type:job.type,level:0});
 const slots=new Map([...snapshot.structures.map(b=>[b.id,b.slotIndex] as const),...snapshot.jobs.filter(j=>j.kind==="build").map(j=>[j.structureId,j.slotIndex] as const)]);
 buildings.sort((a,b)=>originalBuildingOrder.indexOf(a.type)-originalBuildingOrder.indexOf(b.type)||b.level-a.level||(slots.get(a.id)??0)-(slots.get(b.id)??0));
 const units:Record<string,number>={...snapshot.forces.ships,groundForces:snapshot.forces.troops,spyDrone:snapshot.forces.spyDrones,...snapshot.godstones};
 for(const fleet of snapshot.forces.stationedFleets)if(fleet.ownerId===viewerId)units[fleet.carrierModel]=(units[fleet.carrierModel]??0)+1;
 return {buildings,jobs,inventory:snapshot.economy.inventory,units,tech:Object.fromEntries(snapshot.technologies.map(t=>[t.type,t.level])),techAssignments:Object.fromEntries(snapshot.technologies.filter(t=>t.structureId!==null).map(t=>[t.type,t.structureId!])),missions:0,missionSources:[],credits,nextId:0,error,isCitadel:snapshot.planet.planetType==="citadel",citadelType:snapshot.planet.citadelType,live:{snapshot,readOnly:snapshot.planet.ownerId!==viewerId,now,pending,isPending}};
}
