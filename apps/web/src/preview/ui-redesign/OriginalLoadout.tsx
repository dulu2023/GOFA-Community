import { LegacyGlyph } from "./LegacyGlyph.js";
import {spyDroneTonnage} from "@gofa/domain";
import { carrierListMetrics, type PreviewCarrier, type PreviewCargo, type FleetPreviewState, type CargoKey } from "./fleet-preview-state.js";
import "./original-loadout.css";

type Props = {
  carrier: PreviewCarrier;
  depot: FleetPreviewState["depots"][string];
  tab: "ships" | "cargo";
  setTab(tab: "ships" | "cargo"): void;
  ships: Record<string, number>;
  setShips(ships: Record<string, number>): void;
  cargo: PreviewCargo;
  setCargo(cargo: PreviewCargo): void;
  onSave(): void;
  onBack(): void;
  onClose(): void;
  metrics?:ReturnType<typeof carrierListMetrics>;
  title?:string;
  pending?:boolean;
  readOnly?:boolean;
  droneEditable?:boolean;
  saveLabel?:string;
  allowReadOnlyContinue?:boolean;
  saveDisabled?:boolean;
  validationMessage?:string;
};
const assets = "/assets/preview-ui/carrier-controls/";
const shipItems = [
  ["fighter", "战斗飞船 MK I", "fighter"], ["freighterMk1", "运输飞船 MK I", "freighter"],
  ["bomber", "轰炸飞船 MK I", "bomber"], ["interceptor", "拦截飞船 MK I", "interceptor"],
  ["fighterMk2", "战斗飞船 MK II", "fighter"], ["freighterMk2", "运输飞船 MK II", "freighter"],
  ["bomberMk2", "轰炸飞船 MK II", "bomber"], ["interceptorMk2", "拦截飞船 MK II", "interceptor"],
] as const;
const cargoItems = [["metal", "金属", "metal"], ["gas", "燃气", "gas"], ["crystal", "水晶", "crystal"], ["troops", "军队", "troops"], ["spyDrones", "间谍无人机", "spyDrones"]] as const;
const number = (n: number) => n.toLocaleString("en-US");

export function MetricIcon({ cargo }: { cargo: boolean }) {
  return <svg viewBox="0 0 32 32" aria-hidden="true">{cargo ? <><path d="m17 4 9 2v23l-9-2V4Z"/><path d="m6 10 8-3v19l-8-2V10Z"/><path d="m2 12 3-1v12l-3-1V12Z"/></> : <path d="m2 16 9-11 11 4 8 8-11 10-8 2 8-10-8 4 5-9-7 2-7 6 3-7-3 1Zm12-7-3 6 10-3-7-3Z"/>}</svg>;
}

// Chinese reference: 010.loadship, 040.taskshiploadship, 040.taskshiploadgoods.
export function OriginalLoadout({ carrier, depot, tab, setTab, ships, setShips, cargo, setCargo, onSave, onBack, onClose, metrics:liveMetrics,title="航母飞船 MK III",pending=false,readOnly=false,droneEditable=true,saveLabel="确认装配",allowReadOnlyContinue=false,saveDisabled=false,validationMessage }: Props) {
  const isCargo = tab === "cargo";
  const metrics = liveMetrics ?? carrierListMetrics({ ...carrier, ships, cargo });
  const locked=carrier.moving||pending||readOnly;
  const capacity = isCargo ? metrics.cargoMax : metrics.powerMax;
  const total = isCargo ? metrics.cargo : metrics.power;
  const items = isCargo ? cargoItems : shipItems;
  const overCapacity = metrics.cargo > metrics.cargoMax || metrics.power > metrics.powerMax;
  const update = (key: string, requested: number) => {
    if (locked || (!droneEditable && key==="spyDrones") || !Number.isFinite(requested)) return;
    const current = isCargo ? cargo[key as CargoKey] : ships[key] ?? 0;
    const available = isCargo ? carrier.cargo[key as CargoKey] + depot.cargo[key as CargoKey] : (carrier.ships[key] ?? 0) + (depot.ships[key] ?? 0);
    const unitLoad = key === "spyDrones" ? spyDroneTonnage(1) : 1;
    const maximum = Math.min(available, Math.max(0, Math.floor((capacity - total + current * unitLoad) / unitLoad)));
    const value = Math.max(0, Math.min(maximum, Math.round(requested)));
    if (isCargo) setCargo({ ...cargo, [key]: value });
    else setShips({ ...ships, [key]: value });
  };
  return <div className="original-loadout" aria-label="航母装配">
    <header className="original-loadout-title">
      <LegacyGlyph kind="carrier" size={42} /><h2>{title}</h2>
      <button type="button" aria-label="关闭面板" disabled={pending} onClick={onClose}><img src={`${assets}close.svg`} alt="" /></button>
    </header>
    <div className="original-loadout-section"><span>{isCargo ? "货物" : "船舶"}</span><MetricIcon cargo={isCargo} /></div>
    <div className="original-loadout-capacity" aria-label={isCargo ? "载荷容量" : "机库容量"}>
      <span>{isCargo ? "吨位:" : "机库空间:"}</span>
      <div className="original-loadout-meter" role="meter" aria-label={isCargo ? "已用载荷" : "已用机库"} aria-valuemin={0} aria-valuemax={capacity} aria-valuenow={Math.min(total, capacity)} aria-valuetext={`${number(total)} / ${number(capacity)}${total > capacity ? "，超出容量" : ""}`}><i style={{ width: `${capacity ? Math.min(100, total / capacity * 100) : 0}%` }} /></div>
      <strong>{number(total)} / {number(capacity)}</strong>
    </div>
    <div className="original-loadout-rows" key={tab}>
      {items.map(([key, label, icon]) => {
        const rowLocked=locked || (!droneEditable && key==="spyDrones");
        const value = isCargo ? cargo[key as CargoKey] : ships[key] ?? 0;
        const stock = isCargo ? carrier.cargo[key as CargoKey] + depot.cargo[key as CargoKey] : (carrier.ships[key] ?? 0) + (depot.ships[key] ?? 0);
        const available = Math.max(0, stock - value);
        const unitLoad = key === "spyDrones" ? spyDroneTonnage(1) : 1;
        const limit = Math.min(stock, Math.max(0, Math.floor((capacity - total + value * unitLoad) / unitLoad)));
        const step = 1;
        // Full travel is 100% of this row's available stock and spare capacity.
        // Preserve overloads so reducing freighters never discards cargo.
        const rangeMax = Math.max(value, limit);
        const sliderLabel = `${label}${isCargo ? "" : " "}携带数量`;
        return <div className="original-loadout-row" key={key} title={!droneEditable&&key==="spyDrones"?"请在派遣时调整间谍无人机":undefined}>
          <img className={`original-loadout-insignia${icon === "spyDrones" ? " original-loadout-insignia--drone" : ""}`} src={`${assets}loadout-${icon}.png`} alt="" />
          <strong className="original-loadout-name">{label}</strong>
          <span className="original-loadout-available" aria-label={`${label}星球可用 ${number(available)}`}>{number(available)}</span>
          <button type="button" className="original-loadout-step original-loadout-minus" aria-label={`减少${label}`} disabled={rowLocked || value === 0} onClick={() => update(key, value - step)}><img src={`${assets}loadout-minus.svg`} alt="" /></button>
          <div className="original-loadout-range"><input type="range" aria-label={sliderLabel} aria-valuenow={value} aria-valuetext={`${number(value)}（${rangeMax ? Math.round(value / rangeMax * 100) : 0}%）`} min={0} max={rangeMax} step={1} value={value} style={{ backgroundSize: `${rangeMax ? value / rangeMax * 100 : 0}% 4px` }} disabled={rowLocked || rangeMax === 0} onChange={event => update(key, Number(event.target.value))} /></div>
          <button type="button" className="original-loadout-step original-loadout-plus" aria-label={`增加${label}`} disabled={rowLocked || value >= limit} onClick={() => update(key, value + step)}><img src={`${assets}loadout-plus.svg`} alt="" /></button>
          <span className="original-loadout-carried" aria-label={`${label}已携带 ${number(value)}`}>{number(value)}</span>
        </div>;
      })}
    </div>
    {metrics.power > metrics.powerMax && <p className="original-loadout-warning" role="status">机库超过当前航母容量，请先卸下部分飞船。</p>}
    {isCargo && metrics.cargo > metrics.cargoMax && <p className="original-loadout-warning" role="status">载荷超过当前运输舰容量，请先卸下部分货物。</p>}
    {validationMessage && <p className="original-loadout-warning" role="status">{validationMessage}</p>}
    {carrier.moving && <p className="original-loadout-warning" role="status">航母航行中，暂时无法调整装配。</p>}
    <footer className="original-loadout-footer">
      <button type="button" disabled={pending} onClick={isCargo ? () => setTab("ships") : onBack}><img src={`${assets}previous.svg`} alt="" /><span>返回</span></button>
      <button type="button" disabled={pending || (isCargo && (saveDisabled || overCapacity || (locked && !allowReadOnlyContinue)))} onClick={isCargo ? onSave : () => setTab("cargo")}><span>{pending ? "正在确认" : isCargo ? saveLabel : "继续"}</span><img src={`${assets}next.svg`} alt="" /></button>
    </footer>
  </div>;
}
