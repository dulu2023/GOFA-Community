import { Anchor, Link, List, Star, UserRound } from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";
import {useSystemCamera} from "./useSystemCamera.js";
import {orbitFor,projectSystemPoint,planetDiameter} from "./system-camera.js";
import { LegacyGlyph } from "./LegacyGlyph.js";
import type { PreviewPlanet } from "./legacy-system-planets.js";
import "./legacy-system-scene.css";
import "./original-planet-panels.css";
import type {OwnFleetMovement,IncomingFleetMovement,PlanetMarkers} from "@gofa/contracts";
import {PlanetOrderGlyph} from './PlanetOrderGlyph.js';
import {incomingThreatAt,incomingThreatLabel,PlanetThreatMarker} from './PlanetThreatMarker.js';
import {LiveSystemRoutes} from "./LiveSystemRoutes.js";
import {DIPLOMACY_LABEL_COLORS} from "./diplomacy-presentation.js";
import {OriginalPlanetActionGlyph} from './OriginalPlanetActionGlyph.js';
import {planetBodyArt} from './planet-art.js';
import {OriginalBuildingGlyph} from './OriginalBuildingGlyph.js';
import {playerIdentityColor} from './player-identity-presentation.js';
const ownerColor=(planet:PreviewPlanet)=>playerIdentityColor(planet)??DIPLOMACY_LABEL_COLORS[planet.own?"self":planet.affiliation??"neutral"];

type Props = {
  markers?:PlanetMarkers['marks'];
  systemName: string;
  planets: readonly PreviewPlanet[];
  focusedPlanet: PreviewPlanet | null;
  obscured: boolean;
  onFocus(planet: PreviewPlanet): void;
  onEnter(planet: PreviewPlanet): void;
  onClearFocus(): void;
  onDispatch?(kind: "attack" | "transport" | "transfer" | "station" | "espionage"): void;
  systemId?:string;
  movements?:readonly OwnFleetMovement[];
  now?:number;
  fleetNames?:ReadonlyMap<string,string>;
  onMovement?(id:string):void;
  onOwner?():void;
  intelligence?:ReactNode;
  incoming?:readonly IncomingFleetMovement[];
  onBookmark?():void;
  bookmarked?:boolean;
  bookmarkPending?:boolean;
};

function ActionRow({ label, children, onClick, unavailable = false }: {
  label: string;
  children: ReactNode;
  onClick?: () => void;
  unavailable?: boolean;
}) {
  return <button type="button" className="legacy-planet-action" aria-label={label}
    disabled={unavailable} title={unavailable ? `${label}（尚未连接派遣服务）` : label} onClick={onClick}>
    <span className="legacy-planet-action-icon">{children}</span><span>{label}</span>
    <span className="legacy-circle legacy-circle--decorative" aria-hidden="true"><LegacyGlyph kind="arrow" size={30} /></span>
  </button>;
}

function PlanetMenu({ planet, onEnter, onClose, onDispatch, onOwner, intelligence,onBookmark,bookmarked,bookmarkPending }: { planet: PreviewPlanet; onEnter(): void; onClose(): void; onDispatch?: Props["onDispatch"];onOwner?:Props["onOwner"];intelligence?:ReactNode;onBookmark?:Props['onBookmark'];bookmarked?:boolean;bookmarkPending?:boolean }) {
  const [page, setPage] = useState<"actions" | "statistics">("actions");
  const [marked, setMarked] = useState(false);
  return <aside className={`legacy-panels legacy-planet-actions${page === 'statistics' ? ' legacy-planet-actions--statistics' : ''}`} aria-label="星球操作面板">
    <div className="legacy-panel-content">
      <header className="legacy-panel-title">
        <span className="legacy-title-icon"><LegacyGlyph kind="planet" size={36} /></span>
        <div className="legacy-title-copy"><h2 aria-label={page === "statistics" ? "星球统计资料" : undefined}>{page === "actions" ? "星球" : planet.name}</h2></div>
        {page === "actions"
          ? <button type="button" className="legacy-circle" aria-label="关闭星球操作" title="关闭星球操作" onClick={onClose}><LegacyGlyph kind="close" size={23} /></button>
          : <button type="button" className="legacy-circle" aria-label="返回星球操作" title="返回星球操作" onClick={() => setPage("actions")}><List size={25} /></button>}
      </header>
      {page === "actions" ? <div className="legacy-planet-action-list">
        <ActionRow label="星球统计资料" onClick={() => setPage("statistics")}><OriginalPlanetActionGlyph kind="info" /></ActionRow>
        {planet.own ? <>
          <ActionRow label="查看星球" onClick={onEnter}><OriginalPlanetActionGlyph kind="view" /></ActionRow>
          <ActionRow label="重新安置舰队" unavailable={!onDispatch} onClick={() => onDispatch?.("transfer")}><OriginalPlanetActionGlyph kind="transfer" /></ActionRow>
          <ActionRow label="运输货物" unavailable={!onDispatch} onClick={() => onDispatch?.("transport")}><OriginalPlanetActionGlyph kind="transport" /></ActionRow>
        </> : <>
          {(planet.affiliation === "neutral" || planet.affiliation === "hostile" || (!planet.owner && !planet.own)) && !planet.own ? <ActionRow label="攻击星球" unavailable={!onDispatch} onClick={() => onDispatch?.("attack")}><OriginalPlanetActionGlyph kind="attack" /></ActionRow>:null}
          {planet.owner && (planet.affiliation === "sameAlliance" || planet.affiliation === "diplomaticFriend" || planet.affiliation === "neutral") ? <ActionRow label="运输货物" unavailable={!onDispatch} onClick={() => onDispatch?.("transport")}><OriginalPlanetActionGlyph kind="transport" /></ActionRow>:null}
          {planet.owner && (planet.affiliation === "sameAlliance" || planet.affiliation === "diplomaticFriend") ? <ActionRow label="驻扎舰队" unavailable={!onDispatch} onClick={() => onDispatch?.("station")}><OriginalPlanetActionGlyph kind="transfer" /></ActionRow>:null}
          <ActionRow label="派出间谍无人机" unavailable={!onDispatch} onClick={() => onDispatch?.("espionage")}><OriginalPlanetActionGlyph kind="spy" /></ActionRow>
        </>}
        <ActionRow label={(onBookmark?bookmarked:marked) ? "移除标记" : "添加标记"} unavailable={Boolean(bookmarkPending)||Boolean(planet.liveStats&&!onBookmark)} onClick={() => onBookmark?onBookmark():setMarked(!marked)}><OriginalPlanetActionGlyph kind="bookmark" /></ActionRow>
      </div> : <div className="legacy-planet-statistics">
        {!planet.own && planet.owner && planet.owner !== "未殖民" ? <div className="legacy-planet-stat-owner"><span>所有者:</span><strong style={{color:ownerColor(planet)}}>{planet.owner}</strong>{onOwner?<button className="legacy-circle" aria-label={`查看玩家 ${planet.owner}`} onClick={onOwner}><UserRound size={26} fill="currentColor"/></button>:null}</div> : null}
        <div className="legacy-planet-stat-row legacy-planet-stat-type"><span className="legacy-planet-action-icon"><OriginalBuildingGlyph kind="planetType"/></span><span>类型:</span><strong style={{gridColumn:'3 / 5'}}>{planet.kind}</strong></div>
        <StatRow label="种族加成" value={planet.liveStats?`${Math.round(planet.liveStats.speciesBonus*100)}%`:"20%"} rating={planet.liveStats?planet.liveStats.speciesBonus*25:5}><OriginalBuildingGlyph kind="rank" /></StatRow>
        <StatRow label="总部级别" value={planet.liveStats?String(planet.liveStats.headquartersLevel??""):planet.own ? "12" : "18"} rating={planet.liveStats?(planet.liveStats.headquartersLevel??0)/4:planet.own ? 3 : 4.5}><OriginalBuildingGlyph kind="headquarters" /></StatRow>
        <StatRow label="格位" value={String(planet.slots)} rating={planet.slots * 5 / 12}><OriginalBuildingGlyph kind="slots" /></StatRow>
        <section aria-label="星球资源丰富度">
          {(["metal", "gas", "crystal"] as const).map((kind, index) => <StatRow key={kind} label={["金属", "燃气", "水晶"][index]!} value={planet.abundance[index]!.toFixed(1)} rating={planet.abundance[index]!}><OriginalBuildingGlyph kind={`${kind}Extractor`} /></StatRow>)}
        </section>
        <StatRow label="效率" value={String(planet.liveStats?.efficiency??10)} rating={(planet.liveStats?.efficiency??10)/2}><OriginalBuildingGlyph kind="efficiency" /></StatRow>
        {intelligence}
      </div>}
    </div>
  </aside>;
}

function StatRow({ label, value, rating, children }: { label: string; value: string; rating: number; children: ReactNode }) {
  return <div className="legacy-planet-stat-row"><span className="legacy-planet-action-icon">{children}</span><span>{label}:</span>
    <span className="legacy-planet-rating" aria-hidden="true"><span>{Array.from({ length: 5 }, (_, index) => <Star key={index} size={17} fill="currentColor" strokeWidth={0} />)}</span><span style={{ width: `${Math.max(0, Math.min(5, rating)) * 20}%` }}>{Array.from({ length: 5 }, (_, index) => <Star key={index} size={17} fill="currentColor" strokeWidth={0} />)}</span></span>
    <strong>{value}</strong></div>;
}

export function LegacySystemScene({ systemName, planets, focusedPlanet, obscured, onFocus, onEnter, onClearFocus, onDispatch, systemId, movements, now=0, fleetNames, onMovement, onOwner, intelligence, incoming=[],onBookmark,bookmarked,bookmarkPending,markers=[] }: Props) {
  const {stage,camera,viewport,dragging,handlers}=useSystemCamera(focusedPlanet?.id??null,planets.map(p=>p.id),obscured);
  const activeIncoming=[...incoming].sort((a,b)=>incomingThreatAt(a)-incomingThreatAt(b));
  const threatByPlanet=new Map<string,IncomingFleetMovement>();
  for(const movement of activeIncoming)if(!threatByPlanet.has(movement.targetPlanetId))threatByPlanet.set(movement.targetPlanetId,movement);
  const threat=focusedPlanet?.own?threatByPlanet.get(focusedPlanet.id):undefined;
  const sun=projectSystemPoint({radius:0,angle:0},camera,viewport);
  return <div ref={stage} className={`legacy-system-scene${focusedPlanet ? " is-focused" : ""}${focusedPlanet?.own ? " is-own-focus" : " is-foreign-focus"}`} aria-label={`${systemName} 星系`} data-rotation={camera.yaw.toFixed(1)} data-pitch={camera.pitch.toFixed(1)} data-distance={camera.distance.toFixed(3)} data-dragging={dragging ? "true" : "false"} {...handlers}>
    <div className="legacy-system-bodies">
    <svg className="legacy-system-orbit-lines" viewBox={`0 0 ${viewport.width} ${viewport.height}`} aria-hidden="true">{planets.map((planet,index)=>{
      const radius=orbitFor(index,planets.length).radius;
      let connected=false;
      const path=Array.from({length:97},(_,i)=>{const point=projectSystemPoint({radius,angle:i*360/96},camera,viewport);if(!point.visible){connected=false;return "";}const command=connected?"L":"M";connected=true;return `${command}${point.x},${point.y}`;}).join(" ");
      return <path key={planet.id} d={path}/>;
    })}</svg>
    <div className="legacy-system-sun" style={{left:sun.x,top:sun.y,width:sun.scale*.14,height:sun.scale*.14}} aria-hidden="true" />
    {planets.map((planet, index) => {
      const focused = focusedPlanet?.id === planet.id;
      const planetThreat=planet.own?threatByPlanet.get(planet.id):undefined;
      const mark=markers.find(marker=>marker.planetId===planet.id);
      const point=projectSystemPoint(orbitFor(index,planets.length),camera,viewport);
      return <button key={planet.id} type="button"
        className={`legacy-system-planet${focused ? " is-selected" : ""}`}
        data-planet-art={planet.image}
        style={{left:point.x,top:point.y,width:point.scale*planetDiameter(planet.slots),zIndex:Math.round(20+point.depth*10)}}
        draggable={false}
        hidden={!point.visible}
        aria-label={`${planet.name} ${planet.owner}，${focused ? planet.own ? "再次点击进入" : "查看操作" : "点击聚焦"}${planetThreat ? "，即将遭受攻击" : ""}`}
        aria-pressed={focused} tabIndex={focusedPlanet && !focused ? -1 : 0}
        onClick={() => focused && planet.own ? onEnter(planet) : onFocus(planet)}>
        {planetThreat?<PlanetThreatMarker/>:null}
        <img className={planetThreat?"is-threatened":undefined} src={planetBodyArt(planet.image)} alt="" draggable={false}/>
        {mark?<span className="legacy-system-planet-order" aria-label={`联盟${mark.kind==='attack'?'进攻':'防守'}标记 ${planet.name}`}><PlanetOrderGlyph kind={mark.kind}/></span>:null}
        <span className="legacy-system-planet-label"><strong>{planet.name}</strong>{planet.owner !== "未殖民" ? <small style={{color:ownerColor(planet)}} className={planet.own ? "is-own" : ""}>{planet.owner}</small> : null}{planet.mothershipAnchor?<small className="live-mothership-anchor" aria-label="母舰锚点"><Anchor size={14}/>母舰</small>:null}</span>
      </button>;
    })}
    </div>
    {systemId&&movements&&onMovement&&!obscured?<LiveSystemRoutes systemId={systemId} planetIds={planets.map(p=>p.id)} movements={movements} now={now} camera={camera} viewport={viewport} fleetNames={fleetNames} onSelect={onMovement}/>:null}
    {focusedPlanet && <>
      <div className="legacy-focused-identity" aria-label="已聚焦星球信息">
        <button className="legacy-circle" aria-label="复制星球链接" onClick={()=>void copyGameLink('planet',focusedPlanet.id)}><Link size={23} /></button>
        <div><strong>{focusedPlanet.name}</strong>{focusedPlanet.owner !== "未殖民" ? <small style={{color:ownerColor(focusedPlanet)}} className={focusedPlanet.own ? "is-own" : "is-foreign"}>{focusedPlanet.owner}</small> : null}</div>
        {focusedPlanet.own && <div className="legacy-focused-fleets"><span><LegacyGlyph kind="carrier" size={25} />自有: <b>{focusedPlanet.fleets??"—"}</b></span><span><LegacyGlyph kind="carrier" size={25} />同盟: <b>{focusedPlanet.liveStats?focusedPlanet.liveStats.alliedFleets??"—":0}</b></span>{threat?<span className="original-planet-incoming"><LegacyGlyph kind="carrier" size={25}/>即将遭受攻击: <b>{incomingThreatLabel(threat,now)}</b></span>:null}</div>}
      </div>
      {!obscured && <PlanetMenu key={focusedPlanet.id} planet={focusedPlanet} onEnter={() => onEnter(focusedPlanet)} onClose={onClearFocus} onDispatch={onDispatch} onOwner={onOwner} intelligence={intelligence} onBookmark={onBookmark} bookmarked={bookmarked} bookmarkPending={bookmarkPending}/>}
    </>}
  </div>;
}
import {copyGameLink} from './GameText.js';
