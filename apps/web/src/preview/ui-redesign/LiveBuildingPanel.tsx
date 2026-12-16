import {useCallback,useEffect,useRef,useState} from "react";
import {Wrench} from "lucide-react";
import {DevelopmentJobClaimEnvelopeSchema,RelicProductionClaimEnvelopeSchema,type DevelopmentJobClaimEnvelope} from "@gofa/contracts";
import type {ClaimPosition} from "../../components/XpClaimFeedback.js";
import type {ApiClient} from "../../api/client.js";
import {usePlanetBase,type PlanetBaseRefreshSignal} from "../../features/planet-base/usePlanetBase.js";
import {LegacyBuildingPanel} from "./LegacyBuildingPanel.js";
import {Title} from "./LegacyPanelChrome.js";
import {liveBuildingState} from "./live-building-data.js";
import {buildingActionReason,buildingCreationReason,functionActionReason,previewActionPending,quoteTrade,type PreviewAction,type PreviewState} from "./planet-building-state.js";
import type {PreviewPlanet} from "./legacy-system-planets.js";

export async function submitLiveBuildingAction(base:ReturnType<typeof usePlanetBase>,state:PreviewState,action:PreviewAction){
 const snapshot=state.live?.snapshot;
 if(!snapshot||state.live?.readOnly)throw new Error("当前星球不可操作");
 if(action.type==="build"){
  const reason=buildingCreationReason(state,action.buildingType);if(reason)throw new Error(reason);
  return base.build(action.buildingType);
 }
 if(action.type==="upgrade"||action.type==="remove"){
  const reason=buildingActionReason(state,action.buildingId,action.type);if(reason)throw new Error(reason);
  const building=snapshot.structures.find(b=>b.id===action.buildingId)!;
  if(action.type==="remove"&&building.type==="headquarters"&&!action.confirmedAbandon)throw new Error("请先确认放弃整个星球");
  return base[action.type](building.id,building.type);
 }
 if(action.type==="function"){
  const reason=functionActionReason(state,action.buildingId,action.itemKey,action.quantity);if(reason)throw new Error(reason);
  const option=snapshot.functionOptions.find(o=>o.structureId===action.buildingId&&o.itemKey===action.itemKey)!;
  return base.runFunction(action.buildingId,option.kind,option.itemKey,action.quantity);
 }
 if(action.type==="claim"||action.type==="cancel"||action.type==="accelerate"){
  const job=state.jobs.find(j=>j.id===action.jobId);
  if(!job||job.id.startsWith("optimistic:"))throw new Error("任务正在同步，请稍候");
  if(action.type==="claim"&&job.status!=="readyToClaim")throw new Error("任务尚未结算完成");
  if(job.relic){
   if(action.type==='claim')return base.claimRelicProduction(job.id);
   if(job.status!=='scheduled')throw new Error('任务正在结算，请稍候');
   return action.type==='cancel'?base.cancelRelicProduction(job.id):base.accelerateRelicProduction(job.id);
  }
  if(action.type!=="claim"&&job.status!=="scheduled")throw new Error("任务正在结算，请稍候");
  const methods=job.kind==="function"?{claim:base.claimFunctionJob,cancel:base.cancelFunction,accelerate:base.accelerateFunction}:{claim:base.claimStructureJob,cancel:base.cancelStructure,accelerate:base.accelerateStructure};
  return methods[action.type](job.id);
 }
 if(action.type==="trade"){
  const quote=quoteTrade(state,action.from,action.to,action.quantity);if(quote.reason)throw new Error(quote.reason);
  return base.trade(action.from,action.to,action.quantity);
 }
 if(action.type==="removeTechnology"){
  const technology=snapshot.technologies.find(t=>t.type===action.itemKey);
  if(!technology)throw new Error("尚未研究该科技");
  if(state.jobs.some(j=>j.buildingId===technology.structureId))throw new Error("该实验室正在执行任务");
  return base.removeTechnology(action.itemKey);
 }
 if(action.type==="removeBlueprint"){
  const integration=snapshot.blueprintIntegrations?.find(row=>row.blueprintType===action.itemKey);
  if(!integration)throw new Error("该星球尚未研究此蓝图");
  if(state.jobs.some(job=>job.itemKey===action.itemKey))throw new Error("该蓝图正在研究或等待确认");
  return base.removeBlueprint(action.itemKey);
 }
 throw new Error("请在任务中心选择具体任务");
}

type PlanetBaseController = ReturnType<typeof usePlanetBase>;

export function LiveBuildingPanel({client,viewerId,credits,planet,refreshSignal,prefetchedBase,onChanged,onClose,onScan,onAbandoned,onDevelopmentClaim}:{client:ApiClient;viewerId:string;credits:number;planet:PreviewPlanet;refreshSignal:PlanetBaseRefreshSignal;prefetchedBase?:PlanetBaseController;onChanged():void;onClose():void;onScan():void;onAbandoned?():void;onDevelopmentClaim?(claim:DevelopmentJobClaimEnvelope,position?:ClaimPosition):void}){
 // Keep the hook mounted for the parent prefetch path, but avoid issuing a
 // second request when the panel is opened after that read has started.
 const localBase=usePlanetBase(client,prefetchedBase?null:planet.id,refreshSignal,true);
 const base=prefetchedBase??localBase;
 const [error,setError]=useState<string|null>(null);
 const active=useRef(true);
 useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
 const now=useCallback(()=>client.clock.now(),[client]);
 // Keep the original panel shell visible while the authoritative base snapshot
 // is loading. Previously this branch returned a bare content div, so the
 // right-side panel had no frame or position and looked as if the button did
 // nothing during a slow request.
 if(!base.snapshot||base.snapshot.planet.id!==planet.id)return <div className="legacy-panels legacy-panels--planet legacy-planet-buildings live-building-loading" aria-label="星球建筑预览" aria-busy="true"><div className="legacy-panel-content legacy-planet-panel lb-panel"><Title icon={Wrench} title="建筑" onClose={onClose}/><p role={base.error?"alert":"status"}>{base.error||"正在读取建筑资料"}</p>{base.error?<button type="button" onClick={()=>void base.refresh()}>重试</button>:null}</div></div>;
 const state=liveBuildingState(base.snapshot,viewerId,credits,now,base.pending,error||(base.error||null),base.isPending);
 const dispatch=(action:PreviewAction)=>{
  if(action.type==="dismissError"){setError(null);return;}
  if(previewActionPending(state,action))return;
  setError(null);
  const abandoning=action.type==="claim"&&base.snapshot?.jobs.some(job=>job.id===action.jobId&&job.kind==="remove"&&job.type==="headquarters");
  void submitLiveBuildingAction(base,state,action).then(result=>{if(active.current){
   if(action.type==='claim'){
    const claim=DevelopmentJobClaimEnvelopeSchema.or(RelicProductionClaimEnvelopeSchema).safeParse(result);
    if(claim.success)onDevelopmentClaim?.(claim.data,action.position);
   }
   onChanged();if(abandoning&&DevelopmentJobClaimEnvelopeSchema.safeParse(result).success)(onAbandoned??onClose)();
  }}).catch(cause=>{if(active.current)setError(cause instanceof Error?cause.message:"操作失败，请重试");});
 };
 return <LegacyBuildingPanel state={state} dispatch={dispatch} planet={{name:planet.name,kind:planet.kind}} onClose={onClose} onNavigate={onScan}/>;
}
