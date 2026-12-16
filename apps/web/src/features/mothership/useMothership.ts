import {
  DevelopmentJobClaimEnvelopeSchema,
  MothershipPrivateSnapshotSchema,
  type DevelopmentJobClaimEnvelope,
  type MothershipPrivateSnapshot
} from "@gofa/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, type ApiClient } from "../../api/client.js";

const ERROR_COPY: Readonly<Record<string, string>> = {
  MOTHERSHIP_NOT_ANCHORED: "母舰当前没有可用锚点",
  MOTHERSHIP_DESTINATION_NOT_OWNED: "跃迁目标已不属于你",
  MOTHERSHIP_SOURCE_IN_COMBAT: "母舰所在星球正在交战",
  MOTHERSHIP_DESTINATION_IN_COMBAT: "目标星球正在交战",
  MOTHERSHIP_ACTIVE_COMBAT: "战斗期间无法执行该操作",
  MOTHERSHIP_JUMP_COOLDOWN: "母舰跃迁仍在冷却",
  MOTHERSHIP_HARBOR_CAPACITY: "安全港泊位不足",
  MOTHERSHIP_HARBOR_STORAGE_ONLY: "港内舰队自动参加防守，无需切换",
  MOTHERSHIP_ILLEGAL_FLEET_STATE: "舰队当前无法执行该操作",
  MOTHERSHIP_SHIELD_RESTRICTED: "护盾当前无法切换状态",
  MOTHERSHIP_NOT_EXILED: "当前不处于流亡状态",
  MOTHERSHIP_RECOVERY_OWNED_PLANETS: "你已经重新拥有星球，不能再从重建池领取星球",
  MOTHERSHIP_RECOVERY_POOL_EMPTY: "暂时没有可用的重建星球，请稍后重试",
  MOTHERSHIP_REFIT_BUSY: "母舰改装队列正在使用",
  MOTHERSHIP_REFIT_NOT_FOUND: "没有找到对应的母舰改装任务",
  MOTHERSHIP_REFIT_NOT_CANCELLABLE: "该母舰改装任务无法取消",
  MOTHERSHIP_REFIT_NOT_ACCELERATABLE: "该母舰改装任务无法加速",
  MOTHERSHIP_MODULE_MAX_LEVEL: "母舰模块已达到最高等级",
  MOTHERSHIP_MODULE_EXCEEDS_CORE: "需要先升级核心模块",
  MOTHERSHIP_BLUEPRINT_QUEUE_FULL: "蓝图研究队列已满",
  MOTHERSHIP_BLUEPRINT_MODULE_LEVEL_REQUIRED: "蓝图研究模块等级不足",
  MOTHERSHIP_BLUEPRINT_ITEM_REQUIRED: "缺少对应的蓝图物品",
  MOTHERSHIP_BLUEPRINT_ALREADY_RESEARCHED: "该蓝图已永久掌握",
  MOTHERSHIP_BLUEPRINT_TARGET_ACTIVE: "该蓝图正在研究",
  MOTHERSHIP_BLUEPRINT_NOT_FOUND: "没有找到对应的蓝图研究任务",
  MOTHERSHIP_BLUEPRINT_NOT_CANCELLABLE: "该蓝图研究任务无法取消",
  MOTHERSHIP_BLUEPRINT_NOT_ACCELERATABLE: "该蓝图研究任务无法加速",
  INSUFFICIENT_RESOURCES: "星球资源不足",
  INSUFFICIENT_GODSTONES: "神石不足",
  INSUFFICIENT_CREDITS: "信用点不足",
  IDEMPOTENCY_CONFLICT: "命令编号冲突，请重试",
  INVALID_REQUEST: "命令参数无效"
};

function idempotencyKey(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `mothership-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function useMothership(client: ApiClient, enabled: boolean, identityKey = "") {
  const [snapshot, setSnapshot] = useState<MothershipPrivateSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  const activeIdentity = useRef(identityKey);
  const identityGeneration = useRef(0);
  const renderedIdentity = useRef(identityKey);
  const refreshGeneration = useRef(0);
  const acceptedSnapshotVersion = useRef<number | null>(null);
  const claimInFlight = useRef(new Set<string>());
  const currentClaimReceipt = useRef<{ receipt: DevelopmentJobClaimEnvelope; identity: string; generation: number } | null>(null);
  if (renderedIdentity.current !== identityKey) {
    renderedIdentity.current = identityKey;
    identityGeneration.current += 1;
    acceptedSnapshotVersion.current = null;
  }
  activeIdentity.current = identityKey;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const requestIdentity = identityKey;
    const requestGeneration = refreshGeneration.current + 1;
    refreshGeneration.current = requestGeneration;
    const isCurrent = () => mounted.current
      && activeIdentity.current === requestIdentity
      && refreshGeneration.current === requestGeneration;
    setLoading(true);
    try {
      const payload = await client.query<unknown>("/api/mothership");
      const parsed = MothershipPrivateSnapshotSchema.parse(payload);
      if (isCurrent()) {
        if (acceptedSnapshotVersion.current === null || parsed.stateVersion >= acceptedSnapshotVersion.current) {
          acceptedSnapshotVersion.current = parsed.stateVersion;
          setSnapshot(parsed);
        }
        setError("");
      }
      return parsed;
    } catch {
      if (isCurrent()) {
        setError("母舰资料读取失败");
      }
      return null;
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [client, identityKey]);

  useEffect(() => {
    setSnapshot(null);
    setError("");
    setBusy(false);
    if (enabled) void refresh();
  }, [enabled, identityKey, refresh]);

  const command = useCallback(async (path: string, body: Record<string, unknown> = {}) => {
    if (!snapshot) return null;
    const requestIdentity = identityKey;
    setBusy(true);
    setError("");
    try {
      const payload = await client.command<unknown>(path, {
        expectedVersion: snapshot.stateVersion,
        idempotencyKey: idempotencyKey(),
        ...body
      });
      const parsed = MothershipPrivateSnapshotSchema.parse(payload);
      if (!mounted.current || activeIdentity.current !== requestIdentity) return null;
      acceptedSnapshotVersion.current = Math.max(acceptedSnapshotVersion.current ?? parsed.stateVersion, parsed.stateVersion);
      setSnapshot(parsed);
      // The validated command snapshot is authoritative. Reconciliation must
      // not keep an already accepted action spinning behind a second GET.
      void refresh();
      return parsed;
    } catch (cause) {
      if (!mounted.current || activeIdentity.current !== requestIdentity) return null;
      if (cause instanceof ApiError && cause.code === "MOTHERSHIP_STALE_VERSION") {
        await refresh();
        if (mounted.current && activeIdentity.current === requestIdentity) {
          setError("母舰状态已变化，资料已刷新");
        }
      } else {
        const code = cause instanceof ApiError ? cause.code : "";
        setError(ERROR_COPY[code] ?? "母舰命令执行失败");
      }
      return null;
    } finally {
      if (mounted.current && activeIdentity.current === requestIdentity) setBusy(false);
    }
  }, [client, identityKey, refresh, snapshot]);

  const claimDevelopmentJob = useCallback(async (path: string): Promise<DevelopmentJobClaimEnvelope | null> => {
    const requestIdentity = identityKey;
    const requestGeneration = identityGeneration.current;
    const requestKey = `${requestIdentity}:${requestGeneration}`;
    const isCurrent = () => mounted.current
      && activeIdentity.current === requestIdentity
      && identityGeneration.current === requestGeneration;
    if (claimInFlight.current.has(requestKey)) return null;
    claimInFlight.current.add(requestKey);
    if (isCurrent()) {
      setBusy(true);
      setError("");
    }
    try {
      const receipt = DevelopmentJobClaimEnvelopeSchema.parse(await client.command<unknown>(path, { idempotencyKey: idempotencyKey() }));
      if (isCurrent()) {
        setError("");
        currentClaimReceipt.current = { receipt, identity: requestIdentity, generation: requestGeneration };
        void refresh();
      }
      return receipt;
    } catch (cause) {
      if (isCurrent()) {
        const code = cause instanceof ApiError ? cause.code : "";
        setError(ERROR_COPY[code] ?? "母舰任务领取失败");
      }
      return null;
    } finally {
      claimInFlight.current.delete(requestKey);
      if (isCurrent()) setBusy(false);
    }
  }, [client, identityKey, refresh]);

  return {
    snapshot,
    loading,
    busy,
    error,
    refresh,
    command,
    claimRefitJob: (jobId: string) => claimDevelopmentJob(`/api/mothership/refit-jobs/${jobId}/claim`),
    claimBlueprintJob: (jobId: string) => claimDevelopmentJob(`/api/mothership/blueprint-jobs/${jobId}/claim`),
    isDevelopmentClaimCurrent: (receipt: DevelopmentJobClaimEnvelope) => {
      const current = currentClaimReceipt.current;
      return current?.receipt === receipt
        && current.identity === activeIdentity.current
        && current.generation === identityGeneration.current;
    }
  };
}

export type MothershipController = ReturnType<typeof useMothership>;
