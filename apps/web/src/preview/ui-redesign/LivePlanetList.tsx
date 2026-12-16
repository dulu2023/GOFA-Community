import {useState} from "react";
import {Orbit} from "lucide-react";
import type {IncomingFleetMovement,PlanetOverview} from "@gofa/contracts";
import type {PreviewPlanet} from "./legacy-system-planets.js";
import {LegacyStarListRows} from "./LegacyStarListRows.js";
import {Title} from "./LegacyPanelChrome.js";
import {LegacyGlyph} from "./LegacyGlyph.js";
import {liveStarRows} from "./live-ui-data.js";
import {incomingThreatAt,incomingThreatLabel} from "./PlanetThreatMarker.js";
import {liveShipModels} from "./live-battle-data.js";

type PlanetNotes = {
  rows: readonly { planetId: string; note: string }[];
  pending: boolean;
  writeNote(planetId: string, note: string): Promise<boolean>;
};
type Props={planets:readonly PreviewPlanet[];overview:PlanetOverview;incoming:readonly IncomingFleetMovement[];now:number;onFocus(p:PreviewPlanet):void;onSelect(p:PreviewPlanet):void;onClose():void;bookmarks?:PlanetNotes;scrollTop?:number;onScrollTopChange?(scrollTop:number):void};
const shipName=(key:string)=>liveShipModels.find(row=>row[0]===key)?.[1]??key;
export function LivePlanetList(props:Props){
  const [detail,setDetail]=useState<string|null>(null),[editingNote,setEditingNote]=useState<string|null>(null),[note,setNote]=useState("");
  const active=[...props.incoming].sort((a,b)=>incomingThreatAt(a)-incomingThreatAt(b));
  const threatenedPlanetIds=new Set(active.map(m=>m.targetPlanetId));
  const rows=liveStarRows(props.planets,props.overview,props.now).map(row=>({...row,threatened:threatenedPlanetIds.has(row.planet.id)}));
  const planet=props.planets.find(p=>p.id===detail);
  if(planet){
    return <div className="legacy-panel-content live-operation-detail"><Title icon={Orbit} title={planet.name} onClose={props.onClose}/><div className="live-operations-body">
      <p className="planet-no-work">无工作</p>
      {active.filter(m=>m.targetPlanetId===detail).map(m=><section key={m.orderId} aria-label="来袭舰队情报"><h3>来袭舰队 · {incomingThreatLabel(m,props.now)}</h3><p>情报等级 {m.intelLevel}</p>
        {m.scale?<p>规模：{{small:"小型",medium:"中型",large:"大型"}[m.scale]}{m.dominantShipModel?` · 主力 ${shipName(m.dominantShipModel)}`:""}</p>:null}
        {m.exactComposition?<p>舰队编成：{Object.entries(m.exactComposition.ships).map(([key,count])=>`${shipName(key)} ${count}`).join(" · ")} · 部队 {m.exactComposition.troops}</p>:m.coarseComposition?<p>舰队编成：{Object.entries(m.coarseComposition.ships).map(([key,count])=>`${shipName(key)} ${count}`).join(" · ")} · 部队 {m.coarseComposition.troopsPresent?"有":"无"}</p>:null}
        {m.attacker?<p>攻击者：{m.attacker.commanderName}{m.attacker.alliance?` [${m.attacker.alliance.tag}]`:""}</p>:null}
        {m.origin?<p>来源：{m.origin.systemName} / {m.origin.planetName}</p>:null}
      </section>)}
    </div><footer className="live-operations-actions"><button onClick={()=>setDetail(null)}><LegacyGlyph kind="back"/>返回星球列表</button></footer></div>;
  }
  const noteFor=(planetId:string)=>props.bookmarks?.rows.find(row=>row.planetId===planetId)?.note??"";
  return <div className="legacy-panel-content legacy-starlist"><Title icon={Orbit} title="星球列表" onClose={props.onClose}/><LegacyStarListRows rows={rows} onFocus={props.onFocus} onSelect={props.onSelect} scrollTop={props.scrollTop} onScrollTopChange={props.onScrollTopChange} nameSuffix={p=>{
    const savedNote=noteFor(p.id);
    return <span className="legacy-starlist-note-tools">{savedNote?<small className="legacy-starlist-note" title={savedNote}>{savedNote}</small>:null}<button type="button" className="legacy-starlist-note-edit" disabled={props.bookmarks?.pending} onClick={()=>{setEditingNote(p.id);setNote(savedNote);}}>{savedNote?"编辑备注":"添加备注"}</button></span>;
  }} details={p=>{
    const incoming=active.filter(m=>m.targetPlanetId===p.id);
    return incoming.length?<button className="live-planet-row-detail is-threat" aria-label={`查看 ${p.name} 来袭情报`} onClick={()=>setDetail(p.id)}>{`来袭 ${incoming.length} · ${incomingThreatLabel(incoming[0]!,props.now)}`}</button>:null;
  }}/>{editingNote?<div className="topbar-dialog-shade"><form className="topbar-small-dialog" aria-label="编辑星球备注" onSubmit={async event=>{event.preventDefault();if(!props.bookmarks||Array.from(note.trim()).length>120)return;if(await props.bookmarks.writeNote(editingNote,note))setEditingNote(null);}}><h3>星球备注</h3><label>仅自己可见<textarea aria-label="星球备注" value={note} onChange={event=>setNote(event.target.value)}/></label><p>{Array.from(note.trim()).length} / 120</p><div className="topbar-dialog-actions"><button type="button" className="topbar-text-button" onClick={()=>setEditingNote(null)}>取消</button><button className="topbar-text-button" disabled={props.bookmarks?.pending||Array.from(note.trim()).length>120}>保存</button></div></form></div>:null}</div>;
}
