import type { ResourceSet } from "@gofa/contracts";
import { spyDroneTonnage } from "@gofa/domain";

function cargoTotal(cargo: ResourceSet): number {
  return cargo.metal + cargo.gas + cargo.crystal;
}

function percentage(value: number, capacity: number): number {
  return capacity <= 0 ? 0 : value / capacity * 100;
}

function count(value: number): string {
  return value.toLocaleString("en-US");
}

export function FleetTonnageMeter({ capacity, troops, cargo, spyDrones = 0 }: {
  capacity: number;
  troops: number;
  cargo: ResourceSet;
  spyDrones?: number;
}) {
  const resourceLoad = cargoTotal(cargo);
  const droneLoad = spyDroneTonnage(spyDrones);
  const used = resourceLoad + troops + droneLoad;
  const remaining = Math.max(0, capacity - used);
  const visibleResources = Math.min(resourceLoad, capacity);
  const visibleTroops = Math.min(troops, Math.max(0, capacity - visibleResources));

  return (
    <section
      className={`fleet-tonnage-meter${used > capacity ? " is-overloaded" : ""}`}
      role="progressbar"
      aria-label="舰队吨位"
      aria-valuemin={0}
      aria-valuemax={capacity}
      aria-valuenow={Math.min(used, capacity)}
      aria-valuetext={`已使用 ${used}，总吨位 ${capacity}`}
    >
      <header>
        <span>吨位</span>
        <strong>{count(used)} / {count(capacity)}</strong>
      </header>
      <div className="fleet-tonnage-meter__track" aria-hidden="true">
        <span
          className="fleet-tonnage-meter__resources"
          style={{ width: `${percentage(visibleResources, capacity)}%` }}
        />
        <span
          className="fleet-tonnage-meter__troops"
          style={{ width: `${percentage(visibleTroops, capacity)}%` }}
        />
      </div>
      <ul className="fleet-tonnage-meter__legend" aria-label="吨位占用明细">
        <li><i className="is-resources" aria-hidden="true" />资源 {count(resourceLoad)}</li>
        {spyDrones > 0 ? <li><i className="is-resources" aria-hidden="true" />无人机 {count(spyDrones)} 架 / {count(droneLoad)} 吨</li> : null}
        <li><i className="is-troops" aria-hidden="true" />部队 {count(troops)}</li>
        <li><i className="is-remaining" aria-hidden="true" />剩余 {count(remaining)}</li>
      </ul>
    </section>
  );
}
