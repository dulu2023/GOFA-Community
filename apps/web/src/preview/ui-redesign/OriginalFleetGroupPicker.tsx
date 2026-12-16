import {useEffect,useRef,useState} from 'react';
import {Info,Pencil,Plus} from 'lucide-react';
import {FleetGroupMembershipResultSchema,type FleetGroup} from '@gofa/contracts';
import type {ApiClient} from '../../api/client.js';
import {Title} from './LegacyPanelChrome.js';
import './original-operation-controls.css';

const controls='/assets/preview-ui/carrier-controls/';
export function OriginalFleetGroupPicker({client,fleetId,fleetIds,groups,onChanged,onClose,onEdit,onCreate}:{client:ApiClient;fleetId?:string;fleetIds?:string[];groups:readonly FleetGroup[];onChanged():void;onClose():void;onEdit(group:FleetGroup):void;onCreate?():void}){
 const ids=fleetIds??(fleetId?[fleetId]:[]);
 const initialGroups=new Set(ids.map(id=>groups.find(g=>g.fleetIds.includes(id))?.id??null));
 const mixed=initialGroups.size>1;
 const initial=mixed?null:initialGroups.values().next().value??null;
 const [selected,setSelected]=useState<string|null>(initial),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const pending=useRef(false),active=useRef(true);
 useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
 const save=async()=>{
  if(pending.current)return;pending.current=true;setBusy(true);setError('');
  try{if(ids.length===1)FleetGroupMembershipResultSchema.parse(await client.putCommand(`/api/fleets/${encodeURIComponent(ids[0]!)}/group`,{groupId:selected}));else FleetGroupMembershipResultSchema.array().parse(await client.putCommand('/api/fleet-group-memberships',{fleetIds:ids,groupId:selected}));if(active.current){onChanged();onClose();}}
  catch(cause){if(active.current)setError(cause instanceof Error?cause.message:'更改集群失败');}
  finally{pending.current=false;if(active.current)setBusy(false);}
 };
 return <div className="original-operation-backdrop"><section className="original-group-picker" role="dialog" aria-modal="true" aria-label="更改航母飞船集群">
  <Title icon={Info} title="更改航母飞船集群" onClose={()=>{if(!busy)onClose();}}/>
  <div className="original-group-options-scroll"><fieldset className="original-group-options" disabled={busy}><legend className="sr-only">选择集群</legend>
   {[{id:null,name:'无集群'},...groups].map(group=><div className="original-group-option" key={group.id??'none'}>
    <label><input type="radio" name="carrier-group" aria-label={group.name} checked={selected===group.id} onChange={()=>setSelected(group.id)}/><span>{group.id?`添加至：“${group.name}”`:group.name}</span></label>
    {group.id?<button className="original-small-ring" aria-label={`编辑 ${group.name}`} onClick={()=>onEdit(groups.find(g=>g.id===group.id)!)}><Pencil/></button>:null}
   </div>)}
   {onCreate?<div className="original-group-option"><button className="original-group-create" type="button" onClick={onCreate}><span className="original-small-ring"><Plus/></span>创建集群</button></div>:null}
  </fieldset></div>
  {error?<p role="alert" className="live-operations-error">{error}</p>:null}
  <footer className="original-operation-footer"><button disabled={busy} onClick={onClose}><img src={`${controls}cancel.svg`} alt=""/>取消</button><button disabled={busy||!ids.length||(!mixed&&selected===initial)} onClick={()=>void save()}>确认<img src={`${controls}confirm.svg`} alt=""/></button></footer>
 </section></div>;
}
