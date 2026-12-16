import type {ScanMissionLiveItem,OwnFleetMovement} from "@gofa/contracts";import {useMemo, useRef, useState} from "react";
import {Ship} from "lucide-react";
import {fleetHangarLoad, fleetTonnageLoad, travelPlanAtSpeed} from "@gofa/domain";
import type {ApiClient} from "../../api/client.js";
import {fleetCargoCapacityForShips} from "../../features/fleet/fleet-capacity.js";
import {useMovementNow} from "../../features/fleet-movement/useMovementNow.js";
import {LegacyFleetListRows} from "./LegacyFleetListRows.js";
import {Title, RowArrow} from "./LegacyPanelChrome.js";
import {LegacyGlyph} from "./LegacyGlyph.js";
import {OriginalLoadout} from "./OriginalLoadout.js";
import {carrierName, liveFleetRows} from "./live-ui-data.js";
import type {PreviewPlanet} from "./legacy-system-planets.js";
import {useLiveDispatch, type DispatchKind} from "./useLiveDispatch.js";
import {durationLabel} from "./LiveScanPanel.js";
import {LiveDispatchSummary} from "./LiveDispatchSummary.js";
import {carrierLevelLabel,carrierThumbnail} from "./carrier-presentation.js";
import "./live-operations.css";
import {FleetSelectionSwitch} from "./FleetSelectionSwitch.js";
import {FleetSelectionFooter} from "./FleetSelectionFooter.js";

const labels = {attack: "攻击星球", transport: "运输货物", transfer: "重新安置舰队", station: "驻扎舰队"};
const dispatchStorageKey=(playerId:string|undefined,kind:DispatchKind,suffix:string)=>`gofa:dispatch:${playerId??'anonymous'}:${kind}:${suffix}:v1`;
function readDispatchScroll(key:string){try{const value=Number(sessionStorage.getItem(key));return Number.isFinite(value)&&value>=0?value:0;}catch{return 0;}}
function writeDispatchScroll(key:string,value:number){try{sessionStorage.setItem(key,String(Math.max(0,value)));}catch{/* Storage can be unavailable in restricted browser modes. */}}
export function LiveDispatchPanel({playerId,client, target, kind, planets, missions=[], movements=[], onChanged, onClose, onNotice}: {playerId?:string;missions?:readonly ScanMissionLiveItem[];movements?:readonly OwnFleetMovement[];client: ApiClient; target: PreviewPlanet; kind: DispatchKind; planets: readonly PreviewPlanet[]; onChanged(): void; onClose(): void; onNotice?(message:string):void}) {
  const state = useLiveDispatch(client, target.id, kind, onChanged, orders=>{
    const dueAt=orders.reduce(
      (maximum, order)=>Math.max(maximum,Date.parse(order.dueAt)),
      0
    );
    onNotice?.(`${orders.length} 支舰队已派遣 · 到达 ${new Date(dueAt).toLocaleTimeString("zh-CN")}`);
    onClose();
  });
  const [multiple, setMultiple] = useState(false), [checked, setChecked] = useState<string[]>([]), [speed, setSpeed] = useState(100), [syncArrival, setSyncArrival] = useState(true);
  const [sortByStatus,setSortByStatus]=useState(false);
  const scrollKey=dispatchStorageKey(playerId,kind,'fleet-scroll');
  const collapsedKey=dispatchStorageKey(playerId,kind,'collapsed-groups');
  const pickerScroll=useRef(readDispatchScroll(scrollKey));
  const now = useMovementNow(useMemo(() => () => client.clock.now(), [client]));
  const entry = state.entries[0], draft = state.draft, fleet = entry?.fleet;
  const error = state.error ? <p className="live-operations-error" role="alert">{state.error}{state.stage === "pick" ? <button disabled={state.busy} onClick={() => void state.load()}>重试</button> : null}</p> : null;
  const close = () => {if (!state.busy) onClose();};
  const candidateById = new Map(state.candidates.map(c => [c.fleet.id, c]));
  const roster=[...state.candidates.map(c=>c.fleet),...state.residentFleets.filter(f=>!candidateById.has(f.id))];
  if(sortByStatus)roster.sort((a,b)=>Number(!candidateById.has(a.id))-Number(!candidateById.has(b.id))||a.status.localeCompare(b.status)||carrierName(a).localeCompare(carrierName(b)));
  if (state.stage === "pick") return <div className="legacy-panel-content live-scan-picker">
    <Title icon={Ship} title={`设定前往${target.name}的航线`} onClose={close} control={<FleetSelectionSwitch multiple={multiple} disabled={state.busy} onChange={value=>{setMultiple(value);setChecked([]);}}/>}/>
    {error}{state.busy ? <p role="status">正在读取派遣资料</p> : null}
    <LegacyFleetListRows unavailableFirst groups={false} collapsedStorageKey={collapsedKey} scrollTop={pickerScroll.current} onScrollTopChange={value=>{pickerScroll.current=value;writeDispatchScroll(scrollKey,value);}} rows={liveFleetRows(roster, planets,movements,now,missions).map(row => ({...row, disabled: state.busy || !candidateById.has(row.id!), eta: candidateById.has(row.id!)?durationLabel(candidateById.get(row.id!)!.travelPlan.totalDurationMs):row.eta||'不可派遣'}))} sections={state.groups.map(group=>({id:group.id,name:group.name,ids:group.fleetIds}))} selectedIds={checked} onToggle={multiple?id=>{if(candidateById.has(id))setChecked(old=>old.includes(id)?old.filter(v=>v!==id):[...old,id]);}:undefined} onSelect={id => {if(candidateById.has(id)){if(multiple)setChecked(old=>old.includes(id)?old.filter(v=>v!==id):[...old,id]);else void state.choose([id]);}}} onShowcase={id => {if(candidateById.has(id)){if(multiple)setChecked(old=>old.includes(id)?old.filter(v=>v!==id):[...old,id]);else void state.choose([id]);}}}/>
    {multiple?<FleetSelectionFooter hasSelection={checked.length>0} busy={state.busy} sortByStatus={sortByStatus} onSelectAll={()=>setChecked(checked.length?[]:state.candidates.map(c=>c.fleet.id))} onSort={()=>setSortByStatus(value=>!value)} onContinue={()=>void state.choose(checked,true)}/>:null}
  </div>;
  if (!fleet || !draft || !entry) return null;
  const carrier = {model:fleet.carrierModel,name: carrierName(fleet), level: fleet.carrierLevel, color: fleet.carrierGodstoneType, target: planets.find(p => p.id === fleet.stationedPlanetId)?.name ?? "", planet: null, eta: "", moving: false, avoiding: fleet.avoidCombat ?? false, group: null, ships: fleet.ships, cargo: {...fleet.cargo, troops: fleet.troops, spyDrones: fleet.spyDrones ?? 0}};
  const cargo = {...draft.cargo, troops: draft.troops, spyDrones: draft.spyDrones};
  const depot = entry.loadout?.editable ? entry.loadout.planet : null;
  if (state.stage === "ships" || state.stage === "cargo") return <><OriginalLoadout title={labels[kind]} saveLabel="继续" carrier={carrier} depot={{ships: depot?.ships ?? {}, cargo: {...depot?.resources ?? {metal: 0, gas: 0, crystal: 0}, troops: depot?.troops ?? 0, spyDrones: depot?.spyDrones ?? 0}}} tab={state.stage === "ships" ? "ships" : "cargo"} setTab={tab => state.setStage(tab)} ships={draft.ships} setShips={ships => state.setDraft({...draft, ships})} cargo={cargo} setCargo={next => state.setDraft({...draft, cargo: {metal: next.metal, gas: next.gas, crystal: next.crystal}, troops: next.troops, spyDrones: next.spyDrones})} droneEditable={kind !== "attack"} readOnly={!entry.loadout?.editable} allowReadOnlyContinue pending={state.busy} metrics={{power: fleetHangarLoad(draft.ships), powerMax: fleet.capacity, cargo: Object.values(cargo).reduce((a,b) => a+b, 0), cargoMax: fleetCargoCapacityForShips(fleet, draft.ships)}} onSave={() => state.setStage("confirm")} onBack={() => state.setStage("pick")} onClose={close}/>{error}</>;
  const durations=state.entries.map(e=>travelPlanAtSpeed(e.travelPlan,speed).totalDurationMs);
  const duration = durations.reduce((maximum,value)=>Math.max(maximum,value),0);
  const minimumDuration = durations.reduce(
    (minimum,value)=>Math.min(minimum,value),
    Number.POSITIVE_INFINITY
  );
  const totalShips:Record<string,number>={};
  const totalCargo={metal:0,gas:0,crystal:0,troops:0,spyDrones:0};
  for(const e of state.entries){for(const [model,count] of Object.entries(e.fleet.ships))totalShips[model]=(totalShips[model]??0)+count;for(const key of ['metal','gas','crystal'] as const)totalCargo[key]+=e.fleet.cargo[key];totalCargo.troops+=e.fleet.troops;if(kind!=='attack')totalCargo.spyDrones+=e.fleet.spyDrones??0;}
  const hangarMetric:[number,number]=multiple ? [state.entries.reduce((n,e)=>n+fleetHangarLoad(e.fleet.ships),0),state.entries.reduce((n,e)=>n+e.fleet.capacity,0)] : [fleetHangarLoad(draft.ships),fleet.capacity];
  const cargoMetric:[number,number]=multiple ? [state.entries.reduce((n,e)=>n+fleetTonnageLoad(e.fleet),0),state.entries.reduce((n,e)=>n+e.fleet.cargoCapacity,0)] : [Object.values(cargo).reduce((a,b)=>a+b,0),fleetCargoCapacityForShips(fleet,draft.ships)];
return <LiveDispatchSummary battle={kind==='attack'} stone={fleet.carrierGodstoneType} image={carrierThumbnail(fleet.carrierModel)} level={state.entries.length===1?carrierLevelLabel(fleet.carrierModel,fleet.carrierLevel):undefined} name={state.entries.length>1?`${state.entries.length} 支舰队`:carrierName(fleet)} action={kind==='transfer'?'重新安置至星球':labels[kind]} duration={duration} now={now} speed={speed} onSpeed={setSpeed} batch={multiple?{fleetCount:state.entries.length,minimumDuration:syncArrival?duration:minimumDuration,syncArrival,onSync:setSyncArrival,ships:totalShips,cargo:totalCargo}:undefined} hangar={hangarMetric} cargo={cargoMetric} onBack={()=>state.setStage(multiple?"pick":"cargo")} onSend={()=>void state.send(speed, syncArrival?"slowest":"independent")} onClose={close} busy={state.busy} locked={state.submitted} disabled={!state.submitted&&Boolean(state.sendDisabledReason)} retry={state.submitted}>
    {!state.submitted&&state.sendDisabledReason?<p role="status" className="live-operations-error">{state.sendDisabledReason}</p>:null}
    {error}
    {state.submitted && state.error ? state.canRevise?<p>服务器未接受这次派遣。<button onClick={state.revise}>重新选择舰队</button></p>:<p>提交结果尚未确认。重试会使用同一份命令，不会重复扣除资源。</p> : null}
  </LiveDispatchSummary>;
}
