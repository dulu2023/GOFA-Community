export type StarMapIconKind = 'planet'|'planet-resource'|'planet-colony'|'metal'|'crystal'|'gas'|'spyDrones'|'troops'|'carrier'|'colonize'|'citadel'|'heatmap'|'resources'|'diplomacy'|'planetAttack'|'battle';

import { LegacyGlyph, type LegacyGlyphKind } from './LegacyGlyph.js';
export function StarMapIcon({kind,size=32,disc=false}:{kind:StarMapIconKind;size?:number;disc?:boolean}) {
 const fallback:Partial<Record<StarMapIconKind,LegacyGlyphKind>>={'planet-resource':'resources','planet-colony':'colonize',heatmap:'scan',diplomacy:'alliance'};
 return <span className="legacy-star-map__icon" style={{display:'inline-flex',color:'#e7fcff',background:disc?'#12374b':'transparent',borderRadius:'50%'}}><LegacyGlyph kind={fallback[kind]??kind as LegacyGlyphKind} size={size}/></span>;
}
