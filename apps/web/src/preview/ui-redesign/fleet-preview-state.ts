import { carrierHangarCapacity, carrierUpgradeGodstoneCost, fleetHangarLoad, fleetTonnageCapacity, type CarrierGodstoneType } from "@gofa/domain";
import { carrierRules } from "@gofa/content/carrier-rules";

export type CargoKey = "metal" | "gas" | "crystal" | "troops" | "spyDrones";
export type PreviewCargo = Record<CargoKey, number>;
export type PreviewCarrier = {
  name: string; model?: string; level: number; color: CarrierGodstoneType | null;
  target: string; planet: string | null; eta: string; moving: boolean;
  avoiding: boolean; group: string | null; ships: Record<string, number>; cargo: PreviewCargo;
};
export type FleetPreviewState = {
  carriers: PreviewCarrier[];
  depots: Record<string, { ships: Record<string, number>; cargo: PreviewCargo }>;
  godstones: Record<CarrierGodstoneType, number>;
};
const emptyCargo = (): PreviewCargo => ({ metal: 0, gas: 0, crystal: 0, troops: 0, spyDrones: 0 });
export function createFleetPreviewState(): FleetPreviewState {
  const carriers: PreviewCarrier[] = [
    { name: "Claymore", level: 0, color: null, target: "LOUDVOR1", planet: "desert", eta: "", moving: false, avoiding: false, group: null, ships: { fighter: 60, freighterMk1: 60, bomber: 20, interceptor: 10 }, cargo: emptyCargo() },
    { name: "Kami", level: 5, color: "yellowGodstone", target: "TOVEL5", planet: "ice", eta: "10m 24s", moving: false, avoiding: false, group: "远征编队", ships: { fighterMk2: 50, freighterMk2: 100, interceptorMk2: 25 }, cargo: emptyCargo() },
    { name: "Spider", level: 2, color: "yellowGodstone", target: "ENOV3", planet: "desert", eta: "02h 40m", moving: true, avoiding: true, group: "远征编队", ships: { fighter: 60, freighterMk2: 100 }, cargo: { ...emptyCargo(), metal: 500000 } },
    { name: "Zumba", level: 0, color: null, target: "ENOV3", planet: "desert", eta: "04h 31m", moving: true, avoiding: true, group: null, ships: { fighter: 50, freighterMk2: 100 }, cargo: { ...emptyCargo(), metal: 300000 } },
    { name: "Barracuda", level: 4, color: "yellowGodstone", target: "ENOV3", planet: "desert", eta: "03h 6m", moving: true, avoiding: true, group: "远征编队", ships: { fighter: 70, freighterMk2: 100 }, cargo: { ...emptyCargo(), gas: 300000 } },
  ];
  return {
    carriers,
    depots: Object.fromEntries([...new Set(carriers.map(carrier => carrier.target))].map(target => [target, {
      ships: { fighter: 120, bomber: 60, interceptor: 90, freighterMk1: 80, fighterMk2: 80, bomberMk2: 60, interceptorMk2: 60, freighterMk2: 40, fighterMk3: 20, bomberMk3: 10, interceptorMk3: 10 },
      cargo: { metal: 1200000, gas: 800000, crystal: 400000, troops: 8000, spyDrones: 5000 },
    }])),
    godstones: { redGodstone: 42, blueGodstone: 32, yellowGodstone: 64 },
  };
}
export const cargoLoad = (cargo: PreviewCargo) => Object.values(cargo).reduce((sum, value) => sum + value, 0);
export function carrierListMetrics(carrier: PreviewCarrier) {
  return {
    power: fleetHangarLoad(carrier.ships), powerMax: carrierHangarCapacity("carrierMk3", carrier.level),
    cargo: cargoLoad(carrier.cargo), cargoMax: fleetTonnageCapacity(carrier.ships),
  };
}

// Preview state only. Production commands, editability and inventory ownership
// still belong to the existing fleet loadout API when this UI is integrated.
export function applyPreviewLoadout(state: FleetPreviewState, name: string, ships: Record<string, number>, cargo: PreviewCargo): FleetPreviewState {
  const carrier = state.carriers.find(item => item.name === name);
  if (!carrier || carrier.moving) return state;
  const depot = state.depots[carrier.target]!;
  const allShips = [...new Set([...Object.keys(carrier.ships), ...Object.keys(depot.ships), ...Object.keys(ships)])];
  if (allShips.some(model => !Number.isInteger(ships[model] ?? 0) || (ships[model] ?? 0) < 0 || (ships[model] ?? 0) > (carrier.ships[model] ?? 0) + (depot.ships[model] ?? 0))) return state;
  if (fleetHangarLoad(ships) > carrierHangarCapacity("carrierMk3", carrier.level) || cargoLoad(cargo) > fleetTonnageCapacity(ships)) return state;
  const cargoKeys = Object.keys(depot.cargo) as CargoKey[];
  if (cargoKeys.some(key => !Number.isInteger(cargo[key]) || cargo[key] < 0 || cargo[key] > carrier.cargo[key] + depot.cargo[key])) return state;
  const depotShips = Object.fromEntries(allShips.map(model => [model, (depot.ships[model] ?? 0) + (carrier.ships[model] ?? 0) - (ships[model] ?? 0)]));
  const depotCargo = { ...depot.cargo };
  for (const key of cargoKeys) depotCargo[key] += carrier.cargo[key] - cargo[key];
  return { ...state,
    carriers: state.carriers.map(item => item.name === name ? { ...item, ships: { ...ships }, cargo: { ...cargo } } : item),
    depots: { ...state.depots, [carrier.target]: { ships: depotShips, cargo: depotCargo } },
  };
}
export function upgradePreviewCarrier(state: FleetPreviewState, name: string, color: CarrierGodstoneType): FleetPreviewState {
  const carrier = state.carriers.find(item => item.name === name);
  if (!carrier || carrier.moving || carrier.level >= carrierRules.maximumLevel || (carrier.color !== null && carrier.color !== color)) return state;
  const cost = carrierUpgradeGodstoneCost(carrier.level + 1);
  if (state.godstones[color] < cost) return state;
  return { ...state, carriers: state.carriers.map(item => item.name === name ? { ...item, color, level: item.level + 1 } : item), godstones: { ...state.godstones, [color]: state.godstones[color] - cost } };
}
