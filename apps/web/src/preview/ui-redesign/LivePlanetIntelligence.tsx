import type {PlanetView} from '@gofa/contracts';
import {liveShipModels} from './live-battle-data.js';
const buildingName=(key:string)=>buildings[key]??buildings[key.split(':',1)[0]!]??key;
const buildings:Record<string,string>={headquarters:'总部',metalExtractor:'金属提炼站',gasExtractor:'燃气提炼站',crystalExtractor:'水晶提炼站',laboratory:'研究实验室',scanningArray:'扫描阵列雷达',shipyard:'船厂',barracks:'军营',storageTradeCenter:'贸易中心',planetaryDefense:'星球防御',citadelRelicCenter:'遗迹中心'};
export function LivePlanetIntelligence({intelligence}:{intelligence:PlanetView['intelligence']}){
 const rows:Array<[string,number|string]>=[];
 if(intelligence){
  for(const [key,label] of [['metal','金属'],['gas','气体'],['crystal','水晶']] as const){const n=intelligence.resources?.[key];if(n!==undefined)rows.push([label,n]);}
  if(intelligence.troops!==undefined)rows.push(['地面部队',intelligence.troops]);
  if(intelligence.carriers!==undefined)rows.push(['航母',intelligence.carriers]);
  for(const [key,n] of Object.entries(intelligence.ships??{}))rows.push([liveShipModels.find(m=>m[0]===key)?.[1]??key,n]);
  for(const [key,n] of Object.entries(intelligence.buildings??{}))rows.push([buildingName(key),`等级 ${n}`]);
 }
 return <section className="live-planet-intelligence" aria-label="情报记录"><h3>情报记录</h3>{intelligence?<dl>{rows.map(([label,n],i)=><div key={i}><dt>{label}</dt><dd>{typeof n==='number'?n.toLocaleString():n}</dd></div>)}</dl>:<p>未获得侦查情报</p>}</section>;
}
