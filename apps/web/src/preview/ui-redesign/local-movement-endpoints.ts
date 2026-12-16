import type {OwnFleetMovement} from '@gofa/contracts';

export function localMovementEndpoints(movement:OwnFleetMovement,index:number,systemId:string,planetIds:readonly string[]){
  const legs=movement.travelPlan.legs,leg=legs[index];
  if(!leg||leg.mode!=='local'||leg.fromSystemId!==systemId||leg.toSystemId!==systemId)return null;
  const local=(id:string|null|undefined)=>id&&planetIds.includes(id)?id:null;
  const previous=legs[index-1];
  // Reversed multi-leg routes erase relay IDs in the existing contract. Keep
  // those segments off the local overlay rather than inventing a solar endpoint.
  if(movement.kind==='return'&&legs.length>1&&!leg.viaPlanetId)return null;
  const from=index===0?local(movement.originPlanetId):previous?.mode==='jump'?local(previous.viaPlanetId):null;
  const to=local(leg.viaPlanetId)??(index===legs.length-1?local(movement.targetPlanetId):null);
  if(!from&&!to)return null;
  return {from,to};
}
