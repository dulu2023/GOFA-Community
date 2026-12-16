import type {OwnFleetMovement} from "@gofa/contracts";
import {projectMovementAt} from "../../features/fleet-movement/movement-time.js";
import {orbitFor,projectSystemPoint,type SystemCamera,type SystemViewport} from "./system-camera.js";
import {LegacyGlyph} from "./LegacyGlyph.js";
import {durationLabel} from "./operation-time.js";
import {localMovementEndpoints} from "./local-movement-endpoints.js";
import {movementHeading} from "./movement-heading.js";
import {coincidentMovementKey} from "./live-movement-data.js";

export function LiveSystemRoutes({systemId,planetIds,movements,now,camera,viewport,fleetNames,onSelect}:{systemId:string;planetIds:readonly string[];movements:readonly OwnFleetMovement[];now:number;camera:SystemCamera;viewport:SystemViewport;fleetNames?:ReadonlyMap<string,string>;onSelect(id:string):void}){
  const position=(id:string|null)=>{const index=planetIds.indexOf(id??"");return index<0?{radius:0,angle:0}:orbitFor(index,planetIds.length);};
  const rows=movements.flatMap(m=>{
    const state=projectMovementAt(m,now),leg=state.activeLeg;
    const endpoints=localMovementEndpoints(m,state.activeLegIndex,systemId,planetIds);
    if(!endpoints)return [];
    const from=position(endpoints.from),to=position(endpoints.to);
    const mix=(t:number)=>{
      const x=from.radius*Math.cos(from.angle*Math.PI/180)*(1-t)+to.radius*Math.cos(to.angle*Math.PI/180)*t;
      const y=from.radius*Math.sin(from.angle*Math.PI/180)*(1-t)+to.radius*Math.sin(to.angle*Math.PI/180)*t;
      return projectSystemPoint({radius:Math.hypot(x,y),angle:Math.atan2(y,x)*180/Math.PI},camera,viewport);
    };
    const start=mix(leg.startProgress),end=mix(leg.endProgress),point=mix(state.legProgress);
    return point.visible?[{movement:m,state,start,end,point}]:[];
  });
  const grouped=new Map<string,{row:typeof rows[number];count:number}>();
  for(const row of rows){const key=coincidentMovementKey(row.movement),found=grouped.get(key);if(found)found.count++;else grouped.set(key,{row,count:1});}
  const markers=[...grouped.values()];
  return <div className="live-system-routes" onPointerDown={e=>e.stopPropagation()}>
    <svg viewBox={`0 0 ${viewport.width} ${viewport.height}`} aria-hidden="true">{markers.filter(({row:r})=>r.start.visible&&r.end.visible).map(({row:r})=><path style={{stroke:r.movement.kind==="attack"?"#ff3434":"#48f600"}} key={r.movement.orderId} d={`M${r.start.x},${r.start.y} L${r.end.x},${r.end.y}`}/>)}</svg>
    {markers.map(({row:r,count})=><button key={r.movement.orderId} className="live-system-route-marker" style={{left:r.point.x,top:r.point.y,color:r.movement.kind==="attack"?"#ff3434":"#48f600"}} aria-label={`航行 ${count>1?`${count} 支舰队`:fleetNames?.get(r.movement.fleetId)??"舰队"}`} onClick={()=>onSelect(r.movement.orderId)}><span className="legacy-movement-disc" style={{transform:`rotate(${movementHeading(r.start,r.end)}deg)`}}><LegacyGlyph kind="carrier" size={28}/></span><span>{count>1?`${count} 支舰队`:fleetNames?.get(r.movement.fleetId)??"舰队"}<small>{r.state.completed?"等待结算":durationLabel(r.state.remainingMs)}</small></span></button>)}
  </div>;
}
