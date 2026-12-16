import {useEffect, useRef, useState} from "react";
import {Satellite} from "lucide-react";
import {EspionageOrderSchema, EspionageSourceSnapshotSchema, type EspionageSourceSnapshot, type EspionageOrderRequest} from "@gofa/contracts";
import {espionagePreview} from "@gofa/domain";
import type {ApiClient} from "../../api/client.js";
import {Title} from "./LegacyPanelChrome.js";
import {OriginalQuantityControl} from "./OriginalQuantityControl.js";
import "./original-operation-controls.css";

export function LiveEspionagePanel({client, targetId, targetName, onChanged, onClose, onNotice}: {client: ApiClient; targetId: string; targetName: string; onChanged(): void; onClose(): void; onNotice?(message:string):void}) {
  const [snapshot, setSnapshot] = useState<EspionageSourceSnapshot | null>(null);
  const [sourceId, setSourceId] = useState("");
  const [count, setCount] = useState(1), [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const request = useRef<EspionageOrderRequest | null>(null), active = useRef(true), serial = useRef(false);
  useEffect(() => {active.current=true; return () => {active.current=false;};}, []);
  useEffect(() => {
    let current = true; setSnapshot(null); setError("");
    void client.query<unknown>(`/api/espionage/sources?${new URLSearchParams({targetPlanetId:targetId})}`).then(EspionageSourceSnapshotSchema.parse).then(data => {
      if (!current) return;
      setSnapshot(data);
      const source = data.sources.find(s => s.sourcePlanetId === data.recommendedSourcePlanetId) ?? data.sources[0];
      setSourceId(source?.sourcePlanetId ?? ""); setCount(Math.min(20, source?.maxDispatchDrones ?? 1));
    }).catch(cause => {if (current) setError(cause instanceof Error ? cause.message : "侦察来源读取失败");});
    return () => {current=false;};
  }, [client, targetId, reload]);
  const source = snapshot?.sources.find(s => s.sourcePlanetId===sourceId);
  const preview = source && count > 0 ? espionagePreview({droneCount:count,attackerScanLevel:source.scanLevel,distanceEfficiencyPpm:source.distanceEfficiencyPpm}) : null;
  const send = async () => {
    if (!source || serial.current || count<1 || count>source.maxDispatchDrones) return;
    serial.current=true;setBusy(true);setError("");setSubmitted(true);
    request.current ??= {targetPlanetId:targetId,sourcePlanetId:source.sourcePlanetId,droneCount:count,idempotencyKey:globalThis.crypto.randomUUID()};
    try {EspionageOrderSchema.parse(await client.command("/api/espionage-orders",request.current));if(active.current){onNotice?.("间谍无人机已派遣");onChanged();onClose();}}
    catch(cause){if(active.current)setError(cause instanceof Error?cause.message:"侦察派遣失败");}
    finally{serial.current=false;if(active.current)setBusy(false);}
  };
  return <div className="legacy-panel-content live-operation-detail original-espionage"><Title icon={Satellite} title="派出间谍无人机" onClose={()=>{if(!busy)onClose();}}/>
    {error?<p className="live-operations-error" role="alert">{error}{!snapshot?<button onClick={()=>setReload(v=>v+1)}>重试</button>:null}</p>:null}
    <div className="live-operations-body"><h3>{targetName}</h3><fieldset className="live-espionage-sources" disabled={busy||submitted}><legend>选择扫描阵列</legend>{snapshot?.sources.map(s=><label key={s.sourcePlanetId}><input className="original-radio" type="radio" name="scan-source" checked={sourceId===s.sourcePlanetId} onChange={()=>{setSourceId(s.sourcePlanetId);setCount(n=>Math.min(n,s.maxDispatchDrones));}}/><span>{s.sourcePlanetName}<small>{s.sourceSystemName} · 扫描 {s.scanLevel} · 无人机 {s.availableDrones}</small></span></label>)}</fieldset>
    {!snapshot&&!error?<p role="status">正在读取扫描阵列</p>:null}{snapshot&&!snapshot.sources.length?<p>没有可用扫描阵列</p>:null}
    <h3>侦察无人机</h3><OriginalQuantityControl label="侦察无人机数量" value={count} max={source?.maxDispatchDrones??0} disabled={!source||busy||submitted} onChange={setCount}/>
    {preview?<><p>暴露风险：{{low:"低",medium:"中",high:"高"}[preview.riskBand]}</p><dl className="live-operations-facts">{preview.maximumCategories.map(category=><div style={{display:"contents"}} key={category}><dt>{{resources:"资源",buildings:"建筑",troops:"地面部队",carriers:"航母",ships:"舰船"}[category]}</dt><dd>最多 {preview.categoryCapacities[category]}</dd></div>)}</dl></>:null}</div>
    <footer className="original-operation-footer"><button disabled={busy} onClick={onClose}><img src="/assets/preview-ui/carrier-controls/cancel.svg" alt=""/>返回</button><button disabled={busy||!source||count<1||count>source.maxDispatchDrones} onClick={()=>void send()}>{submitted?"重试":"发送"}<img src="/assets/preview-ui/carrier-controls/confirm.svg" alt=""/></button></footer>
  </div>;
}
