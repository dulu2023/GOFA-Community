import type {OwnFleetMovement} from "@gofa/contracts";
import {projectMovementAt} from "../../features/fleet-movement/movement-time.js";
import {movementHeading} from "./movement-heading.js";
type Point={x:number;y:number};
type System=Point&{id:string};
export function coincidentMovementKey(movement:OwnFleetMovement){
 return JSON.stringify([movement.batchId??null,movement.kind,movement.originPlanetId,movement.targetPlanetId,movement.submittedAt,movement.dueAt,movement.travelPlan.legs]);
}
export function mapMovementMarkers(movements:readonly OwnFleetMovement[],systems:readonly System[],now:number){
 const byId=new Map(systems.map(s=>[s.id,s]));
 const markers=new Map<string,{id:string;kind:OwnFleetMovement["kind"];orderIds:string[];fleetIds:string[];x:number;y:number;heading:number;remainingMs:number;completed:boolean;lines:{from:Point;to:Point}[]}>();
 const mix=(a:Point,b:Point,t:number)=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
 for(const movement of movements){
  if(movement.travelPlan.legs.every(leg=>leg.fromSystemId===leg.toSystemId))continue;
  const projection=projectMovementAt(movement,now);
  const from=byId.get(projection.activeLeg.fromSystemId),to=byId.get(projection.activeLeg.toSystemId);
  if(!from||!to)continue;
  const point=mix(from,to,projection.legProgress);
  // A batch is a cancellation unit, not necessarily a single moving position.
  const key=coincidentMovementKey(movement);
  const existing=markers.get(key);
  if(existing){existing.orderIds.push(movement.orderId);existing.fleetIds.push(movement.fleetId);continue;}
  const lines=movement.travelPlan.legs.flatMap(leg=>{const a=byId.get(leg.fromSystemId),b=byId.get(leg.toSystemId);return a&&b?[{from:mix(a,b,leg.startProgress),to:mix(a,b,leg.endProgress)}]:[];});
  markers.set(key,{id:movement.orderId,kind:movement.kind,orderIds:[movement.orderId],fleetIds:[movement.fleetId],...point,heading:movementHeading(mix(from,to,projection.activeLeg.startProgress),mix(from,to,projection.activeLeg.endProgress)),remainingMs:projection.remainingMs,completed:projection.completed,lines});
 }
 return [...markers.values()];
}
