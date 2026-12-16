import {useEffect, useMemo, useRef, useState} from "react";
import {Satellite, Ship, List} from "lucide-react";
import {FleetAvoidanceSchema,FleetGroupSchema,type FleetGroup,type ScanMissionLiveItem} from "@gofa/contracts";
import {fleetHangarLoad,canFinishScanMission,scanMissionDeadline,isScanMissionDispatchable} from "@gofa/domain";
import {useScanTaskCenter, orderTasks, type ScanTaskCenterProps} from "../../features/scan/ScanTaskCenter.js";
import {fleetCargoCapacityForShips} from "../../features/fleet/fleet-capacity.js";
import {Title} from "./LegacyPanelChrome.js";
import {LegacyGlyph} from "./LegacyGlyph.js";
import {LegacyFleetListRows} from "./LegacyFleetListRows.js";
import {OriginalLoadout} from "./OriginalLoadout.js";
import {carrierName, liveFleetRows} from "./live-ui-data.js";
import type {PreviewPlanet} from "./legacy-system-planets.js";
import "./live-operations.css";
import {durationLabel} from "./operation-time.js";
import {carrierLevelLabel,carrierThumbnail} from "./carrier-presentation.js";
import {LiveDispatchSummary} from "./LiveDispatchSummary.js";
import {OriginalTaskRows,OriginalTaskDetail,OriginalTaskDropConfirmation} from './OriginalTaskPresentation.js';
export {durationLabel} from "./operation-time.js";

const INITIAL_TASK_ROW_LIMIT=100;
const scanDispatchStorageKey=(identityKey:string,suffix:string)=>`gofa:dispatch:${identityKey}:scan:${suffix}:v1`;
function readScanDispatchScroll(key:string){try{const value=Number(sessionStorage.getItem(key));return Number.isFinite(value)&&value>=0?value:0;}catch{return 0;}}
function writeScanDispatchScroll(key:string,value:number){try{sessionStorage.setItem(key,String(Math.max(0,value)));}catch{/* Storage can be unavailable in restricted browser modes. */}}

/** Uses the old authoritative controller and only the accepted new UI views. */
export function LiveScanPanel(props:ScanTaskCenterProps&{planets:readonly PreviewPlanet[];refreshSignal:number}) {
  const state=useScanTaskCenter(props);
  const {visibleSelectedMission:mission, selectedFleet:fleet, selectedLoadout:loadout, composition}=state;
  const [now,setNow]=useState(()=>props.client.clock.now());
  const [speed,setSpeed]=useState(100);
  const [dropId,setDropId]=useState<string|null>(null);
  const [taskRowLimit,setTaskRowLimit]=useState(INITIAL_TASK_ROW_LIMIT);
  const [avoidance,setAvoidance]=useState<ReadonlyMap<string,boolean>>(new Map());
  const [groups,setGroups]=useState<FleetGroup[]>([]);
  const pickerScrollKey=scanDispatchStorageKey(props.identityKey,'fleet-scroll');
  const collapsedKey=scanDispatchStorageKey(props.identityKey,'collapsed-groups');
  useEffect(()=>{const timer=setInterval(()=>setNow(props.client.clock.now()),1000);return()=>clearInterval(timer);},[props.client]);
  useEffect(()=>{
    let active=true;
    void props.client.query<unknown>("/api/fleet-avoidance")
      .then(payload=>FleetAvoidanceSchema.parse(payload))
      .then(rows=>{if(active)setAvoidance(new Map(rows.map(row=>[row.fleetId,row.avoidCombat] as const)));})
      .catch(()=>{if(active)setAvoidance(new Map());});
    return()=>{active=false;};
  },[props.client,props.refreshSignal]);
  useEffect(()=>{
    if(state.dispatchStage!=="pick")return;
    let active=true;
    void props.client.query<unknown>("/api/fleet-groups")
      .then(payload=>FleetGroupSchema.array().safeParse(payload))
      .then(parsed=>{if(active)setGroups(parsed.success?parsed.data:[]);})
      .catch(()=>{if(active)setGroups([]);});
    return()=>{active=false;};
  },[props.client,props.identityKey,props.refreshSignal,state.dispatchStage]);
  const locked=state.pending!==null||state.candidateLoading;
  const visibleMissions=state.visibleMissions.filter(m=>!isScanMissionDispatchable(m)||scanMissionDeadline(m.discoveredAt)>now);
  const orderedMissions=useMemo(()=>orderTasks(visibleMissions),[state.visibleMissions,now]);
  const liveMissions=useMemo(()=>state.visibleMissions.flatMap((item):ScanMissionLiveItem[]=>{
    if(item.status!=="outbound"&&item.status!=="executing"&&item.status!=="returning")return [];
    return [{id:item.id,planetId:item.planetId,fleetId:item.fleetId,status:item.status,completesAt:item.completesAt}];
  }),[state.visibleMissions]);
  const renderedMissions=orderedMissions.slice(0,taskRowLimit);
  useEffect(()=>setTaskRowLimit(INITIAL_TASK_ROW_LIMIT),[props.identityKey]);
  const candidate=fleet?state.candidateByFleetId.get(fleet.id):undefined;
  const outbound=candidate?Math.ceil(candidate.outboundDurationMs*100/speed):0;
  const withinDeadline=!!mission&&!!candidate&&canFinishScanMission(mission.discoveredAt,now,outbound,candidate.executionDurationMs);
  const expiryRefresh=useRef(0);
  useEffect(()=>{if(state.visibleMissions.some(m=>isScanMissionDispatchable(m)&&scanMissionDeadline(m.discoveredAt)<=now)&&now-expiryRefresh.current>10000){expiryRefresh.current=now;void state.refresh(true);}},[now,state.visibleMissions,state.refresh]);
  const error=state.error?<p className="live-operations-error" role="alert">{state.error}<button onClick={()=>void state.refresh(true)}>重试</button></p>:null;
  const close=()=>{if(!locked)props.onClose();};
  const loadMoreOnScroll=(event:React.UIEvent<HTMLDivElement>)=>{
    if(mission)return;
    const target=event.currentTarget;
    if(target.scrollHeight-target.scrollTop-target.clientHeight<400){
      if(taskRowLimit<orderedMissions.length)setTaskRowLimit(limit=>Math.min(orderedMissions.length,limit+INITIAL_TASK_ROW_LIMIT));
      else if(state.hasMore&&!state.loadingMore){setTaskRowLimit(limit=>limit+INITIAL_TASK_ROW_LIMIT);void state.loadMore();}
    }
  };
  if((state.dispatchStage==="compose"||state.dispatchStage==="payload")&&fleet&&loadout&&composition){
    return <><OriginalLoadout title="派遣舰队" saveLabel="继续" carrier={{model:fleet.carrierModel,name:carrierName(fleet),level:fleet.carrierLevel,color:fleet.carrierGodstoneType,target:props.planets.find(p=>p.id===fleet.stationedPlanetId)?.name??"",planet:null,eta:"",moving:false,avoiding:fleet.avoidCombat??false,group:null,ships:fleet.ships,cargo:{...fleet.cargo,troops:fleet.troops,spyDrones:fleet.spyDrones??0}}}
      depot={{ships:loadout.editable?loadout.planet?.ships??{}:{},cargo:{...(loadout.editable?loadout.planet?.resources:null)??{metal:0,gas:0,crystal:0},troops:loadout.editable?loadout.planet?.troops??0:0,spyDrones:loadout.editable?loadout.planet?.spyDrones??0:0}}}
      ships={composition.ships} setShips={ships=>state.setComposition({...composition,ships})} cargo={{...composition.cargo,troops:composition.troops,spyDrones:composition.spyDrones??0}}
      setCargo={cargo=>state.setComposition({...composition,cargo:{metal:cargo.metal,gas:cargo.gas,crystal:cargo.crystal},troops:cargo.troops,spyDrones:cargo.spyDrones})}
      metrics={{power:fleetHangarLoad(composition.ships),powerMax:fleet.capacity,cargo:Object.values(composition.cargo).reduce((sum,n)=>sum+n,composition.troops+(composition.spyDrones??0)),cargoMax:fleetCargoCapacityForShips(fleet,composition.ships)}}
      tab={state.dispatchStage==="compose"?"ships":"cargo"} setTab={tab=>state.setDispatchStage(tab==="ships"?"compose":"payload")} pending={locked} readOnly={!loadout.editable} allowReadOnlyContinue onSave={()=>state.setDispatchStage("confirm")} onBack={()=>state.setDispatchStage("pick")} onClose={close}/>{error}</>;
  }
  if(state.dispatchStage==="pick"){
    const rows=state.visibleFleetIds.map(id=>{
      const f=state.rosterByFleetId.get(id),c=state.candidateByFleetId.get(id);
      const row=f?liveFleetRows([{...f,avoidCombat:avoidance.has(f.id)?avoidance.get(f.id):f.avoidCombat}],props.planets,[],now,liveMissions)[0]:undefined;
      return row?{...row,disabled:!c||locked,eta:c?durationLabel(c.totalDurationMs):row.eta||'不可派遣'}: {id,name:c?.carrierModel??"航母",level:"",target:c?.originPlanetName??"",eta:c?durationLabel(c.totalDurationMs):"",planet:"",power:0,powerMax:0,cargo:0,cargoMax:0,disabled:locked||!c,vesselImage:null};
    });
    return <div className="legacy-panel-content live-scan-picker"><Title icon={Ship} title="开始任务" onClose={close}/>{error}<LegacyFleetListRows groups={false} collapsedStorageKey={collapsedKey} scrollTop={readScanDispatchScroll(pickerScrollKey)} onScrollTopChange={value=>writeScanDispatchScroll(pickerScrollKey,value)} rows={rows} sections={groups.map(group=>({id:group.id,name:group.name,ids:group.fleetIds}))} onSelect={id=>void state.openComposition(id)} onShowcase={id=>void state.openComposition(id)}/>{!rows.length?<p className="live-operations-empty">没有可用航母</p>:null}<footer className="original-operation-footer"><button disabled={locked} onClick={()=>state.setDispatchStage("detail")}><img src="/assets/preview-ui/carrier-controls/previous.svg" alt=""/>返回任务</button></footer></div>;
  }
  if(state.dispatchStage==="confirm"&&fleet&&composition){
    return <LiveDispatchSummary stone={fleet.carrierGodstoneType} image={carrierThumbnail(fleet.carrierModel)} level={carrierLevelLabel(fleet.carrierModel,fleet.carrierLevel)} name={carrierName(fleet)} action="开始任务" duration={outbound} now={now} speed={speed} onSpeed={setSpeed} hangar={[fleetHangarLoad(composition.ships),fleet.capacity]} cargo={[Object.values(composition.cargo).reduce((sum,n)=>sum+n,composition.troops+(composition.spyDrones??0)),fleetCargoCapacityForShips(fleet,composition.ships)]} busy={locked} disabled={!withinDeadline} onBack={()=>state.setDispatchStage("payload")} onClose={close} onSend={()=>void state.confirmDispatch(speed)}>{error}{!withinDeadline?<p role="alert">预计完成时间超过任务截止时间，无法派遣</p>:null}</LiveDispatchSummary>;
  }
  return <div className="legacy-panel-content legacy-scan live-operation-detail original-task-panel" aria-label="扫描中心" aria-busy={state.loading||locked}>
    <Title icon={Satellite} title="任务" closeLabel={mission?'返回任务列表':'关闭面板'} closeIcon={mission?<List size={24}/>:undefined} onClose={()=>{if(!locked){if(mission)state.clearSelection();else close();}}}/>{error}
    <div className="live-operations-body" onScroll={loadMoreOnScroll}>
    {!mission?<OriginalTaskRows missions={renderedMissions} now={now} onSelect={state.selectMission}/>:<OriginalTaskDetail mission={mission} now={now}/>}
    {!state.loading&&!visibleMissions.length?<p className="live-operations-empty">暂无扫描任务</p>:null}
    {state.loading?<p role="status">正在读取任务</p>:null}
    {state.loadingMore?<p role="status">正在读取更多任务</p>:null}
    </div>
    {mission?<footer className="original-operation-footer">
      {mission.status==="discovered"||mission.status==="failed"?<button disabled={locked} onClick={()=>setDropId(mission.id)}><img src="/assets/preview-ui/carrier-controls/cancel.svg" alt=""/>拒绝</button>:<span/>}
      {isScanMissionDispatchable(mission)?<button disabled={locked||scanMissionDeadline(mission.discoveredAt)<=now} onClick={()=>void state.beginDispatch()}>{mission.status==='failed'?'再次派遣':'发送'}<img src="/assets/preview-ui/carrier-controls/confirm.svg" alt=""/></button>:null}
      {mission.status==="outbound"||mission.status==="executing"?<button disabled={locked} onClick={()=>void state.command(`/api/scan-missions/${encodeURIComponent(mission.id)}/withdraw`,undefined,true)}>撤回<img src="/assets/preview-ui/carrier-controls/previous.svg" alt=""/></button>:null}
      {mission.status==="completed"?<span role="status">任务已完成，奖励自动结算</span>:null}
    </footer>:null}
    {dropId&&mission?.id===dropId?<OriginalTaskDropConfirmation error={state.error??undefined} busy={locked} onCancel={()=>setDropId(null)} onConfirm={()=>{void state.drop(dropId).then(success=>{if(success)setDropId(null);});}}/>:null}
  </div>;
}
