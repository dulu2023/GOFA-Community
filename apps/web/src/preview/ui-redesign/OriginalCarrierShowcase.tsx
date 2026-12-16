import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { LegacyGlyph } from "./LegacyGlyph.js";
import {planetBodyArt} from './planet-art.js';
import { FleetInsignia } from "./LegacyFleetListRows.js";
import { carrierListMetrics, type PreviewCarrier } from "./fleet-preview-state.js";
import { carrierUpgradeGodstoneCost, resolveCarrierStats } from "@gofa/domain";
import { carrierRules, CARRIER_MODELS } from "@gofa/content/carrier-rules";
import "./original-carrier-showcase.css";
import {carrierLevelLabel,carrierModelLabel,carrierThumbnail} from "./carrier-presentation.js";

type Props = {
  carrier: PreviewCarrier;
  godstones: Record<"redGodstone" | "blueGodstone" | "yellowGodstone", number> | null;
  canPrevious: boolean;
  canNext: boolean;
  onClose(): void;
  onBack(): void;
  onLoadout?():void;
  onPlanet?():void;
  onInfo?():void;
  onDelete?():void;
  avoidDisabled?:boolean;
  groupDisabled?:boolean;
  onPrevious(): void;
  onNext(): void;
  onAvoid(value: boolean): void;
  onUpgrade(color: "redGodstone" | "blueGodstone" | "yellowGodstone"): void;
  metrics?:ReturnType<typeof carrierListMetrics>;
  live?:boolean;
  readOnly?:boolean;
};
const asset = (name: string) => `/assets/preview-ui/carrier-controls/${name}.svg`;

function Control({ name, label, className, onClick, disabled = false }: {
  name: string; label: string; className: string; onClick?: () => void; disabled?: boolean;
}) {
  return <button type="button" className={`carrier-reference-control ${className}`} aria-label={label} title={label} onClick={onClick} disabled={disabled}>
    <img src={asset(name)} alt="" draggable={false} />
  </button>;
}

// Visual authority: $rar/gofa res/060.shipmanagement.bmp (Chinese, 960 × 640).
// The stage scales as one composition. Preview state and commands are unchanged.
export function OriginalCarrierShowcase({ carrier, godstones, canPrevious, canNext, onClose, onBack, onPlanet, onInfo, onDelete, onPrevious, onNext, onAvoid, onUpgrade, metrics:liveMetrics,live=false,readOnly=false,avoidDisabled=false,groupDisabled=false }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ scale: 1, width: 960, height: 640, portrait: false });
  useLayoutEffect(() => {
    const element = host.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (!width || !height) return;
      const portrait = width < 600;
      const scale = portrait ? 1 : Math.min(1, Math.max(.75, Math.min(width / 960, height / 640)));
      setLayout({ scale, width: width / scale, height: Math.max(portrait ? 700 : 500, height / scale), portrait });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const metrics = liveMetrics ?? carrierListMetrics(carrier);
  const maximum = carrier.level >= carrierRules.maximumLevel;
  const nextLevel = Math.min(carrier.level + 1, carrierRules.maximumLevel);
  const upgradeCost = carrierUpgradeGodstoneCost(nextLevel);
  const selectedColor = carrier.color;
  const model = CARRIER_MODELS.find(model => model === carrier.model) ?? "carrierMk3";
  const bonus = selectedColor ? resolveCarrierStats({ ruleVersion: "slice-carrier-2", model, level: nextLevel, godstoneType: selectedColor }).effectBonusPpm / 10000 : 0;
  const effect = selectedColor === "yellowGodstone" ? `将航母飞船的速度增加 ${bonus}%` : selectedColor === "redGodstone" ? `将战斗飞船和轰炸飞船的伤害增加 ${bonus}%` : `将拦截飞船和战斗飞船的防御力和生命值增加 ${bonus}%`;
  const colors = ["redGodstone", "blueGodstone", "yellowGodstone"] as const;
  const crystal = (color: typeof colors[number]) => <svg className="carrier-reference-crystals" viewBox="0 0 28 32" style={{ color: { redGodstone: "#ff061b", blueGodstone: "#009fec", yellowGodstone: "#f2f000" }[color] }} aria-hidden="true"><path d="m5 4 4 8H1l4-8Zm15-3 5 10h-8l3-10Zm-7 12 10 18H3l10-18Zm12 1 3 7h-6l3-7Z" fill="currentColor"/></svg>;
  return <div className="carrier-reference" data-portrait={layout.portrait} ref={host}>
    <div className="carrier-reference-stage" style={{ "--carrier-scale": layout.scale, width: layout.width, height: layout.height } as CSSProperties}>
      <header className="carrier-reference-title">
        <svg className="carrier-reference-title-lines" viewBox={`0 0 ${layout.width} 68`} aria-hidden="true">
          <path d={`M18 66H77L123 20M95 66H${layout.width - 139}L${layout.width - 93} 20`} fill="none" stroke="#00c9eb" />
        </svg>
        <LegacyGlyph kind="carrier" size={42} />
        <h2>管理舰队</h2>
        <Control name="close" label="关闭面板" className="carrier-reference-close" onClick={onClose} />
      </header>
      <section className="carrier-reference-summary" aria-label="航母状态">
        <span className="carrier-reference-badge"><FleetInsignia /></span>
        <div className="carrier-reference-name"><strong>{carrier.name}</strong><small>{carrierLevelLabel(carrier.model,carrier.level)}</small></div>
        <div className="carrier-reference-target"><strong>{carrier.target}</strong>{carrier.eta && <small>{carrier.eta}</small>}</div>
        <button type="button" className="carrier-reference-planet" aria-label={`聚焦星球 ${carrier.target}`} onClick={onPlanet} disabled={!onPlanet}>{carrier.planet?<img src={planetBodyArt(carrier.planet)} alt={`${carrier.target} 星球`} />:null}</button>
        <div className="carrier-reference-metrics">
          {(["power", "cargo"] as const).map(kind => <div key={kind}>
            <svg viewBox="0 0 32 32" aria-hidden="true">{kind === "power" ? <path d="m2 16 9-11 11 4 8 8-11 10-8 2 8-10-8 4 5-9-7 2-7 6 3-7-3 1Zm12-7-3 6 10-3-7-3Z" /> : <><path d="m17 4 9 2v23l-9-2V4Z"/><path d="m6 10 8-3v19l-8-2V10Z" opacity=".8"/><path d="m2 12 3-1v12l-3-1V12Z" opacity=".55"/></>}</svg>
            <span>{metrics[kind]}/{metrics[`${kind}Max`]}<i style={{ width: `${metrics[`${kind}Max`] ? Math.min(100, metrics[kind] / metrics[`${kind}Max`] * 100) : 0}%` }} /></span>
          </div>)}
        </div>
      </section>
      <img className={`carrier-reference-hull${model === "carrierMk3" ? " carrier-reference-hull--mk3" : ""}`} src={carrierThumbnail(model)} alt={`${carrier.name} 航母飞船 ${carrierModelLabel(model)}`} draggable={false} />
      <label className="carrier-reference-avoid">
        <span className={`carrier-reference-checkbox${carrier.avoiding ? " is-checked" : ""}`}><input type="checkbox" aria-label="避免作战" disabled={avoidDisabled} checked={carrier.avoiding} onChange={event => onAvoid(event.target.checked)} /><img src={asset(carrier.avoiding ? "avoid-checked" : "avoid")} alt="" /></span>
        <svg viewBox="0 0 42 26" aria-hidden="true"><circle cx="30" cy="4" r="3"/><path d="m16 10 9-3 7 7 6 1m-14-6-6 9-10 2m14-7 5 6-3 5M2 9h10M0 15h10M1 23h8" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/></svg>
        <span>避免作战</span>
      </label>
      <Control name="previous" label="上一个舰队" className="carrier-reference-previous" onClick={onPrevious} disabled={!canPrevious} />
      <Control name="next" label="下一个舰队" className="carrier-reference-next" onClick={onNext} disabled={!canNext} />
      <Control name="info" label="航母信息" className="carrier-reference-info" onClick={onInfo} disabled={!onInfo} />
      <button type="button" className="carrier-reference-group" aria-label="更改航母船群" onClick={onBack} disabled={groupDisabled}>
        <img src={asset("group")} alt="" /><span><small>{carrier.group ?? ""}</small><strong>更改航母飞船集群</strong></span>
      </button>
      <Control name="delete" label="删除舰队" className="carrier-reference-delete" onClick={onDelete} disabled={!onDelete||readOnly||carrier.moving} />
      {selectedColor ? <section className="carrier-reference-upgraded" aria-label="航母升级">
        <div className="carrier-reference-upgraded-copy">
          <div>{maximum ? <span className="carrier-reference-max">已达最大负荷限制！</span> : <span>升级 {nextLevel}，花费 <em>{godstones?`${upgradeCost}/${godstones[selectedColor]}`:''}</em></span>}{crystal(selectedColor)}</div>
          <p>{effect}</p>
        </div>
        <Control name="upgrade" label={maximum ? "航母已满级" : `升级航母至 ${nextLevel} 级`} className="carrier-reference-upgraded-button" onClick={() => onUpgrade(selectedColor)} disabled={readOnly || maximum || carrier.moving || !godstones || godstones[selectedColor] < upgradeCost} />
      </section> : <section className="carrier-reference-upgrades" aria-label="航母升级">
        <h3>升级你的航母飞船:</h3>
        <svg className="carrier-reference-upgrade-line" viewBox="0 0 444 34" aria-hidden="true"><path d="M0 33H411L443 1" stroke="#00c9eb" fill="none"/></svg>
        {colors.map((color, index) => <div className={`carrier-reference-stat carrier-reference-stat--${index}`} key={color}>
          <span>{["进攻", "防御", "速度"][index]}: {crystal(color)}</span>
          <b>{godstones?`${upgradeCost}/${godstones[color]}`:''}</b>
          <Control name="upgrade" label={`使用${["红色", "蓝色", "黄色"][index]}神石升级`} className="carrier-reference-upgrade-button" onClick={() => onUpgrade(color)} disabled={readOnly || maximum || carrier.moving || !godstones || godstones[color] < upgradeCost} />
        </div>)}
      </section>}
    </div>
  </div>;
}
