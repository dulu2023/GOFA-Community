import type { Fleet, FleetComposition as DispatchComposition, FleetLoadoutSnapshot } from "@gofa/contracts";
import { calculateLoad, fleetHangarLoad, fleetTonnageLoad, isFreighterModel } from "@gofa/domain";
import { OriginalLoadoutRow } from "./OriginalLoadoutRow.js";
import { OriginalGlyph } from "../../components/original-ui/OriginalGlyph.js";
import { fleetCargoCapacityForShips } from "./fleet-capacity.js";
import { isOriginalProductionItem } from "@gofa/content/structure-function-rules";

const CARRIER_LABELS: Record<Fleet["carrierModel"], string> = {
  carrierMk1: "一型航母",
  carrierMk2: "二型航母",
  carrierMk3: "三型航母",
  carrierVoid: "VOID 航母"
};

function clamp(value: number, max: number): number {
  return Math.max(0, Math.min(max, value));
}

export function FleetComposition({
  fleet,
  loadout,
  value,
  onChange,
  onBack,
  onContinue,
  showTroops = true,
  allowEmpty = false
}: {
  fleet: Fleet;
  loadout?: FleetLoadoutSnapshot | null;
  value: DispatchComposition;
  onChange(value: DispatchComposition): void;
  onBack(): void;
  onContinue(): void;
  showTroops?: boolean;
  allowEmpty?: boolean;
}) {
  const readOnly = loadout?.editable === false;
  const attackShips = Object.fromEntries(
    Object.entries(value.ships).filter(([model]) => !isFreighterModel(model))
  );
  const attackComposition = { ...value, ships: attackShips };
  const combatHangarLoad = calculateLoad(attackComposition);
  const transportLoad = fleetTonnageLoad(value);
  const shipModels = Array.from(new Set(Object.keys({
    ...fleet.ships,
    ...(loadout?.fleet.ships ?? {}),
    ...(loadout?.planet?.ships ?? {})
  }))).filter(isOriginalProductionItem);
  const fleetShips = loadout?.fleet.ships ?? fleet.ships;
  const selectedShips = { ...value.ships };
  for (const model of shipModels) {
    if (isFreighterModel(model) && selectedShips[model] === undefined) {
      selectedShips[model] = fleetShips[model] ?? 0;
    }
  }
  const hangarLoad = fleetHangarLoad(selectedShips);
  const cargoCapacity = fleetCargoCapacityForShips({ ...fleet, ships: fleetShips }, selectedShips);
  const troopLimit = Math.max(0, cargoCapacity - transportLoad + value.troops);
  const hasUnits = allowEmpty || !showTroops || combatHangarLoad > 0 || value.troops > 0;

  const maxFor = (model: string) => (loadout?.fleet.ships[model] ?? fleet.ships[model] ?? 0)
    + (loadout?.planet?.ships[model] ?? 0);
  const troopMax = (loadout?.fleet.troops ?? fleet.troops) + (loadout?.planet?.troops ?? 0);
  const setShip = (model: string, count: number) => {
    onChange({
      ...value,
      ships: { ...value.ships, [model]: clamp(count, Math.min(maxFor(model), Math.max(0, fleet.capacity - hangarLoad + (selectedShips[model] ?? 0)))) }
    });
  };

  return (
    <section className="fleet-flow-panel" aria-label="舰队编成">
      <header className="original-loadout-title"><OriginalGlyph kind="carrier" size={42}/><h2>{CARRIER_LABELS[fleet.carrierModel]}</h2></header>
      <div className="original-flow-stage">舰队编成 <small>运输载荷 {transportLoad.toLocaleString("en-US")} / {cargoCapacity.toLocaleString("en-US")}</small></div>
      <div className="original-loadout-capacity"><span>机库</span><div className="original-loadout-meter"><i style={{width:`${Math.min(100,hangarLoad/Math.max(1,fleet.capacity)*100)}%`}}/></div><strong>{hangarLoad.toLocaleString("en-US")} / {fleet.capacity.toLocaleString("en-US")}</strong></div>
      <div className="fleet-composition__controls">
        {shipModels.map((model) => {
          const available = maxFor(model);
          const count = value.ships[model] ?? (isFreighterModel(model) ? fleetShips[model] ?? 0 : 0);
          return (
            <OriginalLoadoutRow key={model} itemKey={model} label={model.replace(/^fighter/, "战斗机").replace(/^bomber/, "轰炸机").replace(/^interceptor/, "拦截机").replace(/^freighter/, "运输舰")}
              baseline={fleetShips[model] ?? 0} maximum={available} capacity={fleet.capacity}
              limit={Math.max(0,fleet.capacity-hangarLoad+count)} value={count}
              editable disabled={readOnly} rangeLabel={`${model} 数量`} sliderLabel={`${model} 数量`} actionLabel={` ${model}`}
              onValueChange={count=>setShip(model,count)}/>
          );
        })}
        {showTroops ? <OriginalLoadoutRow itemKey="troops" label="地面部队"
          baseline={fleet.troops} maximum={troopMax} capacity={cargoCapacity}
          limit={troopLimit} value={value.troops} editable disabled={readOnly}
          rangeLabel="地面部队数量" sliderLabel="地面部队数量"
          onValueChange={troops=>onChange({...value,troops})}/> : null}
      </div>
      <footer className="fleet-flow-panel__commands">
        <button type="button" className="hud-command" onClick={onBack}>返回</button>
        <button type="button" className="hud-command" disabled={!hasUnits || hangarLoad > fleet.capacity || (showTroops && transportLoad > cargoCapacity)} onClick={onContinue}>下一步</button>
      </footer>
    </section>
  );
}
