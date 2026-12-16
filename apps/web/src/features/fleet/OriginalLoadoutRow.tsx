import { OriginalGlyph } from "../../components/original-ui/OriginalGlyph.js";
import "./original-loadout.css";
export function OriginalLoadoutRow({ baseline, maximum, capacity, limit, itemKey, label, editable, disabled, value, rangeLabel="舰队数量", sliderLabel, actionLabel=label, onValueChange }: {
  baseline: number;
  maximum: number;
  capacity: number;
  limit: number;
  itemKey: string;
  label: string;
  rangeLabel?: string;
  sliderLabel?: string;
  actionLabel?: string;
  editable: boolean;
  disabled: boolean;
  value: number;
  onValueChange(value: number): void;
}) {
  const icon = itemKey.startsWith("fighter") ? "fighter" : itemKey.startsWith("bomber") ? "bomber" : itemKey.startsWith("interceptor") ? "interceptor" : itemKey.startsWith("freighter") ? "freighter" : itemKey;
  const update = (requested: number) => onValueChange(Math.max(0,Math.min(maximum,limit,Math.trunc(Number.isFinite(requested)?requested:0))));
  const blocked = disabled || !editable;
  const rangeMax = Math.max(value, Math.min(maximum, limit, capacity));
  return (
    <section className="original-loadout-row" role="group" aria-label={label}>
      {itemKey === "spyDrones" ? <img className="original-loadout-insignia original-loadout-insignia--drone" src="/assets/preview-ui/carrier-controls/loadout-spyDrones.png" alt=""/> : ["fighter","bomber","interceptor","freighter","metal","gas","crystal","troops"].includes(icon) ? <img className="original-loadout-insignia" src={`/assets/preview-ui/carrier-controls/loadout-${icon}.png`} alt="" /> : <OriginalGlyph kind="carrier" size={38}/>}
      <strong className="original-loadout-name">{label}</strong>
      <span className="original-loadout-available" title={`星球可用 ${Math.max(0,maximum-value)}`}>{Math.max(0,maximum-value).toLocaleString("en-US")}</span>
      <button type="button" className="original-loadout-step original-loadout-minus" aria-label={`减少${actionLabel}`} disabled={blocked || value===0} onClick={()=>update(value-1)}><img src="/assets/preview-ui/carrier-controls/loadout-minus.svg" alt="" /></button>
      <div className="original-loadout-range"><input type="range" aria-label={sliderLabel ?? `${rangeLabel}滑杆`} aria-valuetext={`${value}（${rangeMax?Math.round(value/rangeMax*100):0}%）`} min={0} max={rangeMax} value={value} disabled={blocked||rangeMax===0} onChange={event=>update(Number(event.target.value))} style={{backgroundSize:`${rangeMax?value/rangeMax*100:0}% 4px`}} /></div>
      <button type="button" className="original-loadout-step original-loadout-plus" aria-label={`增加${actionLabel}`} disabled={blocked || value>=Math.min(maximum,limit)} onClick={()=>update(value+1)}><img src="/assets/preview-ui/carrier-controls/loadout-plus.svg" alt="" /></button>
      {editable ? <input className="original-loadout-carried" type="number" aria-label={rangeLabel} title={`原携带 ${baseline}`} min={0} max={Math.min(maximum,limit)} value={value} disabled={disabled} onChange={event=>update(Number(event.target.value))}/> : <span className="original-loadout-carried">携带 {value}</span>}
    </section>
  );
}
