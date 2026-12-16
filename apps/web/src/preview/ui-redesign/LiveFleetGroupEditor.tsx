import {useEffect, useRef, useState} from "react";
import {Ship} from "lucide-react";
import {FleetGroupMutationRequestSchema, FleetGroupSchema, type FleetGroup} from "@gofa/contracts";
import {ApiError, type ApiClient} from "../../api/client.js";
import {Title} from "./LegacyPanelChrome.js";
import "./original-operation-controls.css";
import "./live-operations.css";

export function LiveFleetGroupEditor({client, group, initialFleetIds, onChanged, onSaved, onClose}: {client:ApiClient;group?:FleetGroup;initialFleetIds?:string[];onChanged():void;onSaved():void;onClose():void}) {
  const [name,setName]=useState(group?.name??""),[ids]=useState(group?.fleetIds??initialFleetIds??[]);
  const [busy,setBusy]=useState(false),[error,setError]=useState("");const serial=useRef(false);
  const [uncertain,setUncertain]=useState(false);
  const active=useRef(true);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  // The server applies membership changes atomically, so editing can move a
  // fleet from another group without a transient conflict.
  const save=async(remove=false)=>{
    if(serial.current||uncertain)return;
    serial.current=true;setBusy(true);setError("");
    let creating=false;
    try {
      if(remove&&group)await client.deleteCommand(`/api/fleet-groups/${encodeURIComponent(group.id)}`);
      else {
        const body=FleetGroupMutationRequestSchema.parse({name,fleetIds:ids});
        creating=!group;
        FleetGroupSchema.parse(group?await client.putCommand(`/api/fleet-groups/${encodeURIComponent(group.id)}`,body):await client.command("/api/fleet-groups",body));
      }
      if(active.current){onChanged();onSaved();onClose();}
    }catch(cause){if(active.current){
      const unresolved=creating&&!(cause instanceof ApiError&&cause.status>=400&&cause.status<500);
      setUncertain(unresolved);
      setError(unresolved?"创建结果暂时无法确认，请返回舰队群列表核实后再操作。":cause instanceof Error?cause.message:"舰队群保存失败");
      onChanged();
    }}
    finally{serial.current=false;if(active.current)setBusy(false);}
  };
  return <div className="original-operation-backdrop"><section className="original-group-picker original-group-editor live-fleet-group-editor" role="dialog" aria-modal="true" aria-label={group?'编辑集群':'创建集群'}><Title icon={Ship} title={group?"编辑集群":"创建集群"} onClose={()=>{if(!busy)onClose();}}/>{error?<p role="alert" className="live-operations-error">{error}</p>:null}
    <div className="original-group-name-field"><label>集群名称:<input aria-label="舰队群名称" value={name} maxLength={24} disabled={busy} onChange={e=>setName(e.target.value)}/></label></div>
    <footer className="original-operation-footer"><button disabled={busy} onClick={onClose}><img src="/assets/preview-ui/carrier-controls/cancel.svg" alt=""/>取消</button>{group?<button disabled={busy} onClick={()=>void save(true)}>解散集群</button>:null}<button disabled={busy||uncertain||!name.trim()||!ids.length} onClick={()=>void save()}>确认<img src="/assets/preview-ui/carrier-controls/confirm.svg" alt=""/></button></footer>
  </section></div>;
}
