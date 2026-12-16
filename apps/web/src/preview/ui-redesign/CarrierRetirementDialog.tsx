import {useRef,useState} from 'react';
import {FleetRetirementManifestSchema,FleetRetireReceiptSchema,type Fleet} from '@gofa/contracts';
import {ApiError,type ApiClient} from '../../api/client.js';
import {carrierName} from './live-ui-data.js';
import {liveShipModels} from './live-battle-data.js';
const shipLabel=(model:string)=>liveShipModels.find(row=>row[0]===model)?.[1]??model;
import './original-carrier-info.css';

export function CarrierRetirementDialog({client,fleet,onClose,onRetired}:{client:ApiClient;fleet:Fleet;onClose():void;onRetired():void}){
 const [request]=useState(()=>({idempotencyKey:crypto.randomUUID(),confirmed:true as const,expected:FleetRetirementManifestSchema.strip().parse(fleet)}));
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const serial=useRef(false);
 const send=async()=>{
  if(serial.current)return;serial.current=true;setBusy(true);setError('');
  try{FleetRetireReceiptSchema.parse(await client.command(`/api/fleets/${encodeURIComponent(fleet.id)}/retire`,request));onRetired();}
  catch(cause){setError(cause instanceof ApiError&&cause.code==='FLEET_LOADOUT_VERSION_STALE'?'航母内容已经变化，请关闭确认框、刷新后重新核对删除清单。':cause instanceof Error?cause.message:'删除失败，请重试');}
  finally{serial.current=false;setBusy(false);}
 };
 const lost=request.expected;
 return <div className="original-carrier-info-backdrop"><section className="original-carrier-info carrier-retirement" role="dialog" aria-modal="true" aria-label="确认删除航母">
  <header><h2>删除 {carrierName(fleet)}</h2><button aria-label="取消删除航母" disabled={busy} onClick={onClose}><img src="/assets/preview-ui/carrier-controls/close.svg" alt=""/></button></header>
  <div className="carrier-retirement-body"><p>确认后，航母及以下全部舰船和载荷将永久损失，无法撤销，也不会返还资源或神石。</p><dl><dt>航母</dt><dd>{carrierName(fleet)} · 级别 {lost.carrierLevel}</dd><dt>强化神石</dt><dd>{lost.carrierGodstoneType?{redGodstone:'红色神石',yellowGodstone:'黄色神石',blueGodstone:'蓝色神石'}[lost.carrierGodstoneType]:'无'}</dd>{Object.entries(lost.ships).filter(([,count])=>count>0).map(([model,count])=><div className="carrier-retirement-entry" key={model}><dt>{shipLabel(model)}</dt><dd>{count.toLocaleString('en-US')}</dd></div>)}<dt>地面部队</dt><dd>{lost.troops}</dd><dt>间谍无人机</dt><dd>{lost.spyDrones??0}</dd>{(['metal','gas','crystal'] as const).map(key=><div className="carrier-retirement-entry" key={key}><dt>{{metal:'金属',gas:'燃气',crystal:'水晶'}[key]}</dt><dd>{lost.cargo[key].toLocaleString('en-US')}</dd></div>)}</dl>{error?<p role="alert">{error}</p>:null}</div>
  <footer><button disabled={busy} onClick={onClose}>取消</button><button disabled={busy} onClick={()=>void send()}>{busy?'删除中':'确认删除航母及全部载荷'}</button></footer>
 </section></div>;
}
