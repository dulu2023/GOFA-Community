import {arrivalTimeLabel} from './operation-time.js';
import './battle-time.css';

function battleClock(at:number,now:number){
 const date=new Date(at),today=new Date(now);
 const day=(d:Date)=>Date.UTC(d.getFullYear(),d.getMonth(),d.getDate());
 const days=Math.max(0,Math.round((day(date)-day(today))/86400000));
 return `${days===1?'次日 ':days>1?`${days}天后 `:''}${date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})}`;
}
/** Chinese attack references: yz 0026/0051 and fleet list 0142. */
export function BattleTime({at,now,end}:{at:number;now:number;end?:number}){
 return <span className="original-battle-time" aria-label="预计战斗时间" title={`预计战斗时间 ${arrivalTimeLabel(at,now)}${end&&end!==at?` - ${arrivalTimeLabel(end,now)}`:''}；每 5 分钟统一结算`}>
  <span role="img" aria-label="战斗" className="original-battle-time__glyph"/>
  <time dateTime={new Date(at).toISOString()}>{battleClock(at,now)}{end&&end!==at?` - ${battleClock(end,now)}`:''}</time>
 </span>;
}
