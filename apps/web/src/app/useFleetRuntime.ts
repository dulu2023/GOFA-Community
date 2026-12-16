import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FleetSchema, FleetGroupSchema, FleetMovementSnapshotSchema, type Fleet, type FleetGroup, type FleetMovementSnapshot } from "@gofa/contracts";
import type { ApiClient } from "../api/client.js";
import {FleetAvoidanceSchema} from "@gofa/contracts";
import { coalesceRefresh } from "../api/connectivity.js";

const EMPTY_MOVEMENTS: FleetMovementSnapshot = {
  version: "fleet-movement-1", serverNow: "1970-01-01T00:00:00.000Z", ownMovements: [], incoming: []
};

type ReadOptions = { client: ApiClient; onSettled(): void };

export function useFleetRuntime(viewerId: string, options?: ReadOptions) {
  const [idleFleets, setIdleFleets] = useState<Fleet[]>([]);
  const [allFleets, setAllFleets] = useState<Fleet[]>([]);
  const [fleetGroups, setFleetGroups] = useState<FleetGroup[]>([]);
  const [fleetRosterViewerId, setFleetRosterViewerId] = useState(viewerId);
  const [fleetMovements, setFleetMovements] = useState<FleetMovementSnapshot>(EMPTY_MOVEMENTS);
  const [fleetMovementsViewerId, setFleetMovementsViewerId] = useState(viewerId);
  const [fleetOverviewError, setFleetOverviewError] = useState("");
  const [movementError, setMovementError] = useState("");
  const [fleetRefresh, setFleetRefresh] = useState(0);
  const mounted = useRef(false);
  const generation = useRef(0);
  const rosterRequest = useRef(0);
  const movementRequest = useRef(0);
  const overdueFingerprint = useRef("");
  const snapshotFingerprint = useRef("");
  const completionOrderIds = useRef(new Set<string>());
  const completionDueAt = useRef(new Map<string, string>());
  const movementOrderIds = useRef(new Set<string>());
  const fleetRosterSnapshot = useRef<Fleet[]>([]);
  const fleetMovementSnapshot = useRef<FleetMovementSnapshot>(EMPTY_MOVEMENTS);
  const fleetRosterRefreshSucceeded = useRef(false);
  const onSettled = useRef(options?.onSettled);
  const client = options?.client;
  const binding = useMemo(() => ({ client, viewerId }), [client, viewerId]);
  const activeBinding = useRef(binding);
  useLayoutEffect(() => { onSettled.current = options?.onSettled; });
  const reset = useCallback(() => {
    setIdleFleets([]);
    setAllFleets([]);
    setFleetGroups([]);
    setFleetRosterViewerId(viewerId);
    setFleetMovements(EMPTY_MOVEMENTS);
    setFleetMovementsViewerId(viewerId);
    setFleetOverviewError("");
    setMovementError("");
    completionOrderIds.current.clear();
    completionDueAt.current.clear();
    movementOrderIds.current.clear();
    fleetRosterSnapshot.current = [];
    fleetMovementSnapshot.current = EMPTY_MOVEMENTS;
    fleetRosterRefreshSucceeded.current = false;
    snapshotFingerprint.current = "";
    overdueFingerprint.current = "";
  }, [viewerId]);
  useLayoutEffect(() => {
    mounted.current = true;
    activeBinding.current = binding;
    generation.current += 1;
    reset();
    return () => { mounted.current = false; generation.current += 1; };
  }, [binding, reset]);

  const refreshFleetRoster = useCallback(async () => {
    if (!client || !mounted.current || activeBinding.current !== binding) {
      fleetRosterRefreshSucceeded.current = false;
      return;
    }
    fleetRosterRefreshSucceeded.current = false;
    const epoch = generation.current;
    const request = ++rosterRequest.current;
    const isCurrent = () => mounted.current && epoch === generation.current && request === rosterRequest.current;
    try {
      const [payload, groups, avoidance] = await Promise.all([
        // Runtime roster refreshes are authoritative (identity changes,
        // notifications and movement settlement). The dispatch workflow has
        // its own bounded cache for revisiting picker steps, but that cache
        // must not hide a newly settled fleet from the global roster.
        typeof client.listAllFleets === "function"
          ? client.listAllFleets()
          : client.query<unknown>("/api/fleets", { cache: "no-store" }),
        client.query<unknown>("/api/fleet-groups")
          .then(payload=>FleetGroupSchema.array().parse(payload))
          .catch(() => null),
        client.query<unknown>("/api/fleet-avoidance").then(data=>FleetAvoidanceSchema.parse(data)).catch(()=>[])
      ]);
      if (!isCurrent()) return;
      const flags=new Map(avoidance.map(row=>[row.fleetId,row.avoidCombat]));
      const parsed = FleetSchema.array().parse(payload).map(fleet=>({...fleet,avoidCombat:flags.get(fleet.id)}));
      fleetRosterSnapshot.current = parsed;
      fleetRosterRefreshSucceeded.current = true;
      setFleetRosterViewerId(viewerId);
      setAllFleets(parsed);
      // A transient group read failure must not make every saved group appear
      // deleted. Keep the last confirmed snapshot until a later read succeeds.
      if(groups!==null)setFleetGroups(groups);
      setIdleFleets(parsed.filter((fleet) => fleet.status === "idle"));
      setFleetOverviewError("");
    } catch (cause) {
      if (isCurrent()) {
        fleetRosterRefreshSucceeded.current = false;
        setFleetOverviewError(cause instanceof Error ? cause.message : "舰队资料读取失败");
      }
    }
  }, [binding, client, viewerId]);
  const refreshFleetRosterOnce = useMemo(
    () => coalesceRefresh(refreshFleetRoster, { minIntervalMs: 750 }),
    [refreshFleetRoster]
  );
  const refreshFleetRosterForEvents = useCallback(async (entityIds: readonly string[] | null) => {
    await refreshFleetRosterOnce();
    if (!fleetRosterRefreshSucceeded.current) return true;
    if (entityIds === null) return true;
    const rosterById = new Map(fleetRosterSnapshot.current.map((fleet) => [fleet.id, fleet] as const));
    const movingFleetIds = new Set(fleetMovementSnapshot.current.ownMovements.map((movement) => movement.fleetId));
    return entityIds.some((entityId) => {
      const fleet = rosterById.get(entityId);
      // A fleet absent from the private roster can be an incoming hostile
      // movement. A traveling own fleet can be a dispatch/recall from another
      // tab, while an idle fleet still present in movements has just settled.
      return !fleet
        || fleet.ownerId !== viewerId
        || fleet.status === "traveling"
        || movingFleetIds.has(entityId);
    });
  }, [refreshFleetRosterOnce, viewerId]);

  const refreshMovementSnapshot = useCallback(async () => {
    if (!client || !mounted.current || activeBinding.current !== binding) return;
    const epoch = generation.current;
    const request = ++movementRequest.current;
    const isCurrent = () => mounted.current && epoch === generation.current && request === movementRequest.current;
    try {
      const payload = await client.query<unknown>("/api/fleet-movements");
      if (!isCurrent()) return;
      const parsed = FleetMovementSnapshotSchema.safeParse(payload);
      if (!parsed.success) {
        throw new Error("舰队航线资料暂时无法读取，请刷新重试");
      }
      const fingerprint = JSON.stringify({ ownMovements: parsed.data.ownMovements, incoming: parsed.data.incoming });
      const changed = snapshotFingerprint.current !== fingerprint;
      snapshotFingerprint.current = fingerprint;
      fleetMovementSnapshot.current = parsed.data;
      const byOrderId = new Map(parsed.data.ownMovements.map((movement) => [movement.orderId, movement] as const));
      const settled = [...movementOrderIds.current].some((id) => !byOrderId.has(id));
      movementOrderIds.current = new Set(byOrderId.keys());
      completionOrderIds.current = new Set([...completionOrderIds.current].filter((id) => {
        const movement = byOrderId.get(id);
        if (!movement || movement.dueAt !== completionDueAt.current.get(id)) {
          completionDueAt.current.delete(id);
          return false;
        }
        return true;
      }));
      if (changed) {
        setFleetMovementsViewerId(viewerId);
        setFleetMovements(parsed.data);
      }
      setMovementError("");
      if (settled) {
        onSettled.current?.();
        void refreshFleetRosterOnce();
      }
    } catch (cause) {
      if (isCurrent()) setMovementError(cause instanceof Error ? cause.message : "舰队航线资料读取失败");
    }
  }, [binding, client, refreshFleetRosterOnce, viewerId]);
  const refreshMovementOnce = useMemo(
    () => coalesceRefresh(refreshMovementSnapshot, { minIntervalMs: 750 }),
    [refreshMovementSnapshot]
  );
  useEffect(() => {
    // Defer the initial read so a StrictMode effect replay cannot orphan the
    // first request after its generation is invalidated during cleanup.
    queueMicrotask(() => void refreshMovementOnce());
  }, [refreshMovementOnce]);
  useEffect(() => {
    queueMicrotask(() => void refreshFleetRosterOnce());
  }, [fleetRefresh, refreshFleetRosterOnce]);

  const movementNow = useCallback(() => client?.clock.now() ?? Date.now(), [client]);
  const refreshMovementAfterDueAt = useCallback((orderId: string) => {
    if (!orderId || completionOrderIds.current.has(orderId)) return;
    const movement = fleetMovements.ownMovements.find((candidate) => candidate.orderId === orderId);
    completionOrderIds.current.add(orderId);
    if (movement) completionDueAt.current.set(orderId, movement.dueAt);
    void refreshMovementOnce();
  }, [fleetMovements.ownMovements, refreshMovementOnce]);
  useEffect(() => {
    if (!client || fleetMovementsViewerId !== viewerId) return;
    let cancelled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let visibilityDirty = false;
    let retryStep = 0;
    const retryDelays = [3_000, 5_000, 10_000, 30_000, 60_000] as const;
    // Visible mobile/embedded browsers can report hasFocus() === false. A
    // movement deadline still needs reconciliation while the player sees it.
    const visible = () => typeof document === "undefined"
      || document.visibilityState !== "hidden";
    const now = movementNow();
    const pending = [...fleetMovements.ownMovements, ...fleetMovements.incoming];
    const overdue = pending.filter((movement) => Date.parse(movement.dueAt) <= now);
    const schedule = (delay: number) => {
      if (timeout !== undefined) clearTimeout(timeout);
      timeout = undefined;
      if (cancelled) return;
      if (!visible()) { visibilityDirty = pending.length > 0; return; }
      timeout = setTimeout(() => { timeout = undefined; void poll(); }, delay);
    };
    const poll = async () => {
      if (!visible()) { visibilityDirty = pending.length > 0; return; }
      await refreshMovementOnce();
      if (cancelled) return;
      if (!visible()) { visibilityDirty = pending.length > 0; return; }
      const delay = retryDelays[Math.min(retryStep, retryDelays.length - 1)]!;
      retryStep += 1;
      schedule(delay);
    };
    const visibility = () => {
      if (!visible()) {
        if (timeout !== undefined) clearTimeout(timeout);
        timeout = undefined;
        visibilityDirty = pending.length > 0;
        return;
      }
      if (!visibilityDirty) return;
      visibilityDirty = false;
      retryStep = 0;
      void poll();
    };
    if (overdue.length > 0) {
      const fingerprint = overdue.map((movement) => `${movement.orderId}:${movement.dueAt}`).sort().join("|");
      const delay = overdueFingerprint.current === fingerprint ? retryDelays[0] : 0;
      overdueFingerprint.current = fingerprint;
      schedule(delay);
    } else {
      overdueFingerprint.current = "";
      const nextDueAt = pending.reduce(
        (minimum, movement) => Math.min(minimum, Date.parse(movement.dueAt)),
        Number.POSITIVE_INFINITY
      );
      if (Number.isFinite(nextDueAt)) {
        // A read exactly at arrival can precede the worker's commit. Keep
        // polling even if that read has an unchanged (deduplicated) snapshot.
        schedule(Math.max(0, Math.min(nextDueAt - now, 2_147_483_647)));
      }
    }
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("focus", visibility);
    window.addEventListener("blur", visibility);
    return () => {
      cancelled = true;
      if (timeout !== undefined) clearTimeout(timeout);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("focus", visibility);
      window.removeEventListener("blur", visibility);
    };
  }, [client, fleetMovements.incoming, fleetMovements.ownMovements, fleetMovementsViewerId, movementNow, refreshMovementOnce, viewerId]);
  return {
    idleFleets, setIdleFleets, allFleets, setAllFleets, fleetGroups, setFleetGroups,
    fleetRosterViewerId, setFleetRosterViewerId, fleetMovements, setFleetMovements,
    fleetMovementsViewerId, setFleetMovementsViewerId, reset,
    fleetOverviewError, setFleetOverviewError, movementError, setMovementError, setFleetRefresh,
    refreshFleetRosterOnce, refreshFleetRosterForEvents, refreshMovementSnapshot, refreshMovementOnce,
    movementNow, refreshMovementAfterDueAt
  };
}
