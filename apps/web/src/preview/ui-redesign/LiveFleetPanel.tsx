import {useEffect,useRef,useState} from "react";
import {Ship} from "lucide-react";
import type {Fleet,FleetGroup,FleetLoadoutSnapshot,OwnFleetMovement,ScanMissionLiveItem} from "@gofa/contracts";
import {fleetHangarLoad,fleetTonnageLoad} from "@gofa/domain";
import type {ApiClient} from "../../api/client.js";
import {useFleetLoadout} from "../../features/fleet/useFleetLoadout.js";
import {loadoutFleetFingerprint} from "../../features/fleet/loadout-draft.js";
import {fleetCargoCapacityForShips} from "../../features/fleet/fleet-capacity.js";
import {LegacyFleetListRows,orderFleetListRows} from "./LegacyFleetListRows.js";
import {LegacyGlyph} from "./LegacyGlyph.js";
import {Title} from "./LegacyPanelChrome.js";
import {OriginalLoadout} from "./OriginalLoadout.js";
import {OriginalCarrierShowcase} from "./OriginalCarrierShowcase.js";
import type {PreviewCargo,PreviewCarrier} from "./fleet-preview-state.js";
import type {PreviewPlanet} from "./legacy-system-planets.js";
import {carrierName,liveFleetRows} from "./live-ui-data.js";
import {LiveFleetGroupEditor} from "./LiveFleetGroupEditor.js";
import {OriginalFleetGroupPicker} from "./OriginalFleetGroupPicker.js";
import {OriginalCarrierInfo} from "./OriginalCarrierInfo.js";
import {CarrierRetirementDialog} from "./CarrierRetirementDialog.js";
import {FleetSelectionSwitch} from './FleetSelectionSwitch.js';
import {LiveFleetMultiLoadout} from './LiveFleetMultiLoadout.js';

type Props={client:ApiClient;fleets:readonly Fleet[];groups:readonly FleetGroup[];planets:readonly PreviewPlanet[];missions?:readonly ScanMissionLiveItem[];movements?:readonly OwnFleetMovement[];now?:number;onMovement?(id:string):void;onPlanet?(id:string):void;refreshSignal?:string;onChanged():void;onClose():void;scrollTop?:number;onScrollTopChange?(scrollTop:number):void};
export function LiveFleetPanel(props:Props){
 const [multiple,setMultiple]=useState(false);const [retiredIds,setRetiredIds]=useState<Set<string>>(()=>new Set());
 const [checked,setChecked]=useState<string[]>([]);
 const [editingGroup,setEditingGroup]=useState<FleetGroup|"new"|null>(null);
 const [groupFleetId,setGroupFleetId]=useState<string|null>(null);
 const [groupSelection,setGroupSelection]=useState<string[]>([]);
 const [loadoutSelection,setLoadoutSelection]=useState<string[]>([]);
 const [loadoutSelectionError,setLoadoutSelectionError]=useState("");
 const [selected,setSelected]=useState<{id:string;view:"showcase"|"loadout";name?:string;order:string[]}|null>(null);
 const roster=props.fleets.filter(f=>f.status!=="destroyed"&&!retiredIds.has(f.id));
 const groupSections=props.groups.map(group=>({id:group.id,name:group.name,ids:group.fleetIds}));
 const orderedRoster=orderFleetListRows(roster,groupSections);
 const choose=(id:string,view:"showcase"|"loadout")=>{const movement=props.movements?.find(m=>m.fleetId===id);if(view==="loadout"&&movement&&props.onMovement)props.onMovement(movement.orderId);else {const rosterFleet=props.fleets.find(fleet=>fleet.id===id);setSelected({id,view,order:orderedRoster.map(f=>f.id),name:rosterFleet?carrierName(rosterFleet):undefined});}};
 const toggleId=(id:string)=>{setLoadoutSelectionError("");setChecked(ids=>ids.includes(id)?ids.filter(value=>value!==id):[...ids,id]);};
 const openMultiLoadout=()=>{const selectedFleets=checked.map(id=>props.fleets.find(fleet=>fleet.id===id));const planetIds=new Set(selectedFleets.map(fleet=>fleet?.stationedPlanetId).filter((id):id is string=>Boolean(id)));if(selectedFleets.some(fleet=>!fleet?.stationedPlanetId)||planetIds.size!==1){setLoadoutSelectionError("只能统一装配停在同一星球上的航母");return;}setLoadoutSelectionError("");setLoadoutSelection([...checked]);};
 const list=(rows:readonly Fleet[])=><LegacyFleetListRows groups={false} collapsedStorageKey="gofa:fleet-list:collapsed-groups:v1" rows={liveFleetRows(rows,props.planets,props.movements,props.now,props.missions).map(row=>({...row,disabled:multiple&&props.fleets.find(f=>f.id===row.id)?.status!=="idle"}))} sections={groupSections} selectedIds={checked} onToggle={multiple?toggleId:undefined} onSelect={id=>choose(id,"loadout")} onShowcase={id=>choose(id,"showcase")} onPlanet={props.onPlanet} scrollTop={props.scrollTop} onScrollTopChange={props.onScrollTopChange}/>;
 if(loadoutSelection.length)return <LiveFleetMultiLoadout client={props.client} fleetIds={loadoutSelection} onClose={()=>setLoadoutSelection([])} onSaved={()=>{setLoadoutSelection([]);setChecked([]);setMultiple(false);props.onChanged();}}/>;
 if(editingGroup)return <LiveFleetGroupEditor client={props.client} group={editingGroup==="new"?undefined:editingGroup} initialFleetIds={selected&&groupFleetId?[groupFleetId]:groupSelection} onChanged={props.onChanged} onSaved={()=>{if(editingGroup==='new'){setGroupFleetId(null);setGroupSelection([]);}}} onClose={()=>setEditingGroup(null)}/>;
 const selectedIndex=orderedRoster.findIndex(f=>f.id===selected?.id);
 if(selected)return <><LiveCarrierDetail key={selected.id} {...props} fleetId={selected.id} fleetName={selected.name} onRetired={()=>{const index=selected.order.indexOf(selected.id);const preference=[...selected.order.slice(index+1),...selected.order.slice(0,index).reverse()];const next=preference.map(id=>orderedRoster.find(f=>f.id===id)).find(Boolean)??orderedRoster.find(f=>f.id!==selected.id);setRetiredIds(old=>new Set([...old,selected.id]));setChecked(old=>old.filter(id=>id!==selected.id));if(next)choose(next.id,"showcase");else setSelected(null);props.onChanged();}} initialView={selected.view} canPrevious={selectedIndex>0} canNext={selectedIndex>=0&&selectedIndex<orderedRoster.length-1} onPrevious={()=>{const previous=orderedRoster[selectedIndex-1];if(previous)choose(previous.id,"showcase");}} onNext={()=>{const next=orderedRoster[selectedIndex+1];if(next)choose(next.id,"showcase");}} onGroup={()=>setGroupFleetId(selected.id)} onBack={()=>setSelected(null)}/>{groupFleetId?<OriginalFleetGroupPicker client={props.client} fleetId={groupFleetId} groups={props.groups} onChanged={props.onChanged} onClose={()=>setGroupFleetId(null)} onEdit={group=>setEditingGroup(group)} onCreate={()=>setEditingGroup('new')}/>:null}</>;
 const toggle=<FleetSelectionSwitch multiple={multiple} onChange={value=>{setMultiple(value);setChecked([]);setLoadoutSelectionError("");}}/>;
 return <><div className="legacy-panel-content legacy-fleet"><Title icon={Ship} title="管理舰队" control={toggle} onClose={props.onClose}/>
  {list(roster)}
  {multiple?<footer className="fleet-selection-footer fleet-selection-footer--manage"><button onClick={()=>{setLoadoutSelectionError("");setChecked(checked.length?[]:roster.filter(f=>f.status==='idle').map(f=>f.id));}}><img src="/assets/preview-ui/carrier-controls/confirm.svg" alt=""/>{checked.length?'取消选择':'全部选择'}</button><button disabled={!checked.length} onClick={openMultiLoadout}><img src="/assets/preview-ui/carrier-controls/multi-fleet.png" alt=""/>统一装配</button><button disabled={!checked.length} onClick={()=>setGroupSelection([...checked])}>更改集群<img src="/assets/preview-ui/carrier-controls/next.svg" alt=""/></button></footer>:null}
  {loadoutSelectionError?<p className="live-ui-notice" role="alert">{loadoutSelectionError}</p>:null}
 </div>{groupSelection.length?<OriginalFleetGroupPicker client={props.client} fleetIds={groupSelection} groups={props.groups} onChanged={props.onChanged} onClose={()=>setGroupSelection([])} onEdit={group=>setEditingGroup(group)} onCreate={()=>setEditingGroup('new')}/>:null}</>;
}

function LiveCarrierDetail({client,fleetId,fleetName,initialView,planets,groups,fleets,missions,movements,now,refreshSignal,onBack,onClose,onChanged,onGroup,onRetired,onPlanet,canPrevious,canNext,onPrevious,onNext}:Props&{fleetId:string;fleetName?:string;initialView:"showcase"|"loadout";canPrevious:boolean;canNext:boolean;onPrevious():void;onNext():void;onBack():void;onGroup():void;onRetired():void}){
 const loadout=useFleetLoadout(client,fleetId);
 const activity=liveFleetRows(fleets.filter(f=>f.id===fleetId),planets,movements,now,missions)[0];
 const [view,setView]=useState(initialView);
 const lastRefresh=useRef(refreshSignal);
 useEffect(()=>{
  if(lastRefresh.current===refreshSignal||loadout.pending||loadout.loading)return;
  lastRefresh.current=refreshSignal;
  void loadout.refresh({cache:"no-store"}).catch(()=>{});
 },[refreshSignal,loadout.pending,loadout.loading,loadout.refresh]);
 if(!loadout.snapshot){
  const known=fleets.find(f=>f.id===fleetId),location=planets.find(p=>p.id===known?.stationedPlanetId),navigationPlanet=planets.find(p=>p.id===activity?.planetId)??location;
  if(known&&view==='showcase')return <><OriginalCarrierShowcase live readOnly avoidDisabled groupDisabled
   carrier={{name:known.name??fleetName??carrierName(known),model:known.carrierModel,level:known.carrierLevel,color:known.carrierGodstoneType,target:activity?.target??location?.name??'',planet:activity?.planet||location?.image||null,eta:activity?.eta??'',moving:known.status!=='idle',avoiding:known.avoidCombat??false,group:groups.find(g=>g.fleetIds.includes(known.id))?.name??null,ships:known.ships,cargo:{...known.cargo,troops:known.troops,spyDrones:known.spyDrones??0}}}
   godstones={null} metrics={{power:fleetHangarLoad(known.ships),powerMax:known.capacity,cargo:fleetTonnageLoad(known),cargoMax:known.cargoCapacity}}
   canPrevious={canPrevious} canNext={canNext} onPrevious={onPrevious} onNext={onNext} onClose={onBack} onBack={onGroup}
   onPlanet={navigationPlanet&&onPlanet?()=>onPlanet(navigationPlanet.id):undefined} onAvoid={()=>{}} onUpgrade={()=>{}}/>
   <p className="live-ui-notice" role={loadout.error?'alert':'status'}>{loadout.error||'正在核实航母配置'}{loadout.error?<button onClick={()=>void loadout.refresh().catch(()=>{})}>重试</button>:null}</p></>;
  return <div className="legacy-panel-content"><Title icon={Ship} title={fleetName ?? "管理舰队"} onClose={onBack}/><p role={loadout.error?"alert":"status"}>{loadout.error||"正在读取航母配置"}</p></div>;
 }
 return <LiveCarrierEditor activity={activity} client={client} onPlanet={onPlanet} canPrevious={canPrevious} canNext={canNext} onPrevious={onPrevious} onNext={onNext} loadout={loadout} snapshot={loadout.snapshot} avoiding={fleets.find(f=>f.id===fleetId)?.avoidCombat} fleetName={fleetName} planets={planets} groups={groups} view={view} setView={setView} onBack={onBack} onClose={onClose} onChanged={onChanged} onGroup={onGroup} onRetired={onRetired}/>;
}
function LiveCarrierEditor({activity,client,loadout,snapshot,avoiding,fleetName,planets,groups,view,setView,onBack,onClose,onChanged,onGroup,onRetired,onPlanet,canPrevious,canNext,onPrevious,onNext}:{activity?:ReturnType<typeof liveFleetRows>[number];client:ApiClient;onPlanet?(id:string):void;canPrevious:boolean;canNext:boolean;onPrevious():void;onNext():void;loadout:ReturnType<typeof useFleetLoadout>;snapshot:FleetLoadoutSnapshot;avoiding?:boolean;fleetName?:string;planets:readonly PreviewPlanet[];groups:readonly FleetGroup[];view:"showcase"|"loadout";setView(value:"showcase"|"loadout"):void;onBack():void;onClose():void;onChanged():void;onGroup():void;onRetired():void}){
 const {fleet}=snapshot;
 const [showInfo,setShowInfo]=useState(false);
 const [showDelete,setShowDelete]=useState(false);
 const initialCargo=(source:Fleet):PreviewCargo=>({...source.cargo,troops:source.troops,spyDrones:source.spyDrones??0});
 const [ships,setShips]=useState<Record<string,number>>({...fleet.ships});
 const [cargo,setCargo]=useState<PreviewCargo>(initialCargo(fleet));
 const [baseline,setBaseline]=useState(()=>loadoutFleetFingerprint(fleet));
 const [tab,setTab]=useState<"ships"|"cargo">("ships");
 const [localError,setLocalError]=useState("");
 const submitting=useRef(false);
 const stale=baseline!==loadoutFleetFingerprint(fleet);
 const location=planets.find(p=>p.id===fleet.stationedPlanetId);
 const navigationPlanet=planets.find(p=>p.id===activity?.planetId)??location;
 const displayName=fleet.name??fleetName??carrierName(fleet);
 const carrier:PreviewCarrier={name:displayName,model:fleet.carrierModel,level:fleet.carrierLevel,color:fleet.carrierGodstoneType,target:activity?.target??location?.name??"位置资料未获取",planet:activity?.planet||location?.image||null,eta:activity?.eta??"",moving:fleet.status!=="idle",avoiding:avoiding??false,group:groups.find(g=>g.fleetIds.includes(fleet.id))?.name??null,ships:fleet.ships,cargo:initialCargo(fleet)};
 const resetDraft=()=>{setShips({...fleet.ships});setCargo(initialCargo(fleet));setBaseline(loadoutFleetFingerprint(fleet));setLocalError("");};
 const save=async()=>{
  if(submitting.current||loadout.pending||stale||!snapshot.editable)return;
  submitting.current=true;setLocalError("");
  try {const next=await loadout.applyBatch({shipCounts:ships,cargo:{metal:cargo.metal,gas:cargo.gas,crystal:cargo.crystal},troops:cargo.troops,spyDrones:cargo.spyDrones},true);if(next){onChanged();onBack();}}
  catch(cause){setLocalError(cause instanceof Error?cause.message:"装配提交失败");}
  finally{submitting.current=false;}
 };
 const upgrade=async(color:NonNullable<Fleet["carrierGodstoneType"]>)=>{
  if(submitting.current||loadout.pending||!snapshot.editable)return;
  submitting.current=true;setLocalError("");
  try{const next=await loadout.upgrade(color);if(next){setShips({...next.fleet.ships});setCargo(initialCargo(next.fleet));setBaseline(loadoutFleetFingerprint(next.fleet));onChanged();}}
  catch(cause){setLocalError(cause instanceof Error?cause.message:"航母升级失败");}finally{submitting.current=false;}
 };
 const avoid=async(value:boolean)=>{
  if(submitting.current||loadout.pending)return;
  submitting.current=true;setLocalError("");
  try{await loadout.setAvoidCombat(value);onChanged();}
  catch{ /* the loadout hook supplies the localized error */ }
  finally{submitting.current=false;}
 };
 return <><fieldset disabled={loadout.pending} style={{display:"contents",border:0,padding:0,margin:0}}>
  {view==="showcase" ? <OriginalCarrierShowcase live readOnly={!snapshot.editable} avoidDisabled={avoiding===undefined||fleet.status==="traveling"||fleet.status==="destroyed"||snapshot.editabilityReason==="FLEET_IN_ACTIVE_BATTLE"} carrier={carrier} godstones={snapshot.godstones} metrics={{power:fleetHangarLoad(fleet.ships),powerMax:fleet.capacity,cargo:fleetTonnageLoad(fleet),cargoMax:fleet.cargoCapacity}} canPrevious={canPrevious} canNext={canNext} onClose={onBack} onBack={onGroup} onLoadout={()=>{resetDraft();setView("loadout");}} onPrevious={onPrevious} onNext={onNext} onPlanet={navigationPlanet&&onPlanet?()=>onPlanet(navigationPlanet.id):undefined} onInfo={()=>setShowInfo(true)} onDelete={()=>setShowDelete(true)} onAvoid={value=>void avoid(value)} onUpgrade={color=>void upgrade(color)}/>
  : <OriginalLoadout title={displayName} carrier={carrier} depot={{ships:snapshot.planet?.ships??{},cargo:{...(snapshot.planet?.resources??{metal:0,gas:0,crystal:0}),troops:snapshot.planet?.troops??0,spyDrones:snapshot.planet?.spyDrones??0}}} metrics={{power:fleetHangarLoad(ships),powerMax:fleet.capacity,cargo:fleetTonnageLoad({cargo,troops:cargo.troops,spyDrones:cargo.spyDrones}),cargoMax:fleetCargoCapacityForShips(fleet,ships)}} tab={tab} setTab={setTab} ships={ships} setShips={setShips} cargo={cargo} setCargo={setCargo} pending={loadout.pending} readOnly={!snapshot.editable||stale} onSave={()=>void save()} onBack={onBack} onClose={onBack}/>}</fieldset>
  {showDelete?<CarrierRetirementDialog client={client} fleet={fleet} onClose={()=>setShowDelete(false)} onRetired={onRetired}/>:null}
  {showInfo?<OriginalCarrierInfo fleet={fleet} onClose={()=>setShowInfo(false)}/>:null}
  {localError||loadout.error?<p className="live-ui-notice" role="alert">{localError||loadout.error}</p>:null}
  {stale&&view==="loadout"?<p className="live-ui-notice" role="status">服务器配置已更新，草稿未提交。<button type="button" onClick={resetDraft}>重新载入配置</button></p>:null}
 </>;
}
