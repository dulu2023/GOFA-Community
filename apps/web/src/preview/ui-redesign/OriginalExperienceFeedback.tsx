import {useEffect,useId} from 'react';
import type {XpClaimFeedbackEvent} from '../../components/XpClaimFeedback.js';
import {LegacyGlyph} from './LegacyGlyph.js';
import './original-experience-feedback.css';

/** Chinese captures 53a43902 / e8705579: curved green XP and a cyan rank banner. */
export function OriginalExperienceFeedback({event,level,onComplete,onLevelComplete}:{event:XpClaimFeedbackEvent|null;level:number|null;onComplete():void;onLevelComplete():void}){
 const pathId=useId();
 useEffect(()=>{if(!event)return;const timer=setTimeout(onComplete,1700);return()=>clearTimeout(timer);},[event,onComplete]);
 useEffect(()=>{if(level===null)return;const timer=setTimeout(onLevelComplete,3900);return()=>clearTimeout(timer);},[level,onLevelComplete]);
 return <>
  {event?<div key={event.id} className="original-xp-burst" role="status" aria-label={`+${event.amount} XP`} style={{left:event.position.x,top:event.position.y}}>
   <svg viewBox="-150 -150 300 300" aria-hidden="true"><defs><path id={pathId} d="M-112 0a112 112 0 1 1 224 0"/></defs><circle r="103" className="original-xp-inner"/><circle r="124" className="original-xp-segments"/><text><textPath href={`#${pathId}`} startOffset="50%" textAnchor="middle">+{event.amount}XP</textPath></text></svg>
  </div>:null}
  {level!==null?<div key={level} className="original-level-feedback" role="status" aria-label={`已达到 ${level} 级`}>
   <svg className="original-level-laurel" viewBox="0 0 300 300" aria-hidden="true"><path d="M147 275C16 218 4 100 80 22M153 275C284 218 296 100 220 22" fill="none" stroke="currentColor" strokeWidth="7"/>{[0,1,2,3,4].map(i=><g key={i} transform={`rotate(${i*23-46} 150 150)`}><path d="M49 140Q2 123 20 91Q60 105 49 140ZM251 140Q298 123 280 91Q240 105 251 140Z" fill="currentColor"/></g>)}</svg>
   <div className="original-level-banner"><span>已达到 {level} 级！</span><LegacyGlyph kind="rank" size={62}/></div>
  </div>:null}
 </>;
}
