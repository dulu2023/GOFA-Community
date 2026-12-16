import {useEffect,useRef,useState} from 'react';
import {readLiveScanMissionSummary,type LiveScanMissionSummary} from '../../features/scan/scan-mission-api.js';
import type {ApiClient} from '../../api/client.js';

const retryDelays=[3_000,5_000,10_000,30_000,60_000] as const;
type LiveScanMissionState=Omit<LiveScanMissionSummary,'revision'>&{revision?:string};
const emptySummary:LiveScanMissionState={dispatchableCount:0,active:[],nextTransitionAt:null};

export function useLiveScanMissions(client:ApiClient,viewerId:string,refreshSignal:unknown){
 const [summary,setSummary]=useState<LiveScanMissionState>(emptySummary);
 const [error,setError]=useState('');
 const requestNotificationRefresh=useRef<()=>void>(()=>undefined);
 const observedRefreshSignal=useRef(refreshSignal);

 useEffect(()=>{
  let mounted=true;
  let inflight=false;
  let queued=false;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let scheduledAt:number|undefined;
  let visibilityDirty=false;
  let lastWakeAt=Number.NEGATIVE_INFINITY;
  let overdueFingerprint='';
  let overdueRetryStep=0;
  let failureRetryStep=0;
  setSummary(emptySummary);setError('');

  const visible=()=>typeof document==='undefined'||(document.visibilityState!=='hidden'&&document.hasFocus());
  const clearSchedule=()=>{clearTimeout(timer);timer=undefined;scheduledAt=undefined;};
  const scheduleAt=(dueAt:number)=>{
   if(!mounted)return;
   if(!visible()){visibilityDirty=true;return;}
   if(scheduledAt!==undefined&&scheduledAt<=dueAt)return;
   clearSchedule();scheduledAt=dueAt;
   timer=setTimeout(()=>{timer=undefined;scheduledAt=undefined;if(!visible()){visibilityDirty=true;return;}void read();},Math.max(0,dueAt-Date.now()));
  };
  const scheduleDelay=(delay:number)=>scheduleAt(Date.now()+delay);
  const read=async()=>{
   if(!mounted)return;
   if(inflight){queued=true;return;}
   inflight=true;clearSchedule();
   try{
    const next=await readLiveScanMissionSummary(client);
    if(!mounted)return;
    setSummary(next);setError('');failureRetryStep=0;
    if(next.nextTransitionAt!==null){
     const remaining=Date.parse(next.nextTransitionAt)-client.clock.now();
     if(remaining<=0){
      const fingerprint=[next.nextTransitionAt,...next.active.map(item=>`${item.id}:${item.status}:${item.completesAt}`).sort()].join('|');
      if(fingerprint!==overdueFingerprint){overdueFingerprint=fingerprint;overdueRetryStep=0;}
      scheduleDelay(retryDelays[Math.min(overdueRetryStep,retryDelays.length-1)]);
      overdueRetryStep+=1;
     }else{
      overdueFingerprint='';overdueRetryStep=0;
      scheduleDelay(Math.max(1_000,Math.min(60_000,remaining)));
     }
    }else{overdueFingerprint='';overdueRetryStep=0;}
   }catch{
    if(mounted){
     setError('任务状态读取失败，正在重新读取');
     scheduleDelay(retryDelays[Math.min(failureRetryStep,retryDelays.length-1)]);
     failureRetryStep+=1;
    }
   }finally{
    inflight=false;
    if(mounted&&queued){queued=false;void read();}
   }
  };
  const refreshVisible=()=>{
   if(!visible())return;
   const now=Date.now();
   if(now-lastWakeAt<32)return;
   lastWakeAt=now;visibilityDirty=false;void read();
  };
  const focus=()=>{if(visibilityDirty)refreshVisible();};
  const visibility=()=>{
   if(!visible()){
    if(timer!==undefined){clearSchedule();visibilityDirty=true;}
    return;
   }
   if(visibilityDirty)refreshVisible();
  };
  requestNotificationRefresh.current=()=>{
   if(!mounted)return;
   if(!visible()){visibilityDirty=true;return;}
   void read();
  };
  void read();
  window.addEventListener('focus',focus);window.addEventListener('blur',visibility);document.addEventListener('visibilitychange',visibility);
  return()=>{
   mounted=false;requestNotificationRefresh.current=()=>undefined;clearSchedule();
   window.removeEventListener('focus',focus);window.removeEventListener('blur',visibility);document.removeEventListener('visibilitychange',visibility);
  };
 },[client,viewerId]);

 useEffect(()=>{
  if(Object.is(observedRefreshSignal.current,refreshSignal))return;
  observedRefreshSignal.current=refreshSignal;
  requestNotificationRefresh.current();
 },[refreshSignal]);

 return {...summary,error};
}
