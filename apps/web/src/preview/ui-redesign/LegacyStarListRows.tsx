import { LegacyGlyph, type LegacyGlyphKind } from "./LegacyGlyph.js";
import {planetBodyArt} from './planet-art.js';
import "./legacy-starlist-rows.css";
import { previewListPlanet, type PreviewPlanet } from "./legacy-system-planets.js";
import {PlanetThreatMarker} from "./PlanetThreatMarker.js";
import {useLayoutEffect, useRef, type ReactNode} from "react";

const planets = [
  ["HOME1", "海洋星球", "ocean", "15k", "15k", "14k"],
  ["HOME2", "丛林星球", "forest", "81k", "65k", "72k"],
  ["HOME3", "岩石星球", "rocky", "7,067", "8,479", "7,773"],
  ["LOUDVOR1", "沙漠星球", "desert", "1,024", "350k", "567k"],
  ["CENEC1", "冰霜星球", "ice", "110k", "115k", "127k"],
  ["JYLL1", "火山星球", "volcanic", "99k", "98k", "57k"],
] as const;

// These are unit counts from the same original list reference, not resource rates.
const units = [
  ["0", "5,319", "5,130"],
  ["0", "3", "1,033"],
  ["0", "4,549", "0"],
  ["0", "8,975", "0"],
  ["1", "4,934", "0"],
  ["0", "8,747", "5"],
] as const;

const resourceColumns = [
  { kind: "metal", label: "金属", unit: "carrier", unitLabel: "飞船" },
  { kind: "gas", label: "气体", unit: "troops", unitLabel: "部队" },
  { kind: "crystal", label: "水晶", unit: "drone", unitLabel: "无人机" },
] as const satisfies ReadonlyArray<{
  kind: LegacyGlyphKind;
  label: string;
  unit: "carrier" | "troops" | "drone";
  unitLabel: string;
}>;

function UnitBadge({ kind }: { kind: "carrier" | "troops" | "drone" }) {
  return (
    <span className={`legacy-starlist-unit legacy-starlist-unit--${kind}`} aria-hidden="true">
      {kind === "carrier" ? (
        <LegacyGlyph kind="carrier" size={29} />
      ) : (
        <svg width="29" height="30" viewBox="0 0 32 34" fill="currentColor" focusable="false">
          {kind === "troops" ? (
            <>
              <path d="m6 7 5-5h10l5 5-2 8-8 4-8-4-2-8ZM3 13l4 4 9 5 9-5 4-4-2 10-7 7h-8l-7-7-2-10Zm8 17 5 3 5-3H11Z" />
              <path d="m10 11 6 3 6-3-2 5-4 1-4-1-2-5Zm0 11 6 3 6-3-2 5h-8l-2-5Z" fill="#ffad00" />
            </>
          ) : (
            <>
              <path d="m11 5 5-4 3 4-8 0ZM5 4l4 6-4 1-2-5 2-2Zm21 3 4-1-1 6-5 3 2-8ZM5 23l5 1-4 5-2-3 1-3Zm18-2 5 5-3 2-6-4 4-3Zm-7 6 3 5-4 1-2-5 3-1Z" />
              <circle cx="14" cy="16" r="9" />
              <circle cx="12" cy="14" r="3.5" fill="#ffad00" />
              <circle cx="14" cy="17" r="1.5" fill="#ffad00" />
            </>
          )}
        </svg>
      )}
    </span>
  );
}

export type StarListRow = { planet:PreviewPlanet; inventory:readonly [string,string,string]; full?:readonly boolean[]; units:readonly [string,string,string]; work:string|null; ready:boolean; threatened?:boolean };
export function LegacyStarListRows({ onSelect, onFocus, rows, nameSuffix, details, scrollTop, onScrollTopChange }: { onSelect: (planet: PreviewPlanet) => void; onFocus: (planet: PreviewPlanet) => void; rows?:readonly StarListRow[]; nameSuffix?(planet:PreviewPlanet):ReactNode; details?(planet:PreviewPlanet):ReactNode; scrollTop?:number; onScrollTopChange?(scrollTop:number):void }) {
  const entries:readonly StarListRow[] = rows ?? planets.map(([name,kind,image,metal,gas,crystal],index)=>({planet:previewListPlanet(name,kind,image),inventory:[metal,gas,crystal] as const,units:units[index]!,ready:index!==0,work:index!==0?"工作等候验收":"工作进行中"}));
  const listRef=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{if(listRef.current&&scrollTop!==undefined)listRef.current.scrollTop=scrollTop;},[scrollTop]);
  return (
    <div ref={listRef} className="legacy-starlist-rows" onScroll={event=>onScrollTopChange?.(event.currentTarget.scrollTop)}>
      {entries.map(({planet,inventory,full,units:unitCounts,ready,work,threatened}) => {
        const {name,kind,image}=planet;
        return (
          <article className={`legacy-starlist-row${ready ? " is-ready" : ""}`} key={planet.id}>
            <button type="button" className="legacy-starlist-planet" aria-label={`查看 ${name} 简介${threatened ? "，即将遭受攻击" : ""}`} title={`查看 ${name} 简介`} onClick={() => onFocus(planet)}>
              {threatened?<PlanetThreatMarker/>:null}
              <img src={planetBodyArt(image)} alt="" />
            </button>
            <div className="legacy-starlist-name" title={`${name} · ${kind}`}>
              <span className="legacy-starlist-name-line"><strong>{name}</strong>{nameSuffix?.(planet)}</span>
              {work ? <small>{work}</small> : null}
              {details?.(planet)}
            </div>
            <div className="legacy-starlist-resources" aria-label={`${name} 资源与驻军`}>
              {resourceColumns.map((column, columnIndex) => (
                <div className="legacy-starlist-resource" key={column.kind}>
                  <span className={`legacy-starlist-stock${full?.[columnIndex]?" is-full":""}`} aria-label={`${column.label} ${inventory[columnIndex]}`}>
                    <LegacyGlyph kind={column.kind} size={35} />
                    <i aria-hidden="true">:</i>
                    <strong>{inventory[columnIndex]}</strong>
                  </span>
                  <span className="legacy-starlist-count" aria-label={`${column.unitLabel} ${unitCounts[columnIndex]}`}>
                    <UnitBadge kind={column.unit} />
                    <i aria-hidden="true">:</i>
                    <strong>{unitCounts[columnIndex]}</strong>
                  </span>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="legacy-starlist-enter"
              aria-label={`进入 ${name}`}
              title={`进入 ${name}`}
              onClick={() => onSelect(planet)}
            >
              <LegacyGlyph kind="arrow" size={30} />
            </button>
          </article>
        );
      })}
    </div>
  );
}
