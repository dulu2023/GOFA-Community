import type {CSSProperties,ReactNode} from "react";
import {Ship} from "lucide-react";
import {battleWindowAt} from '@gofa/domain';
import {BattleTime} from './BattleTime.js';
import {LegacyGlyph} from "./LegacyGlyph.js";
import {Title} from "./LegacyPanelChrome.js";
import {MetricIcon} from "./OriginalLoadout.js";
import {FleetInsignia} from "./LegacyFleetListRows.js";
import {UnitBadge} from './LegacyCampaignReports.js';
import {liveShipModels} from './live-battle-data.js';
import {arrivalTimeLabel,durationLabel} from "./operation-time.js";
import "./live-dispatch-summary.css";
import "./original-loadout.css";

// Chinese client: 040.taskshiptosend.bmp. Data and commands remain authoritative.
export function LiveDispatchSummary({name, level, image, stone, action, battle=false, duration, now, speed, speedLabel, onSpeed, hangar, cargo, batch, children, onBack, onSend, onClose, busy, locked=false, disabled=false, retry=false}: {
  name:string; level?:string; image?:string; action:string; duration:number; now:number; speed:number; onSpeed?(speed:number):void;
  speedLabel?:string; stone?:"redGodstone"|"blueGodstone"|"yellowGodstone"|null;
  battle?:boolean;
  hangar?:[number,number]; cargo?:[number,number]; children?:ReactNode;
  batch?:{fleetCount:number;minimumDuration:number;syncArrival:boolean;onSync(value:boolean):void;ships:Record<string,number>;cargo:{metal:number;gas:number;crystal:number;troops:number;spyDrones:number}};
  onBack():void; onSend():void; onClose():void; busy:boolean; locked?:boolean; disabled?:boolean; retry?:boolean;
}) {
  const asset=(name:string)=>`/assets/preview-ui/carrier-controls/${name==='confirm'?'dispatch-confirm.png':`${name}.svg`}`;
  return <div className={`legacy-panel-content live-dispatch-summary live-operation-detail${batch?' live-dispatch-summary--batch':''}`}>
    <Title icon={Ship} title="派遣舰队" onClose={()=>{if(!busy)onClose();}}/>
    <div className="live-operations-body">
      {!batch?<>
      <div className="live-dispatch-summary__fleet"><span className="live-dispatch-summary__vessel">{image?<img className="live-dispatch-summary__hull" src={image} alt="航母"/>:<LegacyGlyph kind="carrier" size={60}/>}{stone?<svg className="live-dispatch-summary__stone" role="img" aria-label={{redGodstone:"红色神石",blueGodstone:"蓝色神石",yellowGodstone:"黄色神石"}[stone]} viewBox="0 0 24 28" style={{color:{redGodstone:"#ff162b",blueGodstone:"#009fec",yellowGodstone:"#f2f000"}[stone]}}><path fill="currentColor" d="m7 1 4 8H3l4-8Zm11 2 5 10h-8l3-10Zm-6 9 6 14H3l9-14Z"/></svg>:null}</span><FleetInsignia/><div><strong>{name}</strong>{level?<small>{level}</small>:null}</div></div>
      </>:<div className="live-dispatch-summary__line"><span>航母飞船数量:</span><LegacyGlyph kind="carrier"/><div className="live-dispatch-summary__capacity"><b>{batch.fleetCount}</b><meter aria-label="航母飞船数量" min={0} max={Math.max(1,batch.fleetCount)} value={batch.fleetCount}/></div></div>}
      {hangar?<div className="live-dispatch-summary__line"><span>机库空间:</span><MetricIcon cargo={false}/><div className="live-dispatch-summary__capacity"><b>{hangar.map(n=>n.toLocaleString()).join("/")}</b><meter aria-label="机库空间" min={0} max={Math.max(1,hangar[1])} value={hangar[0]}/></div></div>:null}
      {cargo?<div className="live-dispatch-summary__line"><span>货物空间:</span><MetricIcon cargo/><div className="live-dispatch-summary__capacity"><b>{cargo.map(n=>n.toLocaleString()).join("/")}</b><meter aria-label="货物空间" min={0} max={Math.max(1,cargo[1])} value={cargo[0]}/></div></div>:null}
      <div className="live-dispatch-summary__line"><span>行动:</span><strong>{action}</strong></div>
      {battle?<div className="live-dispatch-summary__line live-dispatch-summary__battle"><span>下场战役:</span><BattleTime at={battleWindowAt(now+(batch?.minimumDuration??duration))} end={battleWindowAt(now+duration)} now={now}/></div>:null}
      <div className="live-dispatch-summary__time"><output aria-label="航行耗时">{batch&&batch.minimumDuration!==duration?`${durationLabel(batch.minimumDuration)} - `:''}{durationLabel(duration)}</output>
        {onSpeed?<div className="live-dispatch-summary__slider"><button aria-label="降低速度" disabled={busy||locked||speed<=1} onClick={()=>onSpeed(Math.max(1,speed-1))}><img src={asset("loadout-minus")} alt=""/></button><input aria-label="派遣速度" style={{"--speed-fill":`${(speed-1)*100/99}%`} as CSSProperties} type="range" min={1} max={100} value={speed} disabled={busy||locked} onChange={e=>onSpeed(Number(e.target.value))}/><button aria-label="提高速度" disabled={busy||locked||speed>=100} onClick={()=>onSpeed(Math.min(100,speed+1))}><img src={asset("loadout-plus")} alt=""/></button></div>:null}
      </div>
      {batch?<div className="live-dispatch-summary__line dispatch-arrival-switch"><span>{batch.syncArrival?'联合抵达':'偏移抵达'}</span><button role="switch" aria-label="偏移抵达" aria-checked={!batch.syncArrival} className={`legacy-fleet-switch-track${!batch.syncArrival?' is-group':''}`} disabled={busy||locked} onClick={()=>batch.onSync(!batch.syncArrival)}><i/></button></div>:<div className="live-dispatch-summary__line"><span>速度:</span><strong>{speedLabel??`${speed}%`}</strong></div>}
      <div className="live-dispatch-summary__line"><span>服务器 - 时间:</span><strong>{new Date(now).toLocaleTimeString("zh-CN",{hour12:false})}</strong></div>
      <div className="live-dispatch-summary__line"><span>预计到达时间:</span><strong>{batch&&batch.minimumDuration!==duration?`${arrivalTimeLabel(now+batch.minimumDuration,now)} - `:''}{arrivalTimeLabel(now+duration,now)}</strong></div>
      {batch?<>
       <h3 className="dispatch-cargo-heading">船舶 <MetricIcon cargo={false}/></h3>
       {Object.entries(batch.ships).filter(([,count])=>count>0).map(([key,count])=>{const model=liveShipModels.find(m=>m[0]===key);return <div className="original-movement-unit" key={key}><UnitBadge kind={model?.[2]??'carrier'} tier={model?.[3]??1}/><span>{model?.[1]??key}:</span><b>{count.toLocaleString('en-US')}</b></div>;})}
       <h3 className="dispatch-cargo-heading">货物 <MetricIcon cargo/></h3>
       {(['metal','gas','crystal','troops','spyDrones'] as const).filter(key=>batch.cargo[key]>0).map(key=><div className="original-movement-unit" key={key}><span className="original-movement-cargo-icon"><LegacyGlyph kind={key}/></span><span>{{metal:'金属',gas:'燃气',crystal:'水晶',troops:'军队',spyDrones:'间谍无人机'}[key]}:</span><b>{batch.cargo[key].toLocaleString('en-US')}</b></div>)}
      </>:null}
      {children}
    </div>
    <footer className="live-dispatch-summary__footer"><button disabled={busy||locked} onClick={onBack}><img src={asset("previous")} alt=""/>返回</button><button disabled={busy||disabled} onClick={onSend}>{busy?"派遣中":retry?"重试派遣":"发送"}<img src={asset("confirm")} alt=""/></button></footer>
  </div>;
}
