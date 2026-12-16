import {Clock3} from 'lucide-react';
import type {ScanMission} from '@gofa/contracts';
import {describeScanMissionEnemy,scanMissionDeadline,isScanMissionDispatchable} from '@gofa/domain';
import {LegacyGlyph} from './LegacyGlyph.js';
import {RowArrow} from './LegacyPanelChrome.js';
import {durationLabel} from './operation-time.js';
import {scanMissionPossibleRewards,type ScanMissionPossibleReward} from '../../features/scan/scan-mission-rewards.js';
import './original-tasks.css';
import './original-operation-controls.css';

const labels={discovered:'待派遣',outbound:'出航中',executing:'执行中',returning:'返航中',completed:'已完成',failed:'任务失败',withdrawn:'已撤回'};
export const taskTitle=(m:ScanMission)=>m.catalog?.catalogKey.startsWith('abandoned')?'废弃飞船':m.catalog?.catalogKey.startsWith('outpost')?'太空盗前哨':m.catalog?.displayName??({pirate:'太空盗任务',resource:'资源探索',special:'特殊任务'})[m.kind];
function TaskIcon({mission}:{mission:ScanMission}){
 const skulls=mission.catalog?.skullCount??(mission.kind==='pirate'?1:0);
 const wreck=mission.catalog?.catalogKey.startsWith('shell');
 if(!skulls)return <span className="original-task-icon" aria-hidden="true"><img src={`/assets/preview-ui/tasks/icon-${wreck?'shell':mission.kind==='special'?'anomaly':'abandoned'}.png`} alt=""/></span>;
 return <span className="original-task-icon" aria-hidden="true"><img src={`/assets/preview-ui/tasks/icon-pirate${skulls===3?"-three":""}.png`} alt=""/></span>;
}
function TaskTime({mission,now,deadline=false,list=false}:{mission:ScanMission;now:number;deadline?:boolean;list?:boolean}){
 if(mission.completesAt&&['outbound','executing','returning'].includes(mission.status))return <>{labels[mission.status]}：<em>{durationLabel(Date.parse(mission.completesAt)-now)}</em></>;
 if(isScanMissionDispatchable(mission)&&deadline){const remaining=Math.max(0,scanMissionDeadline(mission.discoveredAt)-now);const totalSeconds=Math.ceil(remaining/1000),days=Math.floor(totalSeconds/86400);const clock=[Math.floor(totalSeconds/3600)%24,Math.floor(totalSeconds/60)%60,totalSeconds%60].map(n=>String(n).padStart(2,'0')).join(':');return <>{mission.status==='failed'?'任务失败，可再次派遣 · ':null}{list?'结束: ':null}<em>{remaining===0?'已到期':`+${days?`${days}d `:''}${clock}`}</em></>;}
 if(mission.status==='discovered'&&mission.catalog)return <>执行时间：<em>{durationLabel(mission.catalog.runtimeDurationMs)}</em></>;
 return <>{labels[mission.status]}</>;
}
export function OriginalTaskRows({missions,now,onSelect}:{missions:readonly ScanMission[];now:number;onSelect(mission:ScanMission):void}){
 return <div className="original-task-list" aria-label="任务列表">{missions.map(m=><button className="original-task-row" key={m.id} onClick={()=>onSelect(m)}>
  <TaskIcon mission={m}/><span className="original-task-row-copy"><strong>{taskTitle(m)}</strong><small>{m.catalog?`级别 ${m.catalog.level}，`:''}<TaskTime mission={m} now={now} deadline list/></small></span><RowArrow/>
 </button>)}</div>;
}
function RewardIcon({kind}:{kind:ScanMissionPossibleReward['key']}){
 if(kind==='blueprint')return <img className="original-task-pool-icon" src="/assets/preview-ui/information/blueprint.png" alt=""/>;
 if(kind==='godstone')return <span className="original-task-godstones" aria-hidden="true">{(['red','yellow','blue'] as const).map(color=><img key={color} src={`/assets/preview-ui/commander/item-${color}-godstone.png`} alt=""/>)}</span>;
 return <LegacyGlyph kind={kind==='resources'?'resources':kind==='credits'?'credit':kind==='combatXp'||kind==='missionXp'?'rank':kind}/>;
}
export function OriginalTaskDetail({mission,now}:{mission:ScanMission;now:number}){
 const m=mission,c=m.catalog,combat=(c?.skullCount??0)>0||m.kind==='pirate';
 const family=combat?"pirate":c?.catalogKey.startsWith("shell")?"shell":m.kind==="special"?"anomaly":"abandoned";
 const source=`/assets/preview-ui/tasks/${family}-banner.png`;
 const rewards=scanMissionPossibleRewards(m);
 return <article className="original-task-detail" aria-label="任务详情">
  <img className="original-task-banner" src={source} alt={combat?'太空盗任务':'探索任务'}/>
  <h3>{taskTitle(m)}{c?`，级别 ${c.level}`:''}</h3>
  <p className="original-task-time" aria-label="任务剩余时间"><Clock3/><span><TaskTime mission={m} now={now} deadline/></span></p>
  <p className="original-task-description">{c?.catalogKey.startsWith("outpost")?"我们在星系内检测到一个小型的太空盗前哨——我们不应犹豫，要在它发展壮大之前消灭它。一艘装载有足够飞船并准备就绪的航母飞船应该能够解决问题了。":c?describeScanMissionEnemy(c):m.kind==='pirate'?'敌情不明':'未发现敌舰'}</p>
  <h3 className="original-task-rewards-title"><LegacyGlyph kind="credit" size={29}/>可能的奖励:</h3>
  <dl className="original-task-rewards">{rewards.map(reward=><div key={reward.key}><dt><RewardIcon kind={reward.key}/>{reward.label}</dt><dd>{reward.amount.toLocaleString('en-US')}</dd></div>)}</dl>
 </article>;
}
export function OriginalTaskDropConfirmation({busy,error,onCancel,onConfirm}:{busy:boolean;error?:string;onCancel():void;onConfirm():void}){
 return <div className="original-operation-backdrop"><section className="original-task-confirm" role="dialog" aria-modal="true" aria-label="确认放弃任务"><p>一旦被放弃，此任务将不再出现。你确定要继续吗？{error?<span className="original-task-confirm-error">{error}</span>:null}</p><footer className="original-operation-footer"><button aria-label="取消放弃任务" disabled={busy} onClick={onCancel}><img src="/assets/preview-ui/carrier-controls/cancel.svg" alt=""/></button><button aria-label="确认放弃任务" disabled={busy} onClick={onConfirm}><img src="/assets/preview-ui/carrier-controls/confirm.svg" alt=""/></button></footer></section></div>;
}
