import { createCommandKey } from "../../api/command-key.js";
import {
  CommanderSkillSnapshotSchema,
  FleetLoadoutMultiPreviewResultSchema,
  FleetLoadoutMultiResultSchema,
  FleetLoadoutSnapshotSchema,
  type FleetLoadoutSnapshot
} from "@gofa/contracts";
import { allocateCapacityTieredTotals, fleetHangarLoad, fleetTonnageCapacity, fleetTonnageLoad } from "@gofa/domain";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, type ApiClient } from "../../api/client.js";
import { fleetCargoCapacityForShips } from "../../features/fleet/fleet-capacity.js";
import { OriginalLoadout } from "./OriginalLoadout.js";
import type { PreviewCargo, PreviewCarrier } from "./fleet-preview-state.js";

const SHIP_MODELS = [
  "fighter", "bomber", "interceptor", "freighterMk1", "freighterMk2",
  "fighterMk2", "bomberMk2", "interceptorMk2"
] as const;
const CARGO_KEYS = ["metal", "gas", "crystal", "troops", "spyDrones"] as const;

type Draft = { ships: Record<string, number>; cargo: PreviewCargo };

function fleetCargoValue(snapshot: FleetLoadoutSnapshot, key: typeof CARGO_KEYS[number]): number {
  if (key === "troops") return snapshot.fleet.troops;
  if (key === "spyDrones") return snapshot.fleet.spyDrones ?? 0;
  return snapshot.fleet.cargo[key];
}

function planetCargoValue(snapshot: FleetLoadoutSnapshot, key: typeof CARGO_KEYS[number]): number {
  if (!snapshot.planet) return 0;
  if (key === "troops") return snapshot.planet.troops;
  if (key === "spyDrones") return snapshot.planet.spyDrones ?? 0;
  return snapshot.planet.resources[key];
}

export function createTotalLoadoutDraft(snapshots: readonly FleetLoadoutSnapshot[]): Draft {
  const ships = Object.fromEntries(SHIP_MODELS.map(model => [
    model,
    snapshots.reduce((sum, snapshot) => sum + (snapshot.fleet.ships[model] ?? 0), 0)
  ]));
  const cargo = Object.fromEntries(CARGO_KEYS.map(key => [
    key,
    snapshots.reduce((sum, snapshot) => sum + fleetCargoValue(snapshot, key), 0)
  ])) as PreviewCargo;
  return { ships, cargo };
}

export function createTotalLoadoutDepot(
  snapshots: readonly FleetLoadoutSnapshot[]
): { ships: Record<string, number>; cargo: PreviewCargo } {
  const planetIds = new Set(snapshots.map(snapshot => snapshot.planet?.id).filter(Boolean));
  const planet = planetIds.size === 1 ? snapshots[0]?.planet : null;
  const ships = Object.fromEntries(SHIP_MODELS.map(model => [model, planet?.ships[model] ?? 0]));
  const cargo = Object.fromEntries(CARGO_KEYS.map(key => [key, planet ? planetCargoValue(snapshots[0]!, key) : 0])) as PreviewCargo;
  return { ships, cargo };
}

type TieredShipPlan = {
  targetsByFleetId: ReadonlyMap<string, Record<string, number>>;
  remaining: Readonly<Record<string, number>>;
  readOnlyLoad: number;
};

function editableShips(snapshot: FleetLoadoutSnapshot): Record<string, number> {
  return Object.fromEntries(SHIP_MODELS.map(model => [model, snapshot.fleet.ships[model] ?? 0]));
}

function createTieredShipPlan(
  snapshots: readonly FleetLoadoutSnapshot[],
  totalShips: Readonly<Record<string, number>>
): TieredShipPlan {
  let readOnlyLoad = 0;
  const items = snapshots.map(snapshot => {
    const editable = editableShips(snapshot);
    const retainedLoad = Math.max(0, fleetHangarLoad(snapshot.fleet.ships) - fleetHangarLoad(editable));
    readOnlyLoad += retainedLoad;
    return { id: snapshot.fleet.id, capacity: Math.max(0, snapshot.fleet.capacity - retainedLoad) };
  });
  const allocation = allocateCapacityTieredTotals({
    items,
    keys: SHIP_MODELS,
    totals: Object.fromEntries(SHIP_MODELS.map(model => [model, totalShips[model] ?? 0])) as Record<typeof SHIP_MODELS[number], number>
  });
  return { targetsByFleetId: allocation.targetsById, remaining: allocation.remaining, readOnlyLoad };
}

function totalCargoCapacity(
  snapshots: readonly FleetLoadoutSnapshot[],
  totalShips: Readonly<Record<string, number>>,
  fallbackCargoTonnageMultiplierPpm = 1_000_000
): number {
  const plan = createTieredShipPlan(snapshots, totalShips);
  const cargoTonnageMultiplierPpm = inferCargoTonnageMultiplierPpm(snapshots)
    ?? fallbackCargoTonnageMultiplierPpm;
  return snapshots.reduce((capacity, snapshot) => capacity + fleetCargoCapacityForShips(
    snapshot.fleet,
    plan.targetsByFleetId.get(snapshot.fleet.id) ?? {},
    cargoTonnageMultiplierPpm
  ), 0);
}

function inferCargoTonnageMultiplierPpm(
  snapshots: readonly FleetLoadoutSnapshot[]
): number | null {
  return snapshots.reduce<number | null>((known, snapshot) => {
    if (known !== null) return known;
    const baseCapacity = fleetTonnageCapacity(snapshot.fleet.ships);
    if (baseCapacity <= 0 || snapshot.fleet.cargoCapacity <= 0) return null;
    return Math.max(1, Math.round(snapshot.fleet.cargoCapacity * 1_000_000 / baseCapacity));
  }, null);
}

function tieredHangarIssue(
  snapshots: readonly FleetLoadoutSnapshot[],
  totalShips: Readonly<Record<string, number>>
): { load: number; capacity: number } | null {
  const plan = createTieredShipPlan(snapshots, totalShips);
  if (!Object.values(plan.remaining).some(count => count > 0)) return null;
  return {
    load: plan.readOnlyLoad + fleetHangarLoad(totalShips),
    capacity: snapshots.reduce((sum, snapshot) => sum + snapshot.fleet.capacity, 0)
  };
}

function localizedIssue(code: string): string | null {
  return ({
    FLEET_LOADOUT_VERSION_STALE: "配置版本已变化",
    FLEET_NOT_IDLE: "舰队不在待命状态",
    FLEET_IN_ACTIVE_BATTLE: "舰队正在参与战斗",
    FLEET_WRONG_LOCATION: "舰队位置已变化",
    FLEETS_NOT_COLOCATED: "所选航母不在同一星球",
    FLEET_HANGAR_CAPACITY_EXCEEDED: "机库容量不足",
    FLEET_TONNAGE_CAPACITY_EXCEEDED: "货舱吨位不足",
    PLANET_SHIP_INSUFFICIENT: "所在星球舰船库存不足",
    PLANET_RESOURCE_INSUFFICIENT: "所在星球资源不足",
    PLANET_TROOPS_INSUFFICIENT: "所在星球地面部队不足",
    PLANET_SPY_DRONES_INSUFFICIENT: "所在星球间谍无人机不足",
    PLANET_STORAGE_CAPACITY_EXCEEDED: "所在星球仓储空间不足"
  } as Record<string, string>)[code] ?? null;
}

function summarizeSaveError(cause: unknown): string {
  if (!(cause instanceof ApiError)) {
    return "装配结果无法确认，请重新读取后再试";
  }
  const issues = cause.details?.issues ?? [];
  if (issues.some(issue => issue.code === "FLEET_LOADOUT_VERSION_STALE")) {
    return "航母配置已更新，请重新读取后再试";
  }
  const reasons = [...new Set(issues.flatMap(issue => {
    const reason = localizedIssue(issue.code);
    return reason ? [reason] : [];
  }))];
  if (reasons.length > 0) {
    return `所选航母无法统一装配：${reasons.join("、")}`;
  }
  if (cause.code === "FLEET_MULTI_LOADOUT_REJECTED") {
    return "所选航母无法统一装配，请重新读取后再试";
  }
  return cause.message || "统一装配失败，请重试";
}

function commandKey(fingerprint: string, current: { fingerprint: string; key: string } | null) {
  return current?.fingerprint === fingerprint
    ? current
    : { fingerprint, key: `fleet-multi-loadout-${createCommandKey()}` };
}

export function LiveFleetMultiLoadout({ client, fleetIds, onClose, onSaved }: {
  client: ApiClient;
  fleetIds: readonly string[];
  onClose(): void;
  onSaved(): void;
}) {
  const [snapshots, setSnapshots] = useState<readonly FleetLoadoutSnapshot[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tab, setTab] = useState<"ships" | "cargo">("ships");
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [cargoTonnageMultiplierPpm, setCargoTonnageMultiplierPpm] = useState(1_000_000);
  const [loadoutRevisions, setLoadoutRevisions] = useState<Readonly<Record<string, string>>>({});
  const idempotency = useRef<{ fingerprint: string; key: string } | null>(null);
  const idsKey = fleetIds.join("\u0000");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    setSnapshots([]);
    setDraft(null);
    setCargoTonnageMultiplierPpm(1_000_000);
    setLoadoutRevisions({});
    idempotency.current = null;
    const loadPreview = async () => {
      try {
        return await client.command<unknown>("/api/fleet-loadouts/preview-v2", { fleetIds: [...fleetIds] });
      } catch (cause) {
        if (!(cause instanceof ApiError) || ![404, 405].includes(cause.status)) throw cause;
        return client.command<unknown>("/api/fleet-loadouts/preview", { fleetIds: [...fleetIds] });
      }
    };
    loadPreview()
      .then(value => {
        const current = FleetLoadoutMultiPreviewResultSchema.safeParse(value);
        return current.success
          ? current.data
          : {
              version: "fleet-multi-loadout-preview-2" as const,
              snapshots: FleetLoadoutSnapshotSchema.array().parse(value),
              loadoutRevisions: {}
            };
      }).then(async preview => {
      const values = preview.snapshots;
      let multiplier = inferCargoTonnageMultiplierPpm(values);
      if (multiplier === null && typeof client.query === "function") {
        try {
          const skills = CommanderSkillSnapshotSchema.parse(
            await client.query<unknown>("/api/commander/skills")
          );
          multiplier = skills.modifiers.cargoTonnageMultiplierPpm;
        } catch {
          // Keep the base-capacity fallback if the optional skill snapshot is
          // temporarily unavailable; the server remains authoritative on save.
        }
      }
      if (!active) return;
      const blocked = values.filter(snapshot => !snapshot.editable || !snapshot.planet);
      if (blocked.length > 0) {
        setError(`有 ${blocked.length} 艘航母当前无法调整，请返回刷新舰队状态`);
        setSnapshots(values);
        return;
      }
      if (new Set(values.map(snapshot => snapshot.planet!.id)).size !== 1) {
        setError("只能统一装配停在同一星球上的航母");
        setSnapshots(values);
        return;
      }
      setSnapshots(values);
      setDraft(createTotalLoadoutDraft(values));
      setLoadoutRevisions(preview.loadoutRevisions);
      setCargoTonnageMultiplierPpm(multiplier ?? 1_000_000);
      idempotency.current = null;
    }).catch(cause => {
      if (active) setError(cause instanceof Error ? cause.message : "舰队配置读取失败");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [client, idsKey, reload]);

  const depot = useMemo(() => snapshots.length && draft
    ? createTotalLoadoutDepot(snapshots)
    : null, [draft, snapshots]);
  if (loading || !draft || !depot || snapshots.length === 0) {
    return <div className="legacy-panel-content"><p className="live-ui-notice" role={error ? "alert" : "status"}>{error || "正在读取所选航母配置"}</p><footer className="fleet-selection-footer"><button type="button" onClick={onClose}>返回</button>{error ? <button type="button" onClick={() => setReload(value => value + 1)}>重新读取</button> : null}</footer></div>;
  }

  const first = snapshots[0]!.fleet;
  const powerMax = snapshots.reduce((sum, snapshot) => sum + snapshot.fleet.capacity, 0);
  const cargoMax = totalCargoCapacity(snapshots, draft.ships, cargoTonnageMultiplierPpm);
  const baseline = createTotalLoadoutDraft(snapshots);
  const readOnlyHangarLoad = snapshots.reduce(
    (sum, snapshot) => sum + fleetHangarLoad(snapshot.fleet.ships),
    0
  ) - fleetHangarLoad(baseline.ships);
  const carrier: PreviewCarrier = {
    name: `${snapshots.length} 艘航母`, model: first.carrierModel, level: first.carrierLevel,
    color: null, target: "统一装配", planet: null, eta: "", moving: false,
    avoiding: false, group: null, ships: baseline.ships,
    cargo: baseline.cargo
  };
  const hangarIssue = tieredHangarIssue(snapshots, draft.ships);
  const hangarValidationMessage = hangarIssue
    ? `所选航母合计机库容量不足（${hangarIssue.load}/${hangarIssue.capacity}），请减少飞船数量`
    : undefined;

  const save = async () => {
    if (pending || hangarValidationMessage) return;
    const payload = {
      fleets: snapshots.map(snapshot => ({
        fleetId: snapshot.fleet.id,
        expectedStateVersion: snapshot.stateVersion,
        ...(loadoutRevisions[snapshot.fleet.id] === undefined
          ? {}
          : { expectedLoadoutRevision: loadoutRevisions[snapshot.fleet.id] })
      })),
      shipCounts: draft.ships,
      cargo: { metal: draft.cargo.metal, gas: draft.cargo.gas, crystal: draft.cargo.crystal },
      troops: draft.cargo.troops,
      spyDrones: draft.cargo.spyDrones,
      distribution: "capacity-tiered-v1" as const
    };
    const fingerprint = JSON.stringify(payload);
    idempotency.current = commandKey(fingerprint, idempotency.current);
    setPending(true);
    setError("");
    try {
      FleetLoadoutMultiResultSchema.parse(await client.command<unknown>("/api/fleet-loadouts/batch", {
        ...payload,
        idempotencyKey: idempotency.current.key
      }));
      idempotency.current = null;
      onSaved();
    } catch (cause) {
      setError(summarizeSaveError(cause));
    } finally { setPending(false); }
  };

  return <>
    <OriginalLoadout
      title={`统一装配 ${snapshots.length} 艘航母`}
      carrier={carrier}
      depot={depot}
      tab={tab}
      setTab={setTab}
      ships={draft.ships}
      setShips={ships => { setDraft(current => current ? { ...current, ships } : current); idempotency.current = null; }}
      cargo={draft.cargo}
      setCargo={cargo => { setDraft(current => current ? { ...current, cargo } : current); idempotency.current = null; }}
      pending={pending}
      metrics={{
        power: fleetHangarLoad(draft.ships) + readOnlyHangarLoad, powerMax,
        cargo: fleetTonnageLoad({ cargo: draft.cargo, troops: draft.cargo.troops, spyDrones: draft.cargo.spyDrones }), cargoMax
      }}
      saveLabel="统一装配"
      saveDisabled={Boolean(hangarIssue)}
      validationMessage={hangarValidationMessage}
      onSave={() => void save()}
      onBack={onClose}
      onClose={onClose}
    />
    {error ? <p className="live-ui-notice" role="alert">{error}<button type="button" disabled={pending} onClick={() => setReload(value => value + 1)}>重新读取</button></p> : null}
  </>;
}
