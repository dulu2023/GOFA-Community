import { createCommandKey } from "../../api/command-key.js";
import {
  CarrierUpgradeResultSchema,
  FleetLoadoutSnapshotSchema,
  type CarrierUpgradeRequest,
  type FleetLoadoutBatchRequest,
  type FleetLoadoutSnapshot,
  type FleetLoadoutTransferRequest
} from "@gofa/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, type ApiClient } from "../../api/client.js";
import {loadoutFleetFingerprint} from "./loadout-draft.js";

const STALE_LOADOUT_REFRESH_COPY = "舰队配置已刷新，请重新确认";
const LOADOUT_ERROR_COPY: Readonly<Record<string, string>> = {
  FLEET_NOT_FOUND: "找不到这支舰队",
  FLEET_NOT_OWNED: "这支舰队不属于你",
  FLEET_NOT_IDLE: "舰队航行中，无法调整配置",
  FLEET_DOCKED: "舰队停泊于母舰，无法调整配置",
  FLEET_IN_SYSTEM_SPACE: "舰队位于星系空间，无法调整配置",
  FLEET_AT_ALLIANCE_PLANET: "舰队位于联盟星球，无法调整配置",
  FLEET_IN_ACTIVE_BATTLE: "舰队正在战斗，无法调整配置",
  FLEET_WRONG_LOCATION: "舰队位置已经变化，请刷新后重试",
  FLEET_LOADOUT_VERSION_STALE: STALE_LOADOUT_REFRESH_COPY,
  FLEET_HANGAR_CAPACITY_EXCEEDED: "舰队机库容量不足",
  FLEET_TONNAGE_CAPACITY_EXCEEDED: "舰队吨位不足",
  CARRIER_LEVEL_STALE: "航母等级已变化，请刷新后重试",
  CARRIER_MAXIMUM_LEVEL: "航母已达到 20 级上限",
  CARRIER_GODSTONE_COLOR_LOCKED: "航母升级颜色已锁定",
  CARRIER_MODEL_UNKNOWN: "航母型号资料无效",
  GODSTONE_INSUFFICIENT: "对应颜色神石不足",
  PLANET_SHIP_INSUFFICIENT: "星球舰船数量不足",
  FLEET_SHIP_INSUFFICIENT: "舰队舰船数量不足",
  PLANET_TROOPS_INSUFFICIENT: "星球地面部队不足",
  PLANET_SPY_DRONES_INSUFFICIENT: "星球间谍无人机不足",
  FLEET_TROOPS_INSUFFICIENT: "舰队地面部队不足",
  PLANET_RESOURCE_INSUFFICIENT: "星球资源不足",
  FLEET_RESOURCE_INSUFFICIENT: "舰队携带资源不足",
  PLANET_STORAGE_CAPACITY_EXCEEDED: "星球仓储空间不足",
  SHIP_MODEL_NOT_ASSIGNABLE: "该舰船不能编入舰队",
  PLANET_ECONOMY_NOT_FOUND: "星球经济资料不可用",
  PLANET_GARRISON_NOT_FOUND: "星球驻军资料不可用",
  IDEMPOTENCY_CONFLICT: "命令编号冲突，请重试",
  INVALID_REQUEST: "舰队配置命令参数无效",
  OFFLINE_WRITE_BLOCKED: "离线时无法调整舰队配置"
};

function loadoutErrorCopy(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError) return LOADOUT_ERROR_COPY[cause.code] ?? fallback;
  return fallback;
}

type LoadoutTransfer =
  | { assetKind: "ship"; model: Extract<FleetLoadoutTransferRequest, { assetKind: "ship" }> ["model"]; quantity: number; direction: "embark" | "disembark" }
  | { assetKind: "troops"; quantity: number; direction: "embark" | "disembark" }
  | { assetKind: "resource"; resource: Extract<FleetLoadoutTransferRequest, { assetKind: "resource" }> ["resource"]; quantity: number; direction: "embark" | "disembark" };

type LoadoutRefreshOptions = {
  cache?: "default" | "no-store";
};

function idempotencyKey(): string {
  return (typeof globalThis.crypto?.randomUUID === "function" ? createCommandKey() : undefined)
    ?? `fleet-loadout-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function useFleetLoadout(client: ApiClient, fleetId: string | null) {
  const [snapshot, setSnapshot] = useState<FleetLoadoutSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const activeFleetId = useRef(fleetId);
  activeFleetId.current = fleetId;

  const refresh = useCallback(async (options?: LoadoutRefreshOptions) => {
    if (!fleetId) return null;
    const requestedFleetId = fleetId;
    setLoading(true);
    try {
      const payload = await client.query<unknown>(
        `/api/fleets/${encodeURIComponent(fleetId)}/loadout`,
        options
      );
      const next = FleetLoadoutSnapshotSchema.parse(payload);
      if (activeFleetId.current !== requestedFleetId || next.fleet.id !== requestedFleetId) return null;
      setSnapshot(next);
      setError("");
      return next;
    } catch (cause) {
      if (activeFleetId.current === requestedFleetId) {
        setError(loadoutErrorCopy(cause, "舰队配置读取失败"));
      }
      throw cause;
    } finally {
      if (activeFleetId.current === requestedFleetId) setLoading(false);
    }
  }, [client, fleetId]);

  useEffect(() => {
    setSnapshot(null);
    setPending(false);
    setError("");
    if (fleetId) void refresh().catch(() => undefined);
  }, [fleetId, refresh]);

  const transfer = useCallback(async (request: LoadoutTransfer) => {
    const current = snapshot;
    if (!fleetId || !current) return null;
    setPending(true);
    setError("");
    try {
      const payload = await client.command<unknown>(
        `/api/fleets/${encodeURIComponent(fleetId)}/loadout-transfers`,
        { ...request, expectedStateVersion: current.stateVersion, idempotencyKey: idempotencyKey() }
      );
      const next = FleetLoadoutSnapshotSchema.parse(payload);
      if (activeFleetId.current !== fleetId || next.fleet.id !== fleetId) return null;
      setSnapshot(next);
      return next;
    } catch (cause) {
      if (activeFleetId.current === fleetId) {
        if (cause instanceof ApiError && cause.code === "FLEET_LOADOUT_VERSION_STALE") {
          try {
            await refresh({ cache: "no-store" });
          } catch {
            // The stale command remains the primary error; a later manual refresh can recover reads.
          }
          if (activeFleetId.current === fleetId) setError(STALE_LOADOUT_REFRESH_COPY);
        } else {
          setError(loadoutErrorCopy(cause, "舰队配置命令失败"));
        }
      }
      throw cause;
    } finally {
      if (activeFleetId.current === fleetId) setPending(false);
    }
  }, [client, fleetId, refresh, snapshot]);

  const applyBatch = useCallback(async (
    request: Omit<FleetLoadoutBatchRequest, "expectedStateVersion" | "idempotencyKey">,
    revalidate = false
  ) => {
    const current = snapshot;
    if (!fleetId || !current) return null;
    setPending(true);
    setError("");
    try {
      let latest = revalidate ? await refresh({ cache: "no-store" }) : current;
      if (!latest || activeFleetId.current !== fleetId) return null;
      if (loadoutFleetFingerprint(latest.fleet) !== loadoutFleetFingerprint(current.fleet)) {
        throw new ApiError(409, "FLEET_LOADOUT_VERSION_STALE", STALE_LOADOUT_REFRESH_COPY);
      }
      const submit = (state:FleetLoadoutSnapshot) => client.command<unknown>(
        `/api/fleets/${encodeURIComponent(fleetId)}/loadout-batch`,
        { ...request, expectedStateVersion: state.stateVersion, idempotencyKey: idempotencyKey() }
      );
      let payload:unknown;
      try {payload=await submit(latest);}
      catch(cause){
        // Only a definitive rejected command may be retried. Never retry an
        // uncertain network result, and never overwrite an altered fleet.
        if(!revalidate||!(cause instanceof ApiError)||cause.code!=="FLEET_LOADOUT_VERSION_STALE")throw cause;
        latest=await refresh({ cache: "no-store" });
        if(!latest||activeFleetId.current!==fleetId)return null;
        if(loadoutFleetFingerprint(latest.fleet)!==loadoutFleetFingerprint(current.fleet))throw cause;
        payload=await submit(latest);
      }
      const next = FleetLoadoutSnapshotSchema.parse(payload);
      if (activeFleetId.current !== fleetId || next.fleet.id !== fleetId) return null;
      setSnapshot(next);
      return next;
    } catch (cause) {
      if (activeFleetId.current === fleetId) {
        if (cause instanceof ApiError && cause.code === "FLEET_LOADOUT_VERSION_STALE") {
          try { await refresh({ cache: "no-store" }); } catch { /* preserve the command error */ }
          if (activeFleetId.current === fleetId) setError(STALE_LOADOUT_REFRESH_COPY);
        } else {
          setError(loadoutErrorCopy(cause, "舰队配置命令失败"));
        }
      }
      throw cause;
    } finally {
      if (activeFleetId.current === fleetId) setPending(false);
    }
  }, [client, fleetId, refresh, snapshot]);

  const upgrade = useCallback(async (godstoneType: CarrierUpgradeRequest["godstoneType"]) => {
    const current = snapshot;
    if (!fleetId || !current) return null;
    setPending(true);
    setError("");
    try {
      const payload = await client.command<unknown>(
        `/api/fleets/${encodeURIComponent(fleetId)}/carrier-upgrades`,
        {
          godstoneType,
          expectedLevel: current.fleet.carrierLevel,
          idempotencyKey: idempotencyKey()
        }
      );
      CarrierUpgradeResultSchema.parse(payload);
      if (activeFleetId.current !== fleetId) return null;
      return await refresh();
    } catch (cause) {
      if (activeFleetId.current === fleetId) {
        setError(loadoutErrorCopy(cause, "航母升级失败"));
      }
      throw cause;
    } finally {
      if (activeFleetId.current === fleetId) setPending(false);
    }
  }, [client, fleetId, refresh, snapshot]);

  const setAvoidCombat = useCallback(async (avoidCombat: boolean) => {
    if (!fleetId) return null;
    setPending(true);setError("");
    try {
      await client.command(`/api/fleets/${encodeURIComponent(fleetId)}/avoid-combat`,{avoidCombat,idempotencyKey:idempotencyKey()});
      if(activeFleetId.current!==fleetId)return null;
      return await refresh();
    }catch(cause){
      if(activeFleetId.current===fleetId)setError(loadoutErrorCopy(cause,"避战设置保存失败"));
      throw cause;
    }finally{if(activeFleetId.current===fleetId)setPending(false);}
  },[client,fleetId,refresh]);
  return { snapshot, loading, pending, error, refresh, transfer, applyBatch, upgrade, setAvoidCombat };
}
