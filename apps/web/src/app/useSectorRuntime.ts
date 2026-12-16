import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  GalaxyMapSnapshotSchema, SectorDynamicStateSchema, SectorSnapshotSchema, StaticSectorSnapshotSchema,
  PlanetViewSchema, SystemViewSnapshotSchema, PlanetOverviewSchema, type PlanetOverview,
  type GalaxyMapSnapshot, type SectorSnapshot, type SystemViewSnapshot, type PlanetView
} from "@gofa/contracts";
import type { ApiClient } from "../api/client.js";
import { coalesceRefresh } from "../api/connectivity.js";
import {
  buildStaticPlanetView, buildStaticSystemView, mergeSectorState,
  readStaticPlanetCache, readStaticSectorCache, readStaticSystemCache, writeStaticSectorCache
} from "../state/static-sector-cache.js";
import { verifyStaticSectorIntegrity } from "../state/static-sector-integrity.js";
import { useAuthoritativeEconomyRefresh } from "../features/planet/useAuthoritativeEconomyRefresh.js";

type ReadOptions = {
  client: ApiClient; onError(message: string): void;
  selectedPlanetId?: string | null; selectedSystemId?: string | null;
  showPlanetOverview?: boolean;
  includePlanetForces?: boolean;
};

/** Keep a cached topology from ever receiving an overlay from another content version. */
export function mergeVersionedSectorState(
  staticSnapshot: Parameters<typeof mergeSectorState>[0],
  dynamicState: Parameters<typeof mergeSectorState>[1]
) {
  if (staticSnapshot.contentVersion !== dynamicState.contentVersion || staticSnapshot.seed !== dynamicState.seed) {
    throw new Error("SECTOR_VERSION_MISMATCH");
  }
  return mergeSectorState(staticSnapshot, dynamicState);
}

const EMPTY_OVERVIEW: PlanetOverview = { version: "planet-overview-1", planets: [] };
const SYSTEM_VIEW_CACHE_LIMIT = 128;

export function useSectorRuntime(viewerId?: string, options?: ReadOptions) {
  const [sector, setSector] = useState<SectorSnapshot | null>(null);
  const [sectorReady, setSectorReady] = useState(false);
  const [galaxyMap, setGalaxyMap] = useState<GalaxyMapSnapshot | null>(null);
  const [galaxyMapReady, setGalaxyMapReady] = useState(false);
  const [spaceStageReady, setSpaceStageReady] = useState(false);
  const [systemView, setSystemView] = useState<SystemViewSnapshot | null>(null);
  const [systemViewAuthoritative, setSystemViewAuthoritative] = useState(false);
  const [planetView, setPlanetView] = useState<PlanetView | null>(null);
  const [planetViewAuthoritative, setPlanetViewAuthoritative] = useState(false);
  const [planetOverview, setPlanetOverview] = useState<PlanetOverview>(EMPTY_OVERVIEW);
  const [planetOverviewViewerId, setPlanetOverviewViewerId] = useState(viewerId);
  const [planetOverviewError, setPlanetOverviewError] = useState("");
  const [sectorRefresh, setSectorRefresh] = useState(0);
  const [systemRefresh, setSystemRefresh] = useState(0);
  const [planetRefresh, setPlanetRefresh] = useState({ generation: 0, planetId: null as string | null });
  const generation = useRef(0);
  const client = options?.client;
  const onError = options?.onError;
  const selectedPlanetId = options?.selectedPlanetId ?? null;
  const selectedSystemId = options?.selectedSystemId ?? null;
  const previousPlanetId = useRef<string | null>(null);
  const previousSystemId = useRef<string | null>(null);
  const previousSystemViewerId = useRef(viewerId);
  const systemViewCache = useRef(new Map<string, SystemViewSnapshot>());
  const overviewRequest = useRef(0);
  const binding = useMemo(() => ({ viewerId, client }), [client, viewerId]);
  const activeBinding = useRef<typeof binding | null>(binding);
  const previousViewerId = useRef(viewerId);
  const resetViewerState = useCallback(() => {
    // Sector topology can stay mounted across accounts, but viewer-scoped
    // overlays must be removed before the next browser paint.
    setSectorReady(false);
    setGalaxyMap(null);
    setGalaxyMapReady(false);
    systemViewCache.current.clear();
    setSystemView(null);
    setSystemViewAuthoritative(false);
    setPlanetView(null);
    setPlanetViewAuthoritative(false);
    setPlanetOverview(EMPTY_OVERVIEW);
    setPlanetOverviewViewerId(viewerId);
    setPlanetOverviewError("");
  }, [viewerId]);
  const reset = useCallback(() => {
    setSector(null);
    setSpaceStageReady(false);
    resetViewerState();
  }, [resetViewerState]);
  useLayoutEffect(() => {
    if (previousViewerId.current === viewerId) return;
    previousViewerId.current = viewerId;
    resetViewerState();
  }, [resetViewerState, viewerId]);
  useLayoutEffect(() => {
    generation.current += 1;
    activeBinding.current = binding;
    return () => { generation.current += 1; activeBinding.current = null; };
  }, [binding]);

  const includePlanetForces = options?.includePlanetForces ?? false;
  const readPlanetOverview = useCallback(async () => {
    if (!client || activeBinding.current !== binding) return;
    const requestGeneration = generation.current;
    const request = ++overviewRequest.current;
    const isCurrent = () => activeBinding.current === binding && generation.current === requestGeneration
      && overviewRequest.current === request;
    try {
      const payload = await client.query<unknown>(includePlanetForces ? "/api/planet-overview?includeForces=1&includeWork=1" : "/api/planet-overview");
      if (!isCurrent()) return;
      const parsed = PlanetOverviewSchema.safeParse(payload);
      if (!parsed.success) throw new Error("星球资源资料暂时无法读取，请刷新重试");
      setPlanetOverviewViewerId(viewerId);
      setPlanetOverview(parsed.data);
      setPlanetOverviewError("");
    } catch (cause) {
      if (isCurrent()) setPlanetOverviewError(cause instanceof Error ? cause.message : "星球资源资料读取失败");
    }
  }, [binding, client, viewerId, includePlanetForces]);
  // Share reads from list opening, economy timers and notifications. A later
  // invalidation queues one follow-up read rather than losing the new state.
  const refreshPlanetOverview = useMemo(
    () => coalesceRefresh(readPlanetOverview, { minIntervalMs: 750 }),
    [readPlanetOverview]
  );
  const showPlanetOverview = options?.showPlanetOverview ?? false;
  useEffect(() => {
    if (showPlanetOverview) queueMicrotask(() => void refreshPlanetOverview());
  }, [planetRefresh.generation, refreshPlanetOverview, showPlanetOverview]);
  const ownedPlanetId = planetView && planetView.planet.ownerId === viewerId ? planetView.planet.id : null;
  const refreshSelectedPlanetEconomy = useCallback(() => {
    if (ownedPlanetId) setPlanetRefresh((value) => ({ generation: value.generation + 1, planetId: ownedPlanetId }));
  }, [ownedPlanetId]);
  useAuthoritativeEconomyRefresh(showPlanetOverview, refreshPlanetOverview);
  useAuthoritativeEconomyRefresh(ownedPlanetId !== null, refreshSelectedPlanetEconomy);
  useEffect(() => {
    if (ownedPlanetId) queueMicrotask(() => void refreshPlanetOverview());
  }, [ownedPlanetId, refreshPlanetOverview]);

  useEffect(() => {
    if (!client) return;
    let active = true;
    const requestGeneration = generation.current;
    const isCurrent = () => active && generation.current === requestGeneration;
    void (async () => {
      const cached = await readStaticSectorCache("sector:active", { requireIntegrity: true });
      if (!isCurrent()) return;
      let integrityFailure = false;
      try {
        const dynamicRequest = client.query<unknown>("/api/sector/dynamic");
        if (cached) {
          const dynamicState = SectorDynamicStateSchema.parse(await dynamicRequest);
          if (
            cached.seed === dynamicState.seed
            && cached.contentVersion === dynamicState.contentVersion
          ) {
            const merged = mergeVersionedSectorState(cached, dynamicState);
            if (!isCurrent()) return;
            setSector(merged);
            setSectorReady(true);
            return;
          }
        }

        const [staticPayload, initialDynamicPayload] = await Promise.all([
          client.query<unknown>("/api/sector/static"),
          cached ? Promise.resolve(null) : dynamicRequest
        ]);
        const snapshot = StaticSectorSnapshotSchema.parse(staticPayload);
        if (!await verifyStaticSectorIntegrity(snapshot, { requireHash: true })) {
          integrityFailure = true;
          throw new Error("STATIC_SECTOR_INTEGRITY_MISMATCH");
        }
        let dynamicState = initialDynamicPayload === null
          ? SectorDynamicStateSchema.parse(await client.query<unknown>("/api/sector/dynamic"))
          : SectorDynamicStateSchema.parse(initialDynamicPayload);
        if (
          snapshot.seed !== dynamicState.seed
          || snapshot.contentVersion !== dynamicState.contentVersion
        ) {
          dynamicState = SectorDynamicStateSchema.parse(await client.query<unknown>("/api/sector/dynamic"));
        }
        const merged = mergeVersionedSectorState(snapshot, dynamicState);
        if (!isCurrent()) return;
        void writeStaticSectorCache(`sector:${snapshot.contentVersion}`, snapshot);
        setSector(merged);
        setSectorReady(true);
        return;
      } catch { /* Keep the legacy route as the rollout fallback. */ }
      if (!isCurrent()) return;
      if (integrityFailure) {
        setSectorReady(true);
        onError?.("星图资源校验失败，请刷新重试");
        return;
      }
      try {
        const payload = await client.query<unknown>("/api/sector");
        if (!isCurrent()) return;
        const parsed = SectorSnapshotSchema.safeParse(payload);
        if (!parsed.success) throw new Error("星图资料暂时无法读取，请刷新重试");
        setSector(parsed.data);
        setSectorReady(true);
      } catch (cause) {
        if (isCurrent()) {
          setSectorReady(true);
          onError?.(cause instanceof Error ? cause.message : "星图连接失败");
        }
      }
    })();
    return () => { active = false; };
  }, [client, onError, sectorRefresh, viewerId]);

  const selectedPlanetRefresh = planetRefresh.planetId === null || planetRefresh.planetId === selectedPlanetId
    ? planetRefresh.generation : 0;
  useEffect(() => {
    const selectionChanged = previousPlanetId.current !== selectedPlanetId;
    previousPlanetId.current = selectedPlanetId;
    setPlanetViewAuthoritative(false);
    if (!client || !selectedPlanetId) {
      setPlanetView(null);
      return;
    }
    if (selectionChanged) setPlanetView(null);
    let active = true;
    let liveResponseApplied = false;
    const requestGeneration = generation.current;
    const isCurrent = () => active && generation.current === requestGeneration;
    if (sector?.contentVersion) {
      void readStaticPlanetCache(sector.contentVersion, selectedPlanetId, { requireIntegrity: true }).then((cached) => {
        if (cached && isCurrent() && !liveResponseApplied) setPlanetView(buildStaticPlanetView(cached));
      });
    }
    void client.query<unknown>(`/api/planets/${encodeURIComponent(selectedPlanetId)}`).then((payload) => {
      if (!isCurrent()) return;
      const parsed = PlanetViewSchema.parse(payload);
      if (parsed.planet.id !== selectedPlanetId) throw new Error("星球资料与当前选择不一致");
      liveResponseApplied = true;
      setPlanetView(parsed);
      setPlanetViewAuthoritative(true);
    }).catch((cause) => {
      if (isCurrent()) onError?.(cause instanceof Error ? cause.message : "星球资料读取失败");
    });
    return () => { active = false; };
  }, [client, onError, sector?.contentVersion, selectedPlanetId, selectedPlanetRefresh, viewerId]);

  useLayoutEffect(() => {
    const selectionChanged = previousSystemId.current !== selectedSystemId
      || previousSystemViewerId.current !== viewerId;
    previousSystemId.current = selectedSystemId;
    previousSystemViewerId.current = viewerId;
    const cacheKey = viewerId && selectedSystemId ? `${viewerId}:${selectedSystemId}` : null;
    const cached = cacheKey ? systemViewCache.current.get(cacheKey) : undefined;
    if (selectionChanged) {
      if (cached) {
        setSystemView(cached);
        setSystemViewAuthoritative(true);
      } else if (selectedSystemId) {
        setSystemView(null);
        setSystemViewAuthoritative(false);
      }
    }
    if (!client || !selectedSystemId || !viewerId) return;
    let active = true;
    let liveResponseApplied = false;
    const requestGeneration = generation.current;
    const isCurrent = () => active && generation.current === requestGeneration;
    if (sector?.contentVersion) {
      void readStaticSystemCache(sector.contentVersion, selectedSystemId, { requireIntegrity: true }).then((cached) => {
        if (cached && isCurrent() && !liveResponseApplied) {
          setSystemView(current => current?.viewer.playerId === viewerId && current.system.id === selectedSystemId
            ? current
            : buildStaticSystemView(cached, viewerId));
        }
      });
    }
    void client.query<unknown>(`/api/systems/${encodeURIComponent(selectedSystemId)}`).then((payload) => {
      if (!isCurrent()) return;
      const parsed = SystemViewSnapshotSchema.safeParse(payload);
      if (!parsed.success) throw new Error("星系资料暂时无法读取，请刷新重试");
      if (parsed.data.viewer.playerId === viewerId && parsed.data.system.id === selectedSystemId) {
        liveResponseApplied = true;
        if (cacheKey) {
          systemViewCache.current.delete(cacheKey);
          systemViewCache.current.set(cacheKey, parsed.data);
          if (systemViewCache.current.size > SYSTEM_VIEW_CACHE_LIMIT) {
            const oldestKey = systemViewCache.current.keys().next().value;
            if (oldestKey !== undefined) systemViewCache.current.delete(oldestKey);
          }
        }
        setSystemView(parsed.data);
        setSystemViewAuthoritative(true);
      }
    }).catch((cause) => {
      if (isCurrent()) {
        onError?.(cause instanceof Error ? cause.message : "星系资料读取失败");
      }
    });
    return () => { active = false; };
  }, [client, onError, sector?.contentVersion, selectedSystemId, systemRefresh, viewerId]);

  useEffect(() => {
    if (!client) return;
    let active = true;
    const requestGeneration = generation.current;
    const isCurrent = () => active && generation.current === requestGeneration;
    // Preserve this viewer's last snapshot during background refresh so a
    // successful command does not tear down the active UI and its draft.
    setGalaxyMap(current => current?.viewer.playerId === viewerId ? current : null);
    void client.query<unknown>("/api/galaxy-map").then((payload) => {
      if (!isCurrent()) return;
      const parsed = GalaxyMapSnapshotSchema.safeParse(payload);
      if (!parsed.success) throw new Error("星图情报暂时无法读取，请刷新重试");
      if (parsed.data.viewer.playerId === viewerId) setGalaxyMap(parsed.data);
      setGalaxyMapReady(true);
    }).catch((cause) => {
      if (isCurrent()) {
        setGalaxyMap(current => current?.viewer.playerId === viewerId ? current : null);
        setGalaxyMapReady(true);
        onError?.(cause instanceof Error ? cause.message : "星图情报读取失败");
      }
    });
    return () => { active = false; };
  }, [client, onError, sectorRefresh, viewerId]);
  return {
    sector, setSector, sectorReady, setSectorReady, galaxyMap, setGalaxyMap,
    galaxyMapReady, setGalaxyMapReady, spaceStageReady, setSpaceStageReady,
    systemView, setSystemView, systemViewAuthoritative, planetView, setPlanetView, planetViewAuthoritative,
    setPlanetViewAuthoritative, resetViewerState, reset, sectorRefresh, setSectorRefresh,
    systemRefresh, setSystemRefresh, planetRefresh, setPlanetRefresh,
    planetOverview, setPlanetOverview, planetOverviewViewerId, setPlanetOverviewViewerId,
    planetOverviewError, setPlanetOverviewError, refreshPlanetOverview
  };
}
