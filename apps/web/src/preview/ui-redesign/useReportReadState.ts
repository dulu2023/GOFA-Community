import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {ReportReadStateSchema} from '@gofa/contracts';
import type {ApiClient} from '../../api/client.js';

export function useReportReadState(client:ApiClient,viewerId:string,refreshSignal:unknown){
 const [unreadIds,setUnreadIds]=useState<ReadonlySet<string>>(new Set());
 const [error,setError]=useState('');
 const epoch=useRef(0),request=useRef(0);
 const binding=useMemo(()=>({client,viewerId}),[client,viewerId]);
 const current=useRef<typeof binding|null>(binding);
 useLayoutEffect(()=>{current.current=binding;epoch.current++;setUnreadIds(new Set());setError('');return()=>{current.current=null;epoch.current++;};},[binding]);
 const refresh=useCallback(async()=>{
  if(current.current!==binding)return;
  const generation=epoch.current,id=++request.current;
  try{
   const payload=ReportReadStateSchema.parse(await client.query('/api/reports/read-state'));
   if(current.current===binding&&epoch.current===generation&&id===request.current){setUnreadIds(new Set(payload.unreadIds));setError('');}
  }catch{if(current.current===binding&&epoch.current===generation&&id===request.current)setError('未读状态读取失败');}
 },[binding,client]);
 const markRead=useCallback(async(reportId:string)=>{
  if(current.current!==binding)return;
  const generation=epoch.current;
  await client.command(`/api/reports/${encodeURIComponent(reportId)}/read`,{});
  if(current.current!==binding||epoch.current!==generation)return;
  // Invalidate a read that started before the acknowledged write.
  ++request.current;
  setUnreadIds(previous=>{const next=new Set(previous);next.delete(reportId);return next;});
 },[binding,client]);
 useEffect(()=>{
  void refresh();const wake=()=>{if(document.visibilityState!=='hidden')void refresh();};
  const timer=setInterval(wake,120000);
  window.addEventListener('focus',wake);document.addEventListener('visibilitychange',wake);
  return()=>{clearInterval(timer);window.removeEventListener('focus',wake);document.removeEventListener('visibilitychange',wake);};
 },[refresh,refreshSignal]);
 return {unreadIds,markRead,refresh,error};
}
