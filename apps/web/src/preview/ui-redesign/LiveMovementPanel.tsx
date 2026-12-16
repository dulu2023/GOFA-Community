import { createCommandKey } from "../../api/command-key.js";
import { useEffect, useRef, useState } from "react";
import { Ship } from "lucide-react";
import { FleetOrderSchema, type OwnFleetMovement, type Fleet } from "@gofa/contracts";
import type { ApiClient } from "../../api/client.js";
import { Title } from "./LegacyPanelChrome.js";
import { LegacyGlyph } from "./LegacyGlyph.js";
import {planetBodyArt} from './planet-art.js';
import {PlanetThumbnail} from './PlanetThumbnail.js';
import { arrivalTimeLabel, originalRemainingDuration } from "./operation-time.js";
import {coincidentMovementKey} from './live-movement-data.js';
import {MetricIcon} from "./OriginalLoadout.js";
import { liveShipModels } from "./live-battle-data.js";
import { projectMovementAt } from "../../features/fleet-movement/movement-time.js";
import {UnitBadge} from './LegacyCampaignReports.js';
import './original-movement.css';
import {BattleTime} from './BattleTime.js';
import {battleWindowAt} from '@gofa/domain';

type Props = {
  client: ApiClient;
  movements: readonly OwnFleetMovement[];
  fleet?: Fleet;
  fleetNames?: ReadonlyMap<string, string>;
  selectedIds: readonly string[];
  planetNames: ReadonlyMap<string, string>;
  planetImages?: ReadonlyMap<string, string>;
  now: number;
  onSelect(id: string): void;
  refresh(): Promise<unknown>;
  onChanged(): void;
  onScan(): void;
  onNavigate(id: string): void;
  onClose(): void;
};

export function LiveMovementPanel(props: Props) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const serial = useRef(false);
  const active = useRef(true);
  const selected = props.movements.filter((movement) => props.selectedIds.includes(movement.orderId));
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const first=selected[0];
  const combined=selected.length>1&&first?.batchId&&selected.every(row=>coincidentMovementKey(row)===coincidentMovementKey(first));
  const movement = combined?{...first,composition:{ships:selected.reduce<Record<string,number>>((ships,row)=>{for(const [key,n] of Object.entries(row.composition.ships))ships[key]=(ships[key]??0)+n;return ships;},{}),troops:selected.reduce((n,row)=>n+row.composition.troops,0)},cargo:{metal:selected.reduce((n,row)=>n+row.cargo.metal,0),gas:selected.reduce((n,row)=>n+row.cargo.gas,0),crystal:selected.reduce((n,row)=>n+row.cargo.crystal,0),spyDrones:selected.reduce((n,row)=>n+(row.cargo.spyDrones??0),0)}}:first;
  const recallDeadline=(row:OwnFleetMovement)=>row.kind==='attack'
    ? Date.parse(row.combatAt??new Date(battleWindowAt(Date.parse(row.dueAt))).toISOString())
    : Date.parse(row.dueAt);
  const isRecallable=(row:OwnFleetMovement)=>row.kind!=="return"&&row.kind!=="exploration"&&props.now<recallDeadline(row);
  const recallMovement = selected.find(isRecallable) ?? movement;
  const key = useRef<{ orderId: string; value: string } | null>(null);
  const recall = async () => {
    if (!recallMovement || serial.current) return;
    serial.current = true;
    setPending(true);
    setError("");
    if (key.current?.orderId !== recallMovement.orderId) {
      key.current = { orderId: recallMovement.orderId, value: createCommandKey() };
    }
    try {
      const next = FleetOrderSchema.parse(await props.client.command(
        `/api/fleet-orders/${encodeURIComponent(recallMovement.orderId)}/recall`,
        { idempotencyKey: key.current.value }
      ));
      if (next.kind !== "return") throw Error("召回响应缺少返航订单");
      await props.refresh();
      if (active.current) {
        props.onChanged();
        props.onSelect(next.id);
      }
    } catch (cause) {
      if (active.current) setError(cause instanceof Error ? cause.message : "召回失败");
    } finally {
      serial.current = false;
      if (active.current) setPending(false);
    }
  };
  const projection = movement ? projectMovementAt(movement, props.now) : null;
  const shipLabel = (kind: string) => liveShipModels.find((row) => row[0] === kind)?.[1] ?? kind;

  const planetIcon=(id:string|null)=><span className="original-movement-planet">{id&&props.planetImages?.get(id)?<PlanetThumbnail src={planetBodyArt(props.planetImages.get(id)!)}/>:<LegacyGlyph kind="planet"/>}</span>;
  return <div className="legacy-panel-content live-operation-detail original-movement" aria-label="舰队航行详情">
    <Title icon={Ship} title="派遣舰队" onClose={props.onClose} />
    <div className="live-operations-body">
      {selected.length > 1&&!combined ? selected.map((row) => <button className="original-movement-member" key={row.orderId} onClick={() => props.onSelect(row.orderId)}>
        {props.fleetNames?.get(row.fleetId) ?? row.fleetId}<LegacyGlyph kind="arrow" size={25} />
      </button>) : movement && projection ? <>
        <dl className="original-movement-times"><div><dt>预计到达时间:</dt><dd>{arrivalTimeLabel(Date.parse(movement.dueAt),props.now)}</dd></div><div><dt>剩余时间:</dt><dd className="is-time">{projection.completed ? "等待结算" : originalRemainingDuration(projection.remainingMs)}</dd></div></dl>
        {movement.kind==='attack'?<dl className="original-movement-times"><div><dt>下场战役:</dt><dd><BattleTime at={movement.combatAt?Date.parse(movement.combatAt):battleWindowAt(Date.parse(movement.dueAt))} now={props.now}/></dd></div></dl>:null}
        <div className="original-movement-route"><button disabled={!movement.originPlanetId} onClick={()=>movement.originPlanetId&&props.onNavigate(movement.originPlanetId)}>{planetIcon(movement.originPlanetId)}<span>{props.planetNames.get(movement.originPlanetId??'')??'—'}</span></button><span aria-hidden="true" className="original-movement-direction"><svg viewBox="0 0 48 28"><path d="M0 9h4v10H0zm7 0h5v10H7zm8 0h16V2l17 12-17 12v-7H15z" fill="currentColor"/></svg></span><button onClick={()=>props.onNavigate(movement.targetPlanetId)}><span>{props.planetNames.get(movement.targetPlanetId)??movement.targetPlanetId}</span>{planetIcon(movement.targetPlanetId)}</button></div>
        <h3>船舶 <MetricIcon cargo={false}/></h3>
        {Object.entries(movement.composition.ships).filter(([, count]) => count > 0).map(([kind, count]) => {const model=liveShipModels.find(row=>row[0]===kind);return <div className="original-movement-unit" key={kind}>{model && model[3] <= 2 ? <img className="original-movement-ship-art" src={model[2]==='freighter'&&model[3]===2?'/assets/preview-ui/movement/freighter-2.png':`/assets/preview-ui/battle/${model[2]}-${model[3]}.png`} alt=""/>:<UnitBadge kind={model?.[2]??'carrier'} tier={model?.[3]??1}/>}<span>{shipLabel(kind)}:</span><b>{count}</b></div>;})}
        <h3>货物 <MetricIcon cargo/></h3>
        {(['metal','gas','crystal'] as const).filter(resource=>movement.cargo[resource]>0).map(resource=><div className="original-movement-unit" key={resource}>{resource==="crystal"?<img className="original-movement-cargo-art" src="/assets/preview-ui/tasks/cargo-crystal.png" alt=""/>:<span className="original-movement-cargo-icon"><LegacyGlyph kind={resource}/></span>}<span>{{metal:'金属',gas:'燃气',crystal:'水晶'}[resource]}:</span><b>{movement.cargo[resource]}</b></div>)}
        {movement.composition.troops>0?<div className="original-movement-unit"><img className="original-movement-cargo-art" src="/assets/preview-ui/tasks/cargo-troops.png" alt=""/><span>军队:</span><b>{movement.composition.troops}</b></div>:null}
        {(movement.cargo.spyDrones??0)>0?<div className="original-movement-unit"><span className="original-movement-cargo-icon"><LegacyGlyph kind="spyDrones"/></span><span>间谍无人机:</span><b>{movement.cargo.spyDrones}</b></div>:null}
      </> : <p>航行已结束，正在更新舰队资料。</p>}
      {error ? <p role="alert">{error}</p> : null}
    </div>
    <footer className="original-operation-footer">
      <button disabled={pending} onClick={props.onClose}><img src="/assets/preview-ui/movement/back.png" alt=""/>返回</button>
      {movement && selected.length > 1 && selected.every(row => row.kind !== "return") && selected.some(isRecallable)
        ? <button aria-label="取消整批航行" disabled={pending} onClick={() => void recall()}>{pending ? "正在取消" : "取消整批"}<img src="/assets/preview-ui/movement/cancel.png" alt=""/></button>
        : movement && selected.length === 1 && (movement.kind === "exploration" ? !projection?.completed : isRecallable(movement))
        ? movement.kind === "exploration"
          ? <button onClick={props.onScan}>任务中心<LegacyGlyph kind="arrow" /></button>
          : <button aria-label={movement.batchId?'取消整批航行':'取消航行'} disabled={pending} onClick={() => void recall()}>{pending ? "正在召回" : movement.batchId?'取消整批':'取消'}<img src="/assets/preview-ui/movement/cancel.png" alt=""/></button>
        : null}
    </footer>
  </div>;
}
