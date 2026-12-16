import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {ApiClient} from '../../api/client.js';
type Attention={planetWork:boolean;allianceRequests:boolean};
const empty:Attention={planetWork:false,allianceRequests:false};
export function useHudAttention(client:ApiClient,viewerId:string,refreshSignal:unknown){
 const [state,setState]=useState(empty),sequence=useRef(0);
 const binding=useMemo(()=>({client,viewerId}),[client,viewerId]),active=useRef<typeof binding|null>(binding);
 useLayoutEffect(()=>{active.current=binding;++sequence.current;setState(empty);return()=>{active.current=null;++sequence.current;};},[binding]);
 const refresh=useCallback(async()=>{
  if(active.current!==binding)return;
  const request=++sequence.current;
  try{
   const value=await client.query<Attention>('/api/hud-attention',{cache:'no-store'});
   if(active.current===binding&&request===sequence.current&&typeof value.planetWork==='boolean'&&typeof value.allianceRequests==='boolean')setState(value);
  }catch{/* Keep the last authoritative state during transient disconnects. */}
 },[binding,client]);
 useEffect(()=>{
  void refresh();const wake=()=>{if(document.visibilityState!=='hidden')void refresh();};
  const timer=setInterval(wake,90000);window.addEventListener('focus',wake);document.addEventListener('visibilitychange',wake);
  return()=>{clearInterval(timer);window.removeEventListener('focus',wake);document.removeEventListener('visibilitychange',wake);};
 },[refresh,refreshSignal]);
 return {...state,refresh};
}
