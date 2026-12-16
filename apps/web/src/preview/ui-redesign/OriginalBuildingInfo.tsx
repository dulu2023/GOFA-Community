import {buildingEffects,quoteFunction,type PreviewBuilding,type PreviewState} from './planet-building-state.js';
import './original-carrier-info.css';
import {maximumStructureLevel} from '@gofa/content/planet-base-rules';
import './original-building-info.css';
import {LegacyGlyph} from './LegacyGlyph.js';
import {durationLabel} from './operation-time.js';

export function OriginalBuildingInfo({building,state,name,description,onClose}:{building:PreviewBuilding;state:PreviewState;name:string;description:string;onClose():void}){
 const shownDescription=building.type==='citadelRelicCenter'?'神石中心或是堡垒建筑是一种先进的技术构想，能让我们在远古星球上挖掘出远古神石技术。':description;
 const live=state.live;
 const canUpgrade=building.level<maximumStructureLevel(building.type);
 const detail=live?.snapshot.structureDetails?.find(row=>row.structureId===building.id);
 const nextState:PreviewState=live&&detail?.nextModifiers?{...state,live:{...live,snapshot:{...live.snapshot,modifiers:detail.nextModifiers,extractorProduction:live.snapshot.extractorProduction.map(row=>({...row,currentPerHour:row.nextLevelPerHour??row.currentPerHour,currentPlanetPerHour:row.nextPlanetPerHour??row.currentPlanetPerHour}))}}}:state;
 const current=buildingEffects(building.type,building.level,state,building.id);
 const next=canUpgrade&&(!live||detail?.nextModifiers)?buildingEffects(building.type,building.level+1,nextState,building.id):null;
 const effects=(rows:typeof current|null,prefix:string)=><dl className="original-building-info-effects">{(rows??current.map(row=>({...row,value:'—'}))).map(row=><div key={row.label}><dt>{prefix} {row.label}:</dt><dd>{row.value}</dd></div>)}{building.type==='planetaryDefense'?<div><dt>{prefix} 掠夺受保护的资源:</dt><dd title="试玩后端尚未实现此规则">—</dd></div>:null}</dl>;
 const relicOption=live?.snapshot.functionOptions.find(row=>row.structureId===building.id&&row.kind==='extractGodstone');
 const previewStone=state.citadelType?`${state.citadelType}Godstone` as 'redGodstone'|'yellowGodstone'|'blueGodstone':null;
 const excavationQuote=(next:boolean)=>{
  if(building.type!=='citadelRelicCenter'||(next&&!canUpgrade))return null;
  if(live)return relicOption?.batchQuote?.ruleVersion==='slice-structure-function-5'?(next?relicOption.nextLevelQuote??null:{cost:relicOption.unitCost,durationMs:relicOption.unitDurationMs}):null;
  return previewStone?quoteFunction({...building,level:building.level+(next?1:0)},previewStone):null;
 };
 const excavation=(next:boolean)=>{const quote=excavationQuote(next);return <section className="original-excavation"><p>{next?'下一级别':'当前级别'}的挖掘成本:</p><dl>{(['metal','gas','crystal'] as const).map(key=><div key={key}><dt><LegacyGlyph kind={key} size={28}/>{{metal:'金属',gas:'燃气',crystal:'水晶'}[key]}:</dt><dd aria-label={`${next?'下一级别':'当前级别'}${key}挖掘成本${quote?'':'尚未提供'}`}>{quote?.cost[key].toLocaleString('en-US')??''}</dd></div>)}<div><dt><span className="original-excavation-clock"/>时间:</dt><dd>{quote?durationLabel(quote.durationMs):''}</dd></div></dl></section>;};
 return <div className="original-carrier-info-backdrop"><section className="original-carrier-info original-building-info" role="dialog" aria-modal="true" aria-label={`信息 - ${name}`}>
  <header><span className="original-carrier-info-icon">i</span><h2>信息 - {name}</h2><button aria-label="关闭建筑信息" onClick={onClose}><img src="/assets/preview-ui/carrier-controls/close.svg" alt=""/></button></header>
  <div className="original-carrier-info-columns"><section><p>{shownDescription}</p></section><section><h3>{name}统计资料:</h3><dl><dt>当前级别:</dt><dd>{building.level}</dd><dt>下一级别:</dt><dd>{canUpgrade?building.level+1:''}</dd></dl><p className="original-building-info-upgrade">{building.type==='citadelRelicCenter'?'升级此建筑能够降低提炼神石的时间和花费。':building.type==='planetaryDefense'?'升级此建筑能够加强所有驻守飞船的防护级别。':'升级此建筑能够提高相应的设施能力。'}</p>{building.type==='citadelRelicCenter'?<>{excavation(false)}{excavation(true)}</>:<>{effects(current,'当前级别')}{effects(next,'下一级别')}</>}</section></div>
 </section></div>;
}
