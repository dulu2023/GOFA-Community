import type {ConnectivityPort} from "../../api/connectivity.js";
import type {ReadDomain} from "../../api/client.js";

export type LiveRefreshGenerations={fleet:number;scan:number;report:number};
export function advanceLiveRefreshGenerations(state:LiveRefreshGenerations,target:keyof LiveRefreshGenerations):LiveRefreshGenerations{
 return {...state,[target]:state[target]+1};
}

type Refreshes={
 invalidate?(...domains:ReadDomain[]):void;
 invalidateDispatch?():void;
 fleets(entityIds:readonly string[]|null):void; scans():void; sector():void; system():void; planet(id:string|null):void;
 reports():void; mothership():void;
};
type RefreshTarget=Exclude<keyof Refreshes,"invalidate"|"invalidateDispatch">;
const NOTIFICATION_REFRESH_INTERVAL_MS=10_000;
const NOTIFICATION_REFRESH_JITTER_MS=2_000;
type VisibilityOptions={
 visible():boolean;
 onVisibilityChange(listener:()=>void):()=>void;
 random?():number;
};

const browserVisibility:VisibilityOptions={
 // Only the foreground window performs authoritative refreshes. Other visible
 // windows keep their queued invalidations and catch up once focused, instead
 // of multiplying every server event by the number of open game windows.
 visible:()=>typeof document==="undefined"||(document.visibilityState!=="hidden"&&document.hasFocus()),
 onVisibilityChange:listener=>{
  if(typeof document==="undefined")return()=>{};
  document.addEventListener("visibilitychange",listener);
  window.addEventListener("focus",listener);
  window.addEventListener("blur",listener);
  return()=>{
   document.removeEventListener("visibilitychange",listener);
   window.removeEventListener("focus",listener);
   window.removeEventListener("blur",listener);
  };
 }
};

// Group notification bursts, including reconnect's individual refresh targets.
// Cleanup drops queued work so an old identity cannot refresh a new session.
export function bindLiveRefresh(connectivity:ConnectivityPort,refresh:Refreshes,visibility:VisibilityOptions=browserVisibility){
 // Broadcast events reach every foreground client at almost the same instant.
 // Keep the first paint prompt, then give each mounted client a stable offset
 // so repeated full reads do not form a 10-second thundering herd.
 const notificationRefreshIntervalMs=NOTIFICATION_REFRESH_INTERVAL_MS
  +Math.floor(Math.min(1,Math.max(0,visibility.random?.()??Math.random()))*NOTIFICATION_REFRESH_JITTER_MS);
 const pending=new Set<RefreshTarget>();
 const pendingDomains=new Set<ReadDomain>();
 const planets=new Set<string|null>();
 let timer:ReturnType<typeof setTimeout>|undefined;
 let visibilityTimer:ReturnType<typeof setTimeout>|undefined;
 let scheduledAt:number|undefined;
 let pendingDueAt:number|undefined;
 let fleetDueAt:number|undefined;
 let scanDueAt:number|undefined;
 let planetDueAt:number|undefined;
 let fleetPending=false;
 let fleetFullRefresh=false;
 const fleetEntityIds=new Set<string>();
 let scanPending=false;
 let lastFleetRefreshAt=Number.NEGATIVE_INFINITY;
 let lastScanRefreshAt=Number.NEGATIVE_INFINITY;
 let lastPlanetRefreshAt=Number.NEGATIVE_INFINITY;
 const deliver=(targets:RefreshTarget[],fleet:boolean,fleetIds:readonly string[]|null,scan:boolean,planet:boolean,planetId:string|null)=>{
  if(!fleet&&!scan&&!planet&&targets.length===0)return;
  refresh.invalidate?.(...pendingDomains);pendingDomains.clear();
  if(fleet||planet||targets.includes("mothership"))refresh.invalidateDispatch?.();
  if(fleet)refresh.fleets(fleetIds);
  if(scan)refresh.scans();
  if(planet){
   if(planetId===null){refresh.sector();refresh.system();}
   refresh.planet(planetId);
  }
  for(const target of targets){
   if(target!=="fleets"&&target!=="scans"&&target!=="planet"&&(!planet||planetId!==null||(target!=="sector"&&target!=="system")))refresh[target]();
  }
 };
 const schedule=()=>{
  if(!visibility.visible()||visibilityTimer!==undefined)return;
  const due=[pending.size>0?pendingDueAt:undefined,fleetPending?fleetDueAt:undefined,scanPending?scanDueAt:undefined,planets.size>0?planetDueAt:undefined]
   .filter((value):value is number=>value!==undefined);
  if(due.length===0)return;
  const next=Math.min(...due);
  if(timer!==undefined&&scheduledAt!==undefined&&scheduledAt<=next)return;
  clearTimeout(timer);scheduledAt=next;
  timer=setTimeout(flushDue,Math.max(0,next-Date.now()));
 };
 const flushDue=()=>{
  timer=undefined;scheduledAt=undefined;
  if(!visibility.visible())return;
  const now=Date.now();
  const targets=pendingDueAt!==undefined&&pendingDueAt<=now?[...pending]:[];
  if(targets.length>0){pending.clear();pendingDueAt=undefined;}
  const fleet=fleetPending&&fleetDueAt!==undefined&&fleetDueAt<=now;
  const fleetIds=fleet?(fleetFullRefresh?null:[...fleetEntityIds]):[];
  if(fleet){fleetPending=false;fleetDueAt=undefined;fleetFullRefresh=false;fleetEntityIds.clear();lastFleetRefreshAt=now;}
  const scan=scanPending&&scanDueAt!==undefined&&scanDueAt<=now;
  if(scan){scanPending=false;scanDueAt=undefined;lastScanRefreshAt=now;}
  const planet=planets.size>0&&planetDueAt!==undefined&&planetDueAt<=now;
  const planetId=planet&&planets.size===1?[...planets][0]!:null;
  if(planet){planets.clear();planetDueAt=undefined;lastPlanetRefreshAt=now;}
  deliver(targets,fleet,fleetIds,scan,planet,planetId);
  schedule();
 };
 const enqueueScan=()=>{
  pendingDomains.add("scan");
  scanPending=true;
  if(!visibility.visible()||visibilityTimer!==undefined)return;
  if(scanDueAt!==undefined)return;
  const elapsed=Date.now()-lastScanRefreshAt;
  // A mission transition can arrive once per stage for many missions at the
  // same instant. Keep the first state paint prompt, then collapse the burst
  // so the client does not repeatedly download the complete mission archive.
  const delay=Math.max(32,notificationRefreshIntervalMs-elapsed);
  scanDueAt=Date.now()+delay;schedule();
 };
 const enqueueFleet=(entityId:string|null)=>{
  pendingDomains.add("fleet");pendingDomains.add("planet");
  if(entityId===null){fleetFullRefresh=true;fleetEntityIds.clear();}
  else if(!fleetFullRefresh)fleetEntityIds.add(entityId);
  fleetPending=true;
  if(!visibility.visible()||visibilityTimer!==undefined)return;
  if(fleetDueAt!==undefined)return;
  const elapsed=Date.now()-lastFleetRefreshAt;
  // A large loadout edit can emit one event per carrier. Keep the first paint
  // responsive, then cap full roster reloads while that burst is still active.
  const delay=Math.max(32,notificationRefreshIntervalMs-elapsed);
  fleetDueAt=Date.now()+delay;schedule();
 };
 const enqueuePlanet=(id:string|null)=>{
  pendingDomains.add("planet");pendingDomains.add("map");
  planets.add(id);
  if(planets.has(null)||planets.size>1){pending.delete("sector");pending.delete("system");}
  if(pending.size===0)pendingDueAt=undefined;
  if(!visibility.visible()||visibilityTimer!==undefined)return;
  if(planetDueAt!==undefined)return;
  const elapsed=Date.now()-lastPlanetRefreshAt;
  const delay=Math.max(32,notificationRefreshIntervalMs-elapsed);
  planetDueAt=Date.now()+delay;schedule();
 };
 const enqueue=(targets:RefreshTarget[],domains:ReadDomain[]=[])=>{
  domains.forEach(domain=>pendingDomains.add(domain));
  targets.forEach(target=>target==="fleets"?enqueueFleet(null):target==="scans"?enqueueScan():pending.add(target));
  if(pending.size===0)return;
  if(!visibility.visible()||visibilityTimer!==undefined)return;
  pendingDueAt??=Date.now()+32;schedule();
 };
 const wake=()=>{
  if(!visibility.visible()||visibilityTimer!==undefined)return;
  const hasPlanet=planets.size>0;
  if(!fleetPending&&!scanPending&&!hasPlanet&&pending.size===0)return;
  clearTimeout(timer);timer=undefined;scheduledAt=undefined;
  visibilityTimer=setTimeout(()=>{
   visibilityTimer=undefined;
   if(!visibility.visible())return;
   const targets=[...pending];
   const fleet=fleetPending;
   const fleetIds=fleet?(fleetFullRefresh?null:[...fleetEntityIds]):[];
   fleetPending=false;fleetDueAt=undefined;fleetFullRefresh=false;fleetEntityIds.clear();
   const scan=scanPending;scanPending=false;scanDueAt=undefined;
   const planetId=planets.size===1?[...planets][0]!:null;
   const planet=planets.size>0;planets.clear();planetDueAt=undefined;pending.clear();pendingDueAt=undefined;
   const now=Date.now();if(fleet)lastFleetRefreshAt=now;if(scan)lastScanRefreshAt=now;if(planet)lastPlanetRefreshAt=now;
   deliver(targets,fleet,fleetIds,scan,planet,planetId);
   schedule();
  },32);
 };
 const visibilityChanged=()=>{
  if(!visibility.visible()){
   clearTimeout(timer);timer=undefined;scheduledAt=undefined;
   return;
  }
  wake();
 };
 const invalidate=connectivity.onInvalidation(event=>{
  if(event.type==="planet.changed"){enqueuePlanet(event.entityId);}
  if(event.type==="fleet.changed")enqueueFleet(event.entityId);
  if(event.type==="scan.changed")enqueue(["scans"],["scan"]);
  if(event.type==="report.created")enqueue(["reports"],["reports"]);
  if(event.type==="mothership.changed")enqueue(["mothership"],["mothership","fleet","planet"]);
 });
 const reconnect=connectivity.onRefresh(target=>{
  if(target==="resync"){
   // A reconnect may follow events that were missed while the socket was
   // offline. Authoritative resync must not inherit a notification cooldown.
   fleetDueAt=undefined;scanDueAt=undefined;planetDueAt=undefined;
   lastFleetRefreshAt=Number.NEGATIVE_INFINITY;
   lastScanRefreshAt=Number.NEGATIVE_INFINITY;
   lastPlanetRefreshAt=Number.NEGATIVE_INFINITY;
   enqueue(["fleets","scans","sector","system","reports","mothership"],["fleet","scan","map","planet","reports","mothership"]);
   enqueuePlanet(null);return;
  }
  if(target==="fleets")enqueue(["fleets"]);
  if(target==="scan-missions")enqueue(["scans"],["scan"]);
  if(target==="selected-system")enqueue(["sector","system"],["map"]);
  if(target==="selected-planet")enqueuePlanet(null);
  if(target==="report-count")enqueue(["reports"],["reports"]);
  if(target==="mothership")enqueue(["mothership"],["mothership"]);
 });
 const removeVisibility=visibility.onVisibilityChange(visibilityChanged);
 return()=>{invalidate();reconnect();removeVisibility();clearTimeout(timer);clearTimeout(visibilityTimer);pending.clear();pendingDomains.clear();planets.clear();fleetEntityIds.clear();};
}
