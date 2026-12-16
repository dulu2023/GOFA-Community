import {useEffect} from "react";
import type {ApiClient} from "../../api/client.js";

/** Real page entry and trusted input only; timers/notifications/polling cannot
 * keep an abandoned tab active and exempt it from Void's inactivity policy. */
export function usePlayerActivity(client:ApiClient,playerId:string){
 useEffect(()=>{
  let lastSent=-Infinity;
  let pending=false;
  const record=(event?:Event)=>{
   if(event&&!event.isTrusted)return;
   if(document.visibilityState==="hidden"||pending||Date.now()-lastSent<300_000)return;
   pending=true;
   void client.command("/api/player-activity",{}).then(()=>{lastSent=Date.now();}).catch(()=>{}).finally(()=>{pending=false;});
  };
  record();
  document.addEventListener("pointerdown",record,{passive:true});
  document.addEventListener("keydown",record);
  return()=>{document.removeEventListener("pointerdown",record);document.removeEventListener("keydown",record);};
 },[client,playerId]);
}
