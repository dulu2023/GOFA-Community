import type {Fleet} from '@gofa/contracts';
import {Gauge} from 'lucide-react';
import {resolveCarrierStats} from '@gofa/domain';
import {carrierRules} from '@gofa/content/carrier-rules';
import {carrierModelLabel} from './carrier-presentation.js';
import {LegacyGlyph} from './LegacyGlyph.js';
import './original-carrier-info.css';


// Original layout, authoritative current rules; no replacement economy curves.
export function OriginalCarrierInfo({fleet,onClose}:{fleet:Fleet;onClose():void}){
 const stats=(level:number)=>resolveCarrierStats({ruleVersion:'slice-carrier-2',model:fleet.carrierModel,level,godstoneType:fleet.carrierGodstoneType});
 const current=stats(fleet.carrierLevel),next=fleet.carrierLevel<carrierRules.maximumLevel?stats(fleet.carrierLevel+1):null;
 const effect=fleet.carrierGodstoneType==='redGodstone'?'损害':fleet.carrierGodstoneType==='blueGodstone'?'防御力和生命值':fleet.carrierGodstoneType==='yellowGodstone'?'速度':null;
 const values=(value:ReturnType<typeof stats>|null,capacity:number|null)=><dl className="original-carrier-info-stats">{effect?<><dt>{effect}</dt><dd>{value?`+${value.effectBonusPpm/10000}%`:'-'}<Gauge size={29}/></dd></>:null}<dt>机库空间</dt><dd>{capacity??'-'}<LegacyGlyph kind="carrier" size={29}/></dd></dl>;
 return <div className="original-carrier-info-backdrop"><section className="original-carrier-info" role="dialog" aria-modal="true" aria-label="航母信息">
  <header><span className="original-carrier-info-icon">i</span><h2>信息 - 航母飞船 {carrierModelLabel(fleet.carrierModel)}</h2><button aria-label="关闭航母信息" onClick={onClose}><img src="/assets/preview-ui/carrier-controls/close.svg" alt=""/></button></header>
  <div className="original-carrier-info-columns"><section><p>“避免作战”会让航母飞船在驻扎时不自动参加防守，但仍可主动派遣攻击。</p><p>“红色神石”——能够增加轰炸飞船和战斗飞船的伤害。</p><p>“蓝色神石”——能够增加拦截飞船和战斗飞船的防御力与生命值。</p><p>“黄色神石”——提高速度，缩短飞行时间。</p></section>
  <section><h3>航母飞船统计资料:</h3><dl><dt>速度</dt><dd>{current.speed.toLocaleString('en-US')}<Gauge size={29}/></dd><dt>当前神石级别:</dt><dd>{fleet.carrierLevel}</dd><dt>下一个神石级别:</dt><dd>{next?fleet.carrierLevel+1:'-'}</dd></dl><p className="original-carrier-info-upgrade-copy">升级此航母飞船神石的级别可以提高{effect??'对应属性'}，并提高机库空间。</p><h4>当前航母飞船统计数据:</h4>{values(current,fleet.capacity)}<h4>下一级别航母飞船统计数据:</h4>{values(next,next?.hangarCapacity??null)}</section></div>
 </section></div>;
}
