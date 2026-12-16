import {commanderLevelProgressPpm} from '@gofa/domain';
import './original-commander-hud.css';

export function OriginalExperienceTrack({totalXpUnits,level}:{totalXpUnits:number;level:number}){
  const percent=commanderLevelProgressPpm(totalXpUnits,level)/10000;
  return <span className="legacy-experience original-experience" role="progressbar" aria-label="本级指挥官经验" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}><i style={{width:`${percent}%`}}/></span>;
}
export function OriginalCommanderPortrait({species='terran',advisor=false}:{species?:string;advisor?:boolean}){
  const art=advisor?'advisor-cutout':species==='nivelian'?'nivelian':'terran-cutout';
  return <span className={`original-hud-portrait${advisor?' original-hud-portrait--advisor':''}`}><span className="original-hud-portrait__halo" aria-hidden="true"/><img className={`legacy-avatar legacy-avatar--${advisor?'advisor':'commander'}`} src={`/assets/preview-ui/commander/${art}.png`} alt={advisor?'副官':''}/></span>;
}
