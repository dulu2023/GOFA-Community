import type {ReportSummary} from "@gofa/contracts";
import type {ReportSelection} from "../../app/useReportRuntime.js";
import type {InformationEntry} from "./information-preview-data.js";
import type {LegacyCampaignReport} from "./LegacyCampaignReports.js";
import type {LegacyGlyphKind} from "./LegacyGlyph.js";
import {battleSide,liveShipModels} from "./live-battle-data.js";
import {carrierThumbnail,carrierModelLabel,voidShipThumbnail} from './carrier-presentation.js';

const time=(iso:string)=>new Date(iso).toLocaleString("sv-SE",{hour12:false}).slice(0,16).replaceAll("-","/");
const number=(value:number)=>value.toLocaleString("en-US");
export function liveInformationSummary(summary:ReportSummary):InformationEntry {
 if(summary.category==='alliance'&&summary.outcome==='leadership')return {id:summary.id,kind:'summary',subject:summary.title,time:time(summary.createdAt).slice(2),tab:'信息',filter:'inbox',sender:'联盟通信',planetImage:null};
 return {id:summary.id,kind:"summary",subject:summary.title,time:time(summary.createdAt).slice(2),tab:summary.category==="alliance"?"联盟":"报告",filter:summary.category==="alliance"?"alliance":summary.category==="espionage"?"spy":summary.category==="transport"?"report":"task",sender:summary.category==="alliance"?"联盟":summary.category==="espionage"?"间谍报告":summary.category==="mission"?"扫描阵列雷达":"系统",planetImage:null};
}
export function liveCampaignSummary(summary:Extract<ReportSummary,{category:"battle"}>):LegacyCampaignReport {
 // The server hydrates the opponent and side from the real battle payload.
 const result=summary.viewerResult?({occupied:'占领',won:'赢',lost:'输',interrupted:'中止'} as const)[summary.viewerResult]:summary.outcome==='occupied'?'占领':summary.outcome==='lost'?'输':summary.outcome==='shield_interrupted'?'中止':'—';
 return {id:summary.id,time:time(summary.createdAt),planet:summary.title,opponent:summary.opponent??"",side:summary.side??null,result};
}
export function liveCampaignDetail(selected:Extract<ReportSelection,{category:"battle"}>,viewerId:string):LegacyCampaignReport {
 const r=selected.report,side=battleSide(r,viewerId);
 return {id:r.id,time:time(r.createdAt),planetId:r.targetPlanetId,planet:r.targetPlanetName,opponent:(side==="attacker"?r.defenderName:r.attackerName)??"",side,result:r.termination==="shield_interrupted"?"中止":r.occupied?side==="attacker"?"占领":"输":r.spaceWinner===null?"—":r.spaceWinner===side?"赢":"输",viewerId,participants:r.participants,live:r};
}
const buildings:Record<string,[string,LegacyGlyphKind?]>={headquarters:["总部","hq"],metalExtractor:["金属提炼站","metal"],gasExtractor:["燃气提炼站","gas"],crystalExtractor:["水晶提炼站","crystal"],laboratory:["研究实验室","lab"],scanningArray:["扫描阵列雷达","scan"],shipyard:["船厂"],barracks:["军营"],storageTradeCenter:["贸易中心"],planetaryDefense:["星球防御"],citadelRelicCenter:["遗迹中心"]};
function buildingTypeKey(key:string): string {
 return key.split(":",1)[0] ?? key;
}
const status={discovered:"任务已发现",outbound:"正在前往目标",executing:"正在执行任务",returning:"正在返航",completed:"已完成",withdrawn:"任务已撤回",failed:"任务失败"};
export function liveInformationDetail(selected:Exclude<ReportSelection,{category:"battle"}>,summary:ReportSummary,resolveName:(id:string)=>string|undefined=()=>undefined):InformationEntry {
 const base={...liveInformationSummary(summary),...(selected.category==="mission"?{catalog:selected.report.catalog}:selected.category==="espionage"&&"intelResult" in selected.report?{mothership:selected.report.mothership}:{})};
 if(selected.category==="alliance")return {...base,kind:"letter",subject:selected.report.title,body:selected.report.body,sender:selected.report.kind==="leadership"?"联盟公告":"联盟系统信件"};
 if(selected.category==="transport"){
  const r=selected.report;
  return {...base,kind:"transport",planetId:r.targetPlanetId,planet:r.targetPlanetName,senderName:resolveName(r.senderId)??"未知指挥官",outcome:r.outcome,cargo:{...r.cargo,troops:r.cargo.troops??0,spyDrones:r.cargo.spyDrones??0}};
 }
 if(selected.category==="mission"){
  const r=selected.report,reward=r.rewardOutcome,rewards:Extract<InformationEntry,{kind:"mission"}>["rewards"]=[];
  if(reward){
   if(r.displayContext)rewards.push({label:"经验点",value:r.displayContext.awardedXp===null?'未领取':number(r.displayContext.awardedXp),icon:'rank'});
   if(reward.credits>0)rewards.push({label:"财富",value:number(reward.credits),icon:"credit"});
   for(const [key,label] of [["metal","金属"],["gas","燃气"],["crystal","水晶"]] as const){
    if(reward.loaded[key]+reward.lost[key]>0)rewards.push({label,value:number(reward.loaded[key]),icon:key});
   }
   if(reward.blueprint){
    const model=reward.blueprint.replace(/Blueprint$/,""),name=liveShipModels.find(m=>m[0]===model)?.[1]??({carrierMk2:"航母飞船 MK II",carrierMk3:"航母飞船 MK III"} as Record<string,string>)[model]??"未知蓝图";
    rewards.push({label:"蓝图",value:name,icon:"carrierBadge"});
   }
   if(reward.godstone)rewards.push({label:"神石",value:{redGodstone:"红色神石",yellowGodstone:"黄色神石",blueGodstone:"蓝色神石"}[reward.godstone],stone:reward.godstone});
  }
  const success=(r.status==="completed"||r.status==="returning"&&reward!==null)&&r.combat?.outcome!=="defender";
  const result=r.status==="withdrawn"?"已撤回":r.status==="failed"?"失败":success?"成功":"尚未结算";
  const key=r.catalog?.catalogKey??'';
  const family=key.startsWith('abandoned')?'abandoned':key.startsWith('shell')?'shell':key.startsWith('anomaly')?'anomaly':r.combat||(r.catalog?.skullCount??0)>0?'pirate':null;
  const narrative=family==='abandoned'?'废弃的飞船已确认被困，船上包含有以下物品：':family==='shell'?'在彻底搜索战舰残骸后，我们获取了以下物品：':family==='anomaly'?'通过更近距离的检查，我们从异物中获取了些东西：':family==='pirate'?'我们成功掠夺了太空盗，所有的反对势力要么已被摧毁，要么已经溃散——这是我们通过战斗所获得的物品：':'我们完成了探索，获得了以下物品：';
  const overflow=reward?([['metal','金属'],['gas','燃气'],['crystal','水晶']] as const).filter(([k])=>reward.lost[k]>0).map(([k,label])=>`${number(reward.lost[k])} ${label}`).join('、'):'';
  return {...base,kind:"mission",planetId:r.displayContext?.planetId,planet:r.displayContext?.planetName??'',success,result,status:status[r.status],image:success&&family?`/assets/preview-ui/tasks/${family}-banner.png`:null,body:success?narrative:r.status==='failed'?'任务执行失败，可在扫描中心查看或放弃任务。':r.status==='withdrawn'?'任务已撤回。':'任务尚未结算。',overflow:overflow?`我们未能掠夺到所有资源。还有 ${overflow} 无法带走。下次我们应带来更多的运输飞船！`:undefined,rewards};
 }
 const r=selected.report;
 if("leakSummary" in r){
  const labels={resources:"资源",buildings:"建筑",troops:"地面部队",carriers:"航母",ships:"舰船"};
  return {...base,kind:"spy-alert",planetId:r.targetPlanetId,planet:r.targetPlanetName,intruder:r.exposure==="attributed"&&r.intruderCommanderId?(resolveName(r.intruderCommanderId)??`指挥官 ${r.intruderCommanderId}`):undefined,leaked:r.leakSummary.map(k=>labels[k])};
 }
 const intel=r.intelResult,units:Extract<InformationEntry,{kind:"spy"}>["units"]=Object.entries(intel.ships??{}).map(([model,count])=>{
  const spec=liveShipModels.find(m=>m[0]===model);
  return spec?{label:spec[1],icon:spec[2],tier:spec[3],count,...(r.targetNpcFaction==="void"?{image:voidShipThumbnail(model)}:{})}:{label:`未知舰船（${model}）`,count};
 });
 if(r.carrierModels&&typeof intel.carriers==="number"){
  units.unshift(...Object.entries(r.carrierModels).map(([model,count])=>({label:`${carrierModelLabel(model)} 航母飞船`,icon:"carrier" as const,count,image:carrierThumbnail(model as import('@gofa/contracts').Fleet['carrierModel'])})));
 }
 const quantities=Object.values(intel.ships??{}),ships=intel.ships&&quantities.every(v=>typeof v==="number")?quantities.reduce<number>((sum,v)=>sum+Number(v),0):undefined;
 return {...base,kind:"spy",planetId:r.targetPlanetId,planet:r.targetPlanetName,blocked:r.outcome==="shield_blocked",resources:intel.resources??{},troops:intel.troops,carriers:intel.carriers,ships,units,buildingsUnknown:intel.buildings===undefined,buildings:Object.entries(intel.buildings??{}).map(([key,level])=>{const type=buildingTypeKey(key);return {name:buildings[type]?.[0]??`未知建筑（${key}）`,glyph:buildings[type]?.[1],level};})};
}
