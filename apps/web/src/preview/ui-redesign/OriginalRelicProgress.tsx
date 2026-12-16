import type {PreviewJob} from './planet-building-state.js';
import {buildingJobReady} from './planet-building-state.js';
import {LegacyGlyph} from './LegacyGlyph.js';
import {durationLabel} from './operation-time.js';
import {Check} from 'lucide-react';
import {quoteCreditAcceleration} from '@gofa/domain';

/** Original 5a4fdf10 and 2018 Chinese gameplay. Old cycles keep their original claim receipt. */
export function OriginalRelicProgress({job,now,onClaim,onCancel,onAccelerate,disabled=false,pending=false}:{job:PreviewJob;now:number;onClaim(position:{x:number;y:number}):void;onCancel?():void;onAccelerate?():void;disabled?:boolean;pending?:boolean}) {
 const ready=buildingJobReady(job,now),waiting=!ready&&now>=job.endsAt;
 const progress=Math.max(0,Math.min(100,(now-job.startedAt)/Math.max(1,job.endsAt-job.startedAt)*100));
 const date=new Date(job.endsAt),pad=(n:number)=>String(n).padStart(2,'0');
 return <section className={`lb-job lb-relic-job${ready?' is-ready':''}`} aria-label={`${job.label}任务`}>
  <div className="lb-job-line">
   <button className="legacy-circle lb-round lb-round--danger" disabled={disabled||pending||ready||waiting||!onCancel} title={onCancel?'取消挖掘':'此任务不支持取消'} aria-label={onCancel?'取消神石生产':'取消神石生产（暂不支持）'} onClick={onCancel}><svg viewBox="0 0 32 32" width="32" height="32" fill="none" stroke="currentColor" strokeWidth="4"><circle cx="16" cy="16" r="11"/><path d="m8 24 16-16"/></svg></button>
   <div className="lb-job-meter"><time>{waiting?'正在同步':durationLabel(ready?0:job.endsAt-now)}</time><div role="progressbar" aria-label={job.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(progress)}><i style={{width:`${progress}%`}}/></div></div>
   <button className={`legacy-circle lb-round lb-round--${ready?'ready':'accelerate'}${pending?' is-pending':''}`} disabled={disabled||pending||waiting||(!ready&&!onAccelerate)} title={ready?'确认完成':onAccelerate?'信用点加速':'此任务不支持加速'} aria-label={ready?'确认完成':onAccelerate?'加速神石生产':'加速神石生产（暂不支持）'} aria-busy={pending} onClick={event=>{if(ready){const r=event.currentTarget.getBoundingClientRect();onClaim({x:r.x+r.width/2,y:r.y+r.height/2});}else onAccelerate?.();}}>{pending?<span className="lb-round-spinner" aria-hidden="true"/>:ready?<Check size={32}/>:<LegacyGlyph kind="accelerate" size={32}/>}</button>
  </div>
  <div className="lb-relic-job-meta"><span>{ready?'工作完成于':'工作活跃截止时间'} <time>{`${String(date.getFullYear()).slice(-2)}/${pad(date.getMonth()+1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`}</time></span>{!ready&&<span>加速: <LegacyGlyph kind="credit" size={36}/>{onAccelerate?<b>{quoteCreditAcceleration(Math.max(0,job.endsAt-now))}</b>:<b aria-label="加速报价尚未提供"/>}</span>}</div>
 </section>;
}
