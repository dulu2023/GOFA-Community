import { LegacyGlyph } from "./LegacyGlyph.js";
import {BattleTime} from './BattleTime.js';
import {planetBodyArt} from './planet-art.js';
import {PlanetThumbnail} from './PlanetThumbnail.js';
import {useLayoutEffect,useRef,useState} from 'react';
import "./legacy-fleet-list.css";

export type FleetListSection={id?:string;name:string;ids:readonly string[]};
type Props = { groups: boolean; unavailableFirst?:boolean; onSelect(name: string): void; onShowcase(name: string): void; onPlanet?(id:string):void; rows?:readonly FleetListRow[]; selectedIds?:readonly string[]; onToggle?(id:string):void; sections?:readonly FleetListSection[]; scrollTop?:number; onScrollTopChange?(scrollTop:number):void; collapsedStorageKey?:string };
export type FleetListRow = {
  id?:string;
  vesselImage?:string|null;
  disabled?:boolean;
  name: string;
  level: string;
  target: string;
  eta: string;
  combatAt?:string;
  now?:number;
  planet: string;
  power: number;
  powerMax: number;
  cargo: number;
  cargoMax: number;
  warning?: boolean;
  moving?: boolean;
  avoiding?:boolean;
  stone?:"redGodstone"|"blueGodstone"|"yellowGodstone"|null;
  planetId?:string;
};
type Fleet = FleetListRow;

const fleets: readonly Fleet[] = [
  { name: "Claymore", level: "MK III - 基础", target: "LOUDVOR1", eta: "", planet: "desert", power: 150, powerMax: 150, cargo: 0, cargoMax: 2340000 },
  { name: "Kami", level: "MK III - 级别: 5", target: "TOVEL5", eta: "10m 24s", planet: "ice", power: 175, powerMax: 175, cargo: 0, cargoMax: 2730000, warning: true },
  { name: "Spider", level: "MK III - 级别: 2", target: "ENOV3", eta: "02h 40m", planet: "desert", power: 160, powerMax: 160, cargo: 2496000, cargoMax: 2496000, warning: true, moving: true, avoiding: true },
  { name: "Zumba", level: "MK III - 基础", target: "ENOV3", eta: "04h 31m", planet: "desert", power: 150, powerMax: 150, cargo: 2340000, cargoMax: 2340000, moving: true, avoiding: true },
  { name: "Barracuda", level: "MK III - 级别: 4", target: "ENOV3", eta: "03h 6m", planet: "desert", power: 170, powerMax: 170, cargo: 2652000, cargoMax: 2652000, moving: true, avoiding: true },
];
const groupMembers = fleets.slice(0, 3);
const expedition: Fleet = {
  name: "远征编队",
  level: "3 支舰队",
  target: "星系边境",
  eta: "待命",
  planet: "desert",
  power: groupMembers.reduce((sum, fleet) => sum + fleet.power, 0),
  powerMax: groupMembers.reduce((sum, fleet) => sum + fleet.powerMax, 0),
  cargo: groupMembers.reduce((sum, fleet) => sum + fleet.cargo, 0),
  cargoMax: groupMembers.reduce((sum, fleet) => sum + fleet.cargoMax, 0),
};
const number = new Intl.NumberFormat("en-US");
const compactNumber = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
function readCollapsedSections(storageKey?:string):ReadonlySet<string>{
  if(!storageKey||typeof window==='undefined')return new Set();
  try{
    const parsed:unknown=JSON.parse(window.localStorage.getItem(storageKey)??'[]');
    return new Set(Array.isArray(parsed)?parsed.filter((value):value is string=>typeof value==='string'):[]);
  }catch{return new Set();}
}
function storeCollapsedSections(storageKey:string|undefined,sections:ReadonlySet<string>){
  if(!storageKey||typeof window==='undefined')return;
  try{window.localStorage.setItem(storageKey,JSON.stringify([...sections]));}catch{/* Browser storage can be unavailable; folding still works for the current panel. */}
}

export function orderFleetListRows<T extends {id?:string;name?:string;disabled?:boolean}>(
  rows:readonly T[],
  sections:readonly FleetListSection[] = [],
  unavailableLast=false
):T[]{
  const unavailable=unavailableLast?rows.filter(row=>row.disabled):[];
  const source=unavailableLast?rows.filter(row=>!row.disabled):rows;
  const groupedIds=new Set(sections.flatMap(section=>section.ids));
  return [
    ...sections.flatMap(section=>source.filter(row=>section.ids.includes(row.id??row.name??""))),
    ...source.filter(row=>!groupedIds.has(row.id??row.name??"")),
    ...unavailable
  ];
}

export function FleetInsignia() {
  return <svg className="legacy-fleet-list__insignia" viewBox="0 0 48 52" aria-hidden="true" focusable="false">
    <path fill="#ff9700" d="M6 3h36l5 24-23 23L1 27 6 3Z" />
    <path fill="#ff7200" d="M6 3h36l2 11H4L6 3Z" />
    <path fill="#073445" d="m24 9 4.6 10.2 11.1 1-8.4 7.4 2.5 10.7L24 32.4l-9.8 5.9 2.5-10.7-8.4-7.4 11.1-1L24 9ZM4 19h9l3 3H5l-1-3Zm1 6h10l-3 3H6l-1-3Zm3 6h4l5 4-3 2-6-6Zm36-12h-9l-3 3h11l1-3Zm-1 6H33l3 3h6l1-3Zm-3 6h-4l-5 4 3 2 6-6Z" />
  </svg>;
}

function FleetMetric({ kind, value, maximum }: { kind: "power" | "cargo"; value: number; maximum: number }) {
  const full = `${number.format(value)}/${number.format(maximum)}`;
  const compact = `${compactNumber.format(value)}/${compactNumber.format(maximum)}`;
  return <span className={`legacy-fleet-list__metric legacy-fleet-list__metric--${kind}`} aria-label={`${kind === "power" ? "战力" : "载荷"} ${full}`} title={full}>
    <svg className="legacy-fleet-list__metric-icon" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      {kind === "power" ? <path fill="currentColor" d="m2 16 9-11 11 4 8 8-11 10-8 2 8-10-8 4 5-9-7 2-7 6 3-7-3 1Zm12-7-3 6 10-3-7-3Z" /> : <>
        <path fill="currentColor" d="m17 4 9 2v23l-9-2V4Z" />
        <path fill="currentColor" opacity=".8" d="m6 10 8-3v19l-8-2V10Z" />
        <path fill="currentColor" opacity=".55" d="m2 12 3-1v12l-3-1V12Z" />
      </>}
    </svg>
    <span className="legacy-fleet-list__metric-copy" aria-hidden="true">
      <span className="legacy-fleet-list__metric-full">{full}</span>
      <span className="legacy-fleet-list__metric-compact">{compact}</span>
      <span className="legacy-fleet-list__meter"><i style={{ width: `${maximum > 0 ? Math.min(100, value / maximum * 100) : 0}%` }} /></span>
    </span>
  </span>;
}

function FleetRow({ fleet, onSelect, onShowcase,onPlanet,selectedIds,onToggle }: { fleet: Fleet; onSelect(name: string): void; onShowcase(name: string): void;onPlanet?:Props["onPlanet"];selectedIds?:Props['selectedIds'];onToggle?:Props['onToggle'] }) {
  return <article className={`legacy-fleet-list__row${onToggle?' is-multiselect':''}${fleet.disabled?' is-unavailable':''}${fleet.combatAt?' has-battle-time':''}`} aria-label={fleet.name}>
    {onToggle?<label className="legacy-fleet-list__selection"><input type="checkbox" aria-label={`选择 ${fleet.name}`} checked={selectedIds?.includes(fleet.id??fleet.name)??false} disabled={fleet.disabled} onChange={()=>onToggle(fleet.id??fleet.name)}/></label>:null}
    <span className="legacy-fleet-list__badge"><FleetInsignia /></span>
    <div className="legacy-fleet-list__name">
      <strong>{fleet.name}</strong>
      <small>{fleet.level}</small>
    </div>
    <button type="button" className="legacy-fleet-list__vessel" aria-label={`查看 ${fleet.name} 航母`} title={`查看 ${fleet.name} 航母`} disabled={fleet.disabled} onClick={() => onShowcase(fleet.id??fleet.name)}>
      <span className="legacy-fleet-list__vessel-disc" />
      {fleet.vesselImage===null ? <span className="legacy-fleet-list__vessel-symbol"><LegacyGlyph kind="carrier" size={44}/></span> : <img src={fleet.vesselImage??"/assets/preview-ui/carrier.png"} alt="" draggable={false} />}
      {fleet.stone||fleet.warning ? <svg className="legacy-fleet-list__warning" role="img" aria-label={fleet.stone?{redGodstone:"红色神石 · 进攻",blueGodstone:"蓝色神石 · 防御",yellowGodstone:"黄色神石 · 速度"}[fleet.stone]:"黄色神石"} style={fleet.stone?{color:{redGodstone:"#ff162b",blueGodstone:"#009fec",yellowGodstone:"#f2f000"}[fleet.stone]}:undefined} viewBox="0 0 24 28"><path fill="currentColor" d="m7 1 4 8H3l4-8Zm11 2 5 10h-8l3-10Zm-6 9 6 14H3l9-14Z" /></svg> : null}
      {fleet.avoiding ? <svg className="legacy-fleet-list__moving" role="img" aria-label="避免作战已开启" viewBox="0 0 42 26"><circle cx="30" cy="4" r="3" fill="currentColor" /><path d="m16 10 9-3 7 7 6 1m-14-6-6 9-10 2m14-7 5 6-3 5M2 9h10M0 15h10M1 23h8" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg> : null}
    </button>
    <div className="legacy-fleet-list__destination">
      <strong>{fleet.target}</strong>
      {fleet.eta||fleet.combatAt?<span className="legacy-fleet-list__eta-line">{fleet.eta ? <small>{fleet.eta}</small> : null}{fleet.combatAt?<BattleTime at={Date.parse(fleet.combatAt)} now={fleet.now??Date.now()}/>:null}</span>:null}
    </div>
    <button type="button" className="legacy-fleet-list__planet" aria-label={`聚焦星球 ${fleet.target}`} disabled={!fleet.planetId||!onPlanet} onClick={()=>fleet.planetId&&onPlanet?.(fleet.planetId)}>
      {fleet.planet ? <PlanetThumbnail src={planetBodyArt(fleet.planet)} /> : null}
    </button>
    <div className="legacy-fleet-list__metrics">
      <FleetMetric kind="power" value={fleet.power} maximum={fleet.powerMax} />
      <FleetMetric kind="cargo" value={fleet.cargo} maximum={fleet.cargoMax} />
    </div>
    {!onToggle?<button type="button" className="legacy-fleet-list__arrow" aria-label={`装配 ${fleet.name}`} title={`装配 ${fleet.name}`} disabled={fleet.disabled} onClick={() => onSelect(fleet.id??fleet.name)}>
      <span className="legacy-fleet-list__arrow-face"><LegacyGlyph kind="arrow" size={33} /></span>
    </button>:null}
  </article>;
}

export function LegacyFleetListRows({ groups, unavailableFirst=false, onSelect, onShowcase, onPlanet, rows,selectedIds,onToggle,sections,scrollTop,onScrollTopChange,collapsedStorageKey }: Props) {
  const listRef=useRef<HTMLElement>(null);
  const [collapsedSections,setCollapsedSections]=useState<ReadonlySet<string>>(()=>readCollapsedSections(collapsedStorageKey));
  const allRows=rows??(groups?[expedition]:fleets);
  useLayoutEffect(()=>{if(listRef.current&&scrollTop!==undefined)listRef.current.scrollTop=scrollTop;},[scrollTop,allRows.length,sections?.length]);
  const orderedRows=orderFleetListRows(allRows,sections,unavailableFirst);
  const unavailable=unavailableFirst?orderedRows.filter(f=>f.disabled):[];
  const source=unavailableFirst?orderedRows.filter(f=>!f.disabled):orderedRows;
  const renderRow=(fleet:Fleet)=><FleetRow key={fleet.id??fleet.name} fleet={fleet} onSelect={onSelect} onShowcase={onShowcase} onPlanet={onPlanet} selectedIds={selectedIds} onToggle={onToggle}/>;
  const grouped=new Set(sections?.flatMap(s=>s.ids)??[]);
  const ungrouped=source.filter(f=>!grouped.has(f.id??f.name));
  const sectionNameCounts=new Map<string,number>();
  sections?.forEach(section=>sectionNameCounts.set(section.name,(sectionNameCounts.get(section.name)??0)+1));
  const sectionKey=(section:FleetListSection,index:number)=>section.id??`${section.name}\u0000${index}\u0000${section.ids.join('\u0000')}`;
  const sectionLabel=(section:FleetListSection,index:number)=>(sectionNameCounts.get(section.name)??0)>1?`${section.name}（${section.id??index+1}）`:section.name;
  const heading=(key:string,name:string,label:string,members:readonly Fleet[],collapsible=false)=>{
    const eligible=members.filter(f=>!f.disabled).map(f=>f.id??f.name);
    const all=eligible.length>0&&eligible.every(id=>selectedIds?.includes(id));
    const collapsed=collapsedSections.has(key);
    return <h3 className={`legacy-fleet-list__section-title legacy-fleet-list__section-title--cluster${onToggle?' has-selection':''}`} aria-label={label}>{onToggle?<button type="button" className="fleet-cluster-toggle" disabled={!eligible.length} aria-label={`${all?'取消选择':'选择'}集群 ${label}`} title={`${all?'取消选择':'选择'}集群`} onClick={()=>eligible.filter(id=>all||!selectedIds?.includes(id)).forEach(id=>onToggle(id))}><img src={`/assets/preview-ui/carrier-controls/${all?'avoid-checked':'avoid'}.svg`} alt="" aria-hidden="true" /></button>:null}<span className="legacy-fleet-list__section-name">{name}</span>{collapsible?<button type="button" className="fleet-cluster-collapse" aria-label={`${collapsed?'展开':'折叠'}集群 ${label}`} title={collapsed?'展开集群':'折叠集群'} aria-expanded={!collapsed} onClick={()=>setCollapsedSections(previous=>{const next=new Set(previous);if(next.has(key))next.delete(key);else next.add(key);storeCollapsedSections(collapsedStorageKey,next);return next;})}>{collapsed?'展开':'折叠'}</button>:null}</h3>;
  };
  return <section ref={listRef} className="legacy-fleet-list" aria-label={groups ? "舰队群列表" : "舰队列表"} onScroll={event=>onScrollTopChange?.(event.currentTarget.scrollTop)}>
    {groups ? <h3 className="legacy-fleet-list__section-title">舰队群</h3> : null}
    {sections?.map((section,index)=>{const members=source.filter(f=>section.ids.includes(f.id??f.name));const key=sectionKey(section,index),label=sectionLabel(section,index);return members.length?<section key={key} aria-label={`集群 ${label}`}>{heading(key,section.name,label,members,true)}{collapsedSections.has(key)?null:members.map(renderRow)}</section>:null;})}
    {sections&&ungrouped.length?<section aria-label="集群 无集群">{heading('ungrouped','无集群','无集群',ungrouped)}{ungrouped.map(renderRow)}</section>:ungrouped.map(renderRow)}
    {unavailable.map(renderRow)}
    <div className="legacy-fleet-list__section-end" aria-hidden="true" />
  </section>;
}
