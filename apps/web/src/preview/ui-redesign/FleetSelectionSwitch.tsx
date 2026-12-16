import {LegacyGlyph} from './LegacyGlyph.js';

/** Original 22:10 captures: one hull / three hulls selects single / multi mode. */
export function FleetSelectionSwitch({multiple,onChange,disabled=false}:{multiple:boolean;onChange(value:boolean):void;disabled?:boolean}) {
 return <div className="legacy-fleet-switch" role="group" aria-label="舰队选择方式">
  <span className={!multiple?'is-active':''}><LegacyGlyph kind="carrier" size={36}/></span>
  <button type="button" className={`legacy-fleet-switch-track${multiple?' is-group':''}`} role="switch" aria-checked={multiple} aria-label="多选舰队" disabled={disabled} onClick={()=>onChange(!multiple)}><i/></button>
  <span className={multiple?'is-active':''}><img src="/assets/preview-ui/carrier-controls/multi-fleet.png" width="44" height="36" alt=""/></span>
 </div>;
}
