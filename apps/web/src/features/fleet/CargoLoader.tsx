import type { Fleet, ResourceSet } from "@gofa/contracts";
import { fleetHangarLoad, fleetTonnageLoad, spyDroneTonnage } from "@gofa/domain";
import { OriginalLoadoutRow } from "./OriginalLoadoutRow.js";
import { OriginalGlyph } from "../../components/original-ui/OriginalGlyph.js";
import { FleetTonnageMeter } from "./FleetTonnageMeter.js";

const CARRIER_LABELS: Record<Fleet["carrierModel"], string> = {
  carrierMk1: "一型航母",
  carrierMk2: "二型航母",
  carrierMk3: "三型航母",
  carrierVoid: "VOID 航母"
};

const RESOURCES: ReadonlyArray<{ key: keyof ResourceSet; label: string }> = [
  { key: "metal", label: "金属" },
  { key: "gas", label: "气体" },
  { key: "crystal", label: "晶体" }
];

type TransportCargo = ResourceSet & { spyDrones?: number };

function cargoTotal(cargo: ResourceSet): number {
  return cargo.metal + cargo.gas + cargo.crystal;
}

export function CargoLoader({
  fleet,
  inventory,
  availableSpyDrones = 0,
  troops,
  troopMaximum,
  onTroopsChange,
  value,
  allowEmpty = false,
  onChange,
  onBack,
  onContinue
}: {
  fleet: Fleet;
  inventory: ResourceSet;
  availableSpyDrones?: number;
  troops?: number;
  troopMaximum?: number;
  onTroopsChange?(value: number): void;
  value: TransportCargo;
  allowEmpty?: boolean;
  onChange(value: TransportCargo): void;
  onBack(): void;
  onContinue(value: TransportCargo): void;
}) {
  const selectedTroops = troops ?? fleet.troops;
  const available = Math.max(0, fleet.cargoCapacity - selectedTroops);
  const resourceUsed = cargoTotal(value);
  const spyDrones = value.spyDrones ?? 0;
  const droneLoad = spyDroneTonnage(spyDrones);
  const used = resourceUsed + droneLoad;
  const hasDispatchPayload = allowEmpty
    ? true
    : onTroopsChange !== undefined
      ? selectedTroops > 0 || fleetHangarLoad(fleet.ships) > 0
      : resourceUsed > 0 || spyDrones > 0;
  const valid = hasDispatchPayload
    && fleetTonnageLoad({ ...fleet, troops: selectedTroops, cargo: value, spyDrones }) <= fleet.cargoCapacity
    && fleetHangarLoad(fleet.ships) <= fleet.capacity
    && RESOURCES.every(({ key }) => value[key] <= inventory[key] + fleet.cargo[key])
    && spyDrones <= availableSpyDrones + (fleet.spyDrones ?? 0);

  const setResource = (resource: keyof ResourceSet, requested: number) => {
    const usedByOthers = resourceUsed - value[resource] + droneLoad;
    const maximum = Math.max(
      0,
      Math.min(inventory[resource] + fleet.cargo[resource], available - usedByOthers)
    );
    onChange({
      ...value,
      [resource]: Math.max(0, Math.min(maximum, Math.trunc(requested)))
    });
  };

  const setSpyDrones = (requested: number) => {
    const maximum = Math.max(
      0,
      Math.min(availableSpyDrones + (fleet.spyDrones ?? 0), available - resourceUsed)
    );
    onChange({ ...value, spyDrones: Math.max(0, Math.min(maximum, Math.trunc(requested))) });
  };

  return (
    <section className="fleet-flow-panel" aria-label="货物装载">
      <header className="original-loadout-title"><OriginalGlyph kind="carrier" size={42}/><h2>{CARRIER_LABELS[fleet.carrierModel]}</h2></header>
      <div className="original-flow-stage">装载货物</div>
      <FleetTonnageMeter capacity={fleet.cargoCapacity} troops={selectedTroops} cargo={value} spyDrones={spyDrones} />
      <div className="fleet-composition__controls">
        {available <= 0 ? <p className="fleet-flow-panel__empty">该舰队没有剩余运载容量</p> : null}
        {onTroopsChange ? <OriginalLoadoutRow itemKey="troops" label="地面部队"
          baseline={fleet.troops} maximum={troopMaximum ?? selectedTroops} capacity={fleet.cargoCapacity}
          limit={Math.max(0, fleet.cargoCapacity - used)} value={selectedTroops}
          editable disabled={false} rangeLabel="地面部队数量" sliderLabel="地面部队数量" onValueChange={onTroopsChange}/> : null}
        {RESOURCES.map(({ key, label }) => <OriginalLoadoutRow key={key} itemKey={key} label={label}
          baseline={fleet.cargo[key]} maximum={inventory[key] + fleet.cargo[key]} capacity={fleet.cargoCapacity}
          limit={Math.max(0,available-droneLoad-resourceUsed+value[key])} value={value[key]}
          editable disabled={false} rangeLabel={`${label} 数量`} sliderLabel={`${label} 数量`} actionLabel={` ${label}`}
          onValueChange={count=>setResource(key,count)}/>)}
        <OriginalLoadoutRow itemKey="spyDrones" label="间谍无人机" baseline={fleet.spyDrones ?? 0}
          maximum={availableSpyDrones + (fleet.spyDrones ?? 0)} capacity={fleet.cargoCapacity}
          limit={Math.max(0,available-resourceUsed)} value={spyDrones} editable disabled={false}
          rangeLabel="间谍无人机 数量" sliderLabel="间谍无人机 数量" actionLabel=" 间谍无人机" onValueChange={setSpyDrones}/>

      </div>
      <footer className="fleet-flow-panel__commands">
        <button type="button" className="hud-command" onClick={onBack}>返回</button>
        <button type="button" className="hud-command" disabled={!valid} onClick={() => onContinue(value)}>下一步</button>
      </footer>
    </section>
  );
}
