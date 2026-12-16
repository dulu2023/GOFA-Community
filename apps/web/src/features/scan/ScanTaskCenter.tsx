import { createCommandKey } from "../../api/command-key.js";
import { FleetCandidateSummary } from "../fleet/FleetCandidateSummary.js";
import { OriginalPanelHeader } from "../../components/original-ui/OriginalPanel.js";
import {
  FleetSchema,
  FleetLoadoutSnapshotSchema,
  MissionFleetCandidatesResponseSchema,
  ScanMissionSchema,
  ScanMissionClaimEnvelopeSchema,
  type Fleet,
  type ScanFleetComposition,
  type FleetLoadoutSnapshot,
  type MissionFleetCandidate,
  type ScanMissionClaimEnvelope,
  type ScanMission
} from "@gofa/contracts";
import { Check, ChevronRight, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { describeScanMissionEnemy, canFinishScanMission, isScanMissionDispatchable } from "@gofa/domain";
import { ApiClient, ApiError } from "../../api/client.js";
import type { ClaimPosition } from "../../components/XpClaimFeedback.js";
import { FleetComposition } from "../fleet/FleetComposition.js";
import { CargoLoader } from "../fleet/CargoLoader.js";
import { scanMissionPossibleRewards } from "./scan-mission-rewards.js";
import { readScanMission, readScanMissionPage } from "./scan-mission-api.js";

export type ScanTaskCenterProps = {
  client: ApiClient;
  identityKey: string;
  refreshSignal?: number;
  onFleetChanged?(): void;
  onScanChanged?(): void;
  onDevelopmentClaim?(claim: ScanMissionClaimEnvelope, position: ClaimPosition): void;
  onClose(): void;
};

function key(): string { return `scan-${createCommandKey()}`; }
function time(value: string | null): string { return value ? new Date(value).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : "--"; }
function duration(ms: number): string {
  const seconds = Math.floor(ms / 1_000);
  return `${String(Math.floor(seconds / 3600)).padStart(2, "0")}:${String(Math.floor(seconds % 3600 / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
function missionStatus(status: ScanMission["status"]): string {
  return ({ discovered: "待派遣", outbound: "出航中", executing: "执行中", returning: "返航中", completed: "已完成", withdrawn: "已撤回", failed: "任务失败" })[status];
}
function visibleRewardSummary(mission: ScanMission): string | null {
  const parts = scanMissionPossibleRewards(mission).map(reward => `${reward.label} ${reward.amount}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}
function enemySummary(mission: ScanMission): string {
  return mission.catalog
    ? describeScanMissionEnemy(mission.catalog)
    : mission.kind === "pirate" ? "敌情不明" : "未发现敌舰";
}
const CARRIER_LABELS: Record<Fleet["carrierModel"], string> = {
  carrierMk1: "一型航母",
  carrierMk2: "二型航母",
  carrierMk3: "三型航母",
  carrierVoid: "VOID 航母"
};
function unavailableFleetStatus(fleet: Fleet): string {
  if (fleet.status === "traveling") return "航行中，无法派遣";
  if (fleet.status === "docked") return "母舰安全港，无法派遣";
  if (fleet.status === "destroyed") return "舰队已损毁";
  return "当前任务不可派遣";
}
export function orderTasks(missions: ScanMission[]): ScanMission[] {
  const stable = <T,>(items: T[], compare: (left: T, right: T) => number) => items
    .map((value, index) => ({ value, index }))
    .sort((left, right) => compare(left.value, right.value) || left.index - right.index)
    .map(({ value }) => value);
  const active = (status: ScanMission["status"]) => status === "outbound" || status === "executing" || status === "returning" || status === "failed";
  return [
    ...stable(missions.filter((item) => item.status === "completed"), (left, right) => Date.parse(right.completesAt ?? right.discoveredAt) - Date.parse(left.completesAt ?? left.discoveredAt)),
    ...stable(missions.filter((item) => item.status === "discovered"), (left, right) => Date.parse(right.discoveredAt) - Date.parse(left.discoveredAt)),
    ...stable(missions.filter((item) => active(item.status)), (left, right) => Date.parse(left.completesAt ?? "9999-12-31") - Date.parse(right.completesAt ?? "9999-12-31"))
  ];
}

type DispatchStage = "detail" | "pick" | "compose" | "payload" | "confirm";

export function useScanTaskCenter({ client, identityKey, refreshSignal, onFleetChanged, onScanChanged, onDevelopmentClaim, onClose }: ScanTaskCenterProps) {
  const [missions, setMissions] = useState<ScanMission[]>([]);
  const missionsRef = useRef<ScanMission[]>([]);
  const [selectedMission, setSelectedMission] = useState<ScanMission | null>(null);
  const [candidates, setCandidates] = useState<MissionFleetCandidate[]>([]);
  const [fleetRoster, setFleetRoster] = useState<Fleet[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [candidateLoading, setCandidateLoading] = useState(false);
  const [dispatchStage, setDispatchStage] = useState<DispatchStage>("detail");
  const [selectedFleet, setSelectedFleet] = useState<Fleet | null>(null);
  const [selectedLoadout, setSelectedLoadout] = useState<FleetLoadoutSnapshot | null>(null);
  const [composition, setComposition] = useState<ScanFleetComposition | null>(null);
  const [loadedIdentity, setLoadedIdentity] = useState<string | null>(null);
  const identityGeneration = useRef(0);
  const listReadGeneration = useRef(0);
  const loadingMoreRef = useRef(false);
  const nextCursorRef = useRef<string | null>(null);
  const consumedCursors = useRef(new Set<string>());
  const candidateReadGeneration = useRef(0);
  const mutationPending = useRef(false);
  const selectedMissionRef = useRef<ScanMission | null>(null);
  const mounted = useRef(true);
  const identity = useRef(identityKey);
  const externalRefresh = useRef({ identityKey, signal: refreshSignal });
  identity.current = identityKey;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const isCurrentIdentity = (requestedIdentity: string, request: number) => mounted.current
    && identityGeneration.current === request && identity.current === requestedIdentity;
  const commitMissions = useCallback((nextMissions: ScanMission[]) => {
    missionsRef.current = nextMissions;
    setMissions(nextMissions);
  }, []);
  const commitCursor = (cursor: string | null) => {
    nextCursorRef.current = cursor;
    setNextCursor(cursor);
  };
  const applyAuthoritativeMission = useCallback((nextMission: ScanMission) => {
    const current = missionsRef.current;
    const nextMissions = current.some((mission) => mission.id === nextMission.id)
      ? current.map((mission) => mission.id === nextMission.id ? nextMission : mission)
      : [...current, nextMission];
    commitMissions(nextMissions);
    if (selectedMissionRef.current?.id !== nextMission.id) return;
    if (nextMission.status === "withdrawn") {
      selectedMissionRef.current = null;
      setSelectedMission(null); setCandidates([]); setFleetRoster([]); setCandidateLoading(false);
      return;
    }
    selectedMissionRef.current = nextMission;
    setSelectedMission(nextMission);
    if (!isScanMissionDispatchable(nextMission)) {
      setDispatchStage("detail"); setCandidates([]); setFleetRoster([]); setCandidateLoading(false);
      setSelectedFleet(null); setSelectedLoadout(null); setComposition(null);
    }
  }, [commitMissions]);
  const refresh = useCallback(async (background = false) => {
    const requestedIdentity = identityKey;
    const identityRequest = identityGeneration.current;
    const request = ++listReadGeneration.current;
    loadingMoreRef.current = false; setLoadingMore(false);
    if (!background) setLoading(true);
    try {
      const page = await readScanMissionPage(client);
      if (!isCurrentIdentity(requestedIdentity, identityRequest) || listReadGeneration.current !== request) return;
      const incomingIds = new Set(page.items.map((mission) => mission.id));
      const selected = background ? selectedMissionRef.current : null;
      let verifiedSelection: ScanMission | null = null;
      if (selected && !incomingIds.has(selected.id)) {
        try {
          verifiedSelection = await readScanMission(client, selected.id);
        } catch (cause) {
          if (!(cause instanceof ApiError && cause.status === 404 && cause.code === "MISSION_NOT_FOUND")) throw cause;
        }
        if (!isCurrentIdentity(requestedIdentity, identityRequest)
          || listReadGeneration.current !== request
          || selectedMissionRef.current?.id !== selected.id) return;
      }
      const preservedSelection = verifiedSelection ? [verifiedSelection] : [];
      const nextMissions = [...page.items, ...preservedSelection];
      // A cursor is valid only for the exact first-page snapshot that issued
      // it. Reset the chain on every authoritative refresh; retaining an old
      // deeper cursor can permanently skip rows inserted ahead of that page.
      consumedCursors.current.clear();
      commitCursor(page.nextCursor);
      commitMissions(nextMissions); setLoadedIdentity(requestedIdentity); setError("");
      const currentSelection = selected && nextMissions.find((mission) => mission.id === selected.id);
      if (!currentSelection || currentSelection.status === "withdrawn") {
        selectedMissionRef.current = null;
        setSelectedMission(null); setCandidates([]); setFleetRoster([]); setCandidateLoading(false);
      } else {
        selectedMissionRef.current = currentSelection;
        setSelectedMission(currentSelection);
        if (!isScanMissionDispatchable(currentSelection)) {
          setDispatchStage("detail"); setCandidates([]); setFleetRoster([]); setCandidateLoading(false);
          setSelectedFleet(null); setSelectedLoadout(null); setComposition(null);
        }
      }
    } catch (cause) {
      if (isCurrentIdentity(requestedIdentity, identityRequest) && listReadGeneration.current === request) setError(cause instanceof Error ? cause.message : "扫描任务读取失败");
    } finally {
      if (!background && isCurrentIdentity(requestedIdentity, identityRequest) && listReadGeneration.current === request) setLoading(false);
    }
  }, [client, identityKey, commitMissions]);

  const loadMore = useCallback(async () => {
    const cursor = nextCursorRef.current;
    if (!cursor || loadingMoreRef.current) return;
    const requestedIdentity = identityKey;
    const identityRequest = identityGeneration.current;
    const request = listReadGeneration.current;
    if (consumedCursors.current.has(cursor)) {
      setError("扫描任务分页游标无效");
      commitCursor(null);
      return;
    }
    consumedCursors.current.add(cursor);
    loadingMoreRef.current = true; setLoadingMore(true);
    try {
      const page = await readScanMissionPage(client, { cursor });
      if (!isCurrentIdentity(requestedIdentity, identityRequest) || listReadGeneration.current !== request) return;
      const merged = [...missionsRef.current];
      const indexes = new Map(merged.map((mission, index) => [mission.id, index] as const));
      for (const mission of page.items) {
        const index = indexes.get(mission.id);
        if (index === undefined) { indexes.set(mission.id, merged.length); merged.push(mission); }
        else merged[index] = mission;
      }
      commitMissions(merged); commitCursor(page.nextCursor); setError("");
    } catch (cause) {
      if (isCurrentIdentity(requestedIdentity, identityRequest) && listReadGeneration.current === request) {
        consumedCursors.current.delete(cursor);
        setError(cause instanceof Error ? cause.message : "扫描任务读取失败");
      }
    } finally {
      if (isCurrentIdentity(requestedIdentity, identityRequest) && listReadGeneration.current === request) {
        loadingMoreRef.current = false; setLoadingMore(false);
      }
    }
  }, [client, identityKey, commitMissions]);

  useEffect(() => {
    identityGeneration.current += 1;
    mutationPending.current = false;
    loadingMoreRef.current = false;
    consumedCursors.current.clear();
    selectedMissionRef.current = null;
    commitMissions([]); commitCursor(null); setSelectedMission(null); setCandidates([]); setFleetRoster([]); setError(""); setPending(null); setCandidateLoading(false); setLoadingMore(false); setLoadedIdentity(null);
    setDispatchStage("detail"); setSelectedFleet(null); setSelectedLoadout(null); setComposition(null);
    void refresh();
  }, [identityKey, refresh, commitMissions]);

  useEffect(() => {
    const previous = externalRefresh.current;
    externalRefresh.current = { identityKey, signal: refreshSignal };
    if (previous.identityKey !== identityKey || previous.signal === refreshSignal) return;
    void refresh(true);
  }, [identityKey, refresh, refreshSignal]);

  const selectMission = (mission: ScanMission) => {
    selectedMissionRef.current = mission;
    setSelectedMission(mission); setCandidates([]); setFleetRoster([]);
    candidateReadGeneration.current += 1;
    setDispatchStage("detail"); setSelectedFleet(null); setSelectedLoadout(null); setComposition(null);
  };

  const beginDispatch = async () => {
    const mission = selectedMissionRef.current;
    if (!mission || !isScanMissionDispatchable(mission)) return;
    const requestedIdentity = identityKey;
    const identityRequest = identityGeneration.current;
    const request = ++candidateReadGeneration.current;
    setCandidateLoading(true);
    // Roster and eligibility are independent reads. Neither should delay the
    // other; only the authoritative candidate response enables selection.
    void client.query<unknown>("/api/fleets").then((rosterPayload) => {
      if (!isCurrentIdentity(requestedIdentity, identityRequest) || candidateReadGeneration.current !== request) return;
      setFleetRoster(FleetSchema.array().parse(rosterPayload));
    }).catch(() => undefined);
    try {
      const payload = await client.query<unknown>(`/api/scan-missions/${encodeURIComponent(mission.id)}/candidates`);
      const next = MissionFleetCandidatesResponseSchema.parse(payload);
      if (!isCurrentIdentity(requestedIdentity, identityRequest) || candidateReadGeneration.current !== request || next.missionId !== mission.id) return;
      setCandidates(next.candidates.map((candidate, index) => ({ candidate, index }))
        .sort((left, right) => left.candidate.totalDurationMs - right.candidate.totalDurationMs || left.index - right.index).map(({ candidate }) => candidate));
      setDispatchStage("pick");
      setError("");
    } catch (cause) {
      if (isCurrentIdentity(requestedIdentity, identityRequest) && candidateReadGeneration.current === request) setError(cause instanceof Error ? cause.message : "候选舰队读取失败");
    } finally {
      if (isCurrentIdentity(requestedIdentity, identityRequest) && candidateReadGeneration.current === request) setCandidateLoading(false);
    }
  };

  const openComposition = async (fleetId: string): Promise<boolean> => {
    const mission = selectedMissionRef.current;
    if (!mission || !isScanMissionDispatchable(mission)) return false;
    const requestedIdentity = identityKey;
    const identityRequest = identityGeneration.current;
    const request = ++candidateReadGeneration.current;
    setCandidateLoading(true);
    try {
      const snapshot = FleetLoadoutSnapshotSchema.parse(await client.query<unknown>(
        `/api/fleets/${encodeURIComponent(fleetId)}/loadout`
      ));
      if (!isCurrentIdentity(requestedIdentity, identityRequest) || candidateReadGeneration.current !== request) return false;
      setSelectedFleet(snapshot.fleet);
      setSelectedLoadout(snapshot);
      setComposition({
        ships: { ...snapshot.fleet.ships },
        troops: snapshot.fleet.troops,
        cargo: { ...snapshot.fleet.cargo },
        spyDrones: snapshot.fleet.spyDrones ?? 0
      });
      setDispatchStage("compose");
      setError("");
      return true;
    } catch (cause) {
      if (isCurrentIdentity(requestedIdentity, identityRequest) && candidateReadGeneration.current === request) {
        setError(cause instanceof Error ? cause.message : "舰队配置读取失败");
      }
      return false;
    } finally {
      if (isCurrentIdentity(requestedIdentity, identityRequest) && candidateReadGeneration.current === request) setCandidateLoading(false);
    }
  };

  const command = async (path: string, body?: Record<string, unknown>, fleetChanged = false): Promise<boolean> => {
    if (mutationPending.current) return false;
    const requestedIdentity = identityKey;
    const request = identityGeneration.current;
    mutationPending.current = true;
    setPending(path);
    let acknowledged = false;
    try {
      const payload = await client.command<unknown>(path, { ...(body ?? {}), idempotencyKey: key() });
      if (!isCurrentIdentity(requestedIdentity, request)) return false;
      acknowledged = true;
      const mission = ScanMissionSchema.safeParse(
        payload && typeof payload === "object" ? (payload as { mission?: unknown }).mission : undefined
      );
      if (mission.success) {
        // A list read issued before this command can still resolve after the
        // server has committed the newer mission state. Retire that read so
        // it cannot paint an old `discovered` snapshot over `outbound`.
        listReadGeneration.current += 1;
        setLoading(false); setError("");
        applyAuthoritativeMission(mission.data);
      }
      if (fleetChanged) onFleetChanged?.();
      onScanChanged?.();
      // Paint the command response first, then always reconcile the open page.
      // The immediate state keeps the command responsive while the v2 read is
      // pending; listReadGeneration prevents an older page from overwriting it.
      void refresh(true).catch(() => undefined);
    } catch (cause) {
      if (isCurrentIdentity(requestedIdentity, request)) {
        if (cause instanceof ApiError && cause.code === "FLEET_LOADOUT_VERSION_STALE" && selectedFleet) {
          const fleetId = selectedFleet.id;
          setDispatchStage("pick");
          setSelectedFleet(null); setSelectedLoadout(null); setComposition(null);
          const reloaded = await openComposition(fleetId);
          if (reloaded && isCurrentIdentity(requestedIdentity, request)) setError("舰队配置已更新，请重新确认派遣");
        } else {
          setError(cause instanceof Error ? cause.message : "任务命令失败");
        }
      }
    }
    finally { if (isCurrentIdentity(requestedIdentity, request)) { mutationPending.current = false; setPending(null); } }
    return acknowledged;
  };

  const confirmDispatch = async (speedPercent=100) => {
    const mission = selectedMissionRef.current;
    const fleet = selectedFleet;
    const loadout = selectedLoadout;
    if (!mission || !isScanMissionDispatchable(mission) || !fleet || !loadout || !composition) return;
    const candidate=candidateByFleetId.get(fleet.id);
    if (!candidate || !canFinishScanMission(mission.discoveredAt, client.clock.now(), Math.ceil(candidate.outboundDurationMs*100/speedPercent), candidate.executionDurationMs)) {
      setError("预计完成时间超过任务截止时间，无法派遣");
      return;
    }
    const acknowledged = await command(
      `/api/scan-missions/${encodeURIComponent(mission.id)}/start`,
      {
        fleetId: fleet.id,
        composition,
        speedPercent,
        expectedLoadoutStateVersion: loadout.stateVersion,
        ...(loadout.loadoutRevision ? { expectedLoadoutRevision: loadout.loadoutRevision } : {})
      },
      true
    );
    if (acknowledged) {
      setDispatchStage("detail");
      setSelectedFleet(null); setSelectedLoadout(null); setComposition(null);
    }
  };
  const claim = async (missionId: string, button: HTMLButtonElement) => {
    if (mutationPending.current) return;
    const requestedIdentity = identityKey;
    const request = identityGeneration.current;
    const rect = button.getBoundingClientRect();
    const path = `/api/scan-missions/${encodeURIComponent(missionId)}/claim`;
    mutationPending.current = true;
    setPending(path);
    try {
      const envelope = ScanMissionClaimEnvelopeSchema.parse(await client.command<unknown>(path, {
        idempotencyKey: key()
      }));
      if (!isCurrentIdentity(requestedIdentity, request)) return;
      onDevelopmentClaim?.(envelope, {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2
      });
      listReadGeneration.current += 1;
      commitMissions(missionsRef.current.filter((mission) => mission.id !== missionId));
      if (selectedMissionRef.current?.id === missionId) {
        selectedMissionRef.current = null; setSelectedMission(null);
      }
      onScanChanged?.();
      void refresh(true).catch(() => undefined);
    } catch (cause) {
      if (isCurrentIdentity(requestedIdentity, request)) {
        setError(cause instanceof Error ? cause.message : "任务确认失败");
      }
    } finally {
      if (isCurrentIdentity(requestedIdentity, request)) {
        mutationPending.current = false;
        setPending(null);
      }
    }
  };
  const drop = async (missionId: string): Promise<boolean> => {
    if (mutationPending.current) return false;
    const requestedIdentity = identityKey;
    const request = identityGeneration.current;
    mutationPending.current = true;
    setPending(`drop:${missionId}`);
    try {
      const payload = await client.deleteCommand<unknown>(`/api/scan-missions/${encodeURIComponent(missionId)}`, { idempotencyKey: key() });
      if (!isCurrentIdentity(requestedIdentity, request)) return false;
      listReadGeneration.current += 1;
      const mission = ScanMissionSchema.safeParse(payload && typeof payload === "object" ? (payload as { mission?: unknown }).mission : undefined);
      if (mission.success) applyAuthoritativeMission(mission.data);
      else {
        commitMissions(missionsRef.current.filter((item) => item.id !== missionId));
        if (selectedMissionRef.current?.id === missionId) { selectedMissionRef.current = null; setSelectedMission(null); }
      }
      onScanChanged?.();
      void refresh(true).catch(() => undefined);
      return true;
    } catch (cause) { if (isCurrentIdentity(requestedIdentity, request)) setError(cause instanceof Error ? cause.message : "放弃失败"); }
    finally { if (isCurrentIdentity(requestedIdentity, request)) { mutationPending.current = false; setPending(null); } }
    return false;
  };

  const currentIdentity = loadedIdentity === identityKey;
  const visibleMissions = currentIdentity ? missions : [];
  const visibleSelectedMission = currentIdentity ? selectedMission : null;
  const candidateByFleetId = new Map(candidates.map((candidate) => [candidate.fleetId, candidate]));
  const rosterByFleetId = new Map(fleetRoster.map((fleet) => [fleet.id, fleet]));
  const selectedRewardSummary = visibleSelectedMission ? visibleRewardSummary(visibleSelectedMission) : null;
  const visibleFleetIds = [
    ...candidates.map((candidate) => candidate.fleetId),
    ...fleetRoster.map((fleet) => fleet.id).filter((fleetId) => !candidateByFleetId.has(fleetId))
  ].filter((fleetId, index, fleetIds) => fleetIds.indexOf(fleetId) === index
    && rosterByFleetId.get(fleetId)?.status !== "destroyed");

  const clearSelection = () => {
    selectedMissionRef.current = null;
    candidateReadGeneration.current += 1;
    setSelectedMission(null); setDispatchStage("detail"); setCandidateLoading(false);
    setSelectedFleet(null); setSelectedLoadout(null); setComposition(null);
  };
  return { dispatchStage, setDispatchStage, error, loading, loadingMore, hasMore: nextCursor !== null, pending, candidateLoading, visibleMissions, visibleSelectedMission, visibleFleetIds, selectedFleet, selectedLoadout, composition, setComposition, candidateByFleetId, rosterByFleetId, selectedRewardSummary, selectMission, clearSelection, beginDispatch, openComposition, confirmDispatch, command, claim, drop, refresh, loadMore, onClose };
}

export type ScanTaskViewModel = ReturnType<typeof useScanTaskCenter>;
export function ScanTaskCenter(props: ScanTaskCenterProps & { render?: (state: ScanTaskViewModel) => import("react").ReactNode }) {
  const state = useScanTaskCenter(props);
  if (props.render) return props.render(state);
  const { dispatchStage, setDispatchStage, error, loading, loadingMore, hasMore, pending, candidateLoading, visibleMissions, visibleSelectedMission, visibleFleetIds, selectedFleet, selectedLoadout, composition, setComposition, candidateByFleetId, rosterByFleetId, selectedRewardSummary, selectMission, beginDispatch, openComposition, confirmDispatch, command, claim, drop, refresh, loadMore, onClose } = state;
  const dispatchShell = dispatchStage !== "detail";
  return <div className={dispatchShell ? "scan-task-center__dispatch-shell" : "scan-task-center"} role={dispatchShell ? "region" : "dialog"} aria-label={dispatchShell ? "扫描任务派遣" : undefined} aria-modal={dispatchShell ? undefined : "false"} aria-labelledby={dispatchShell ? undefined : "scan-task-center-title"} aria-busy={loading || loadingMore || pending !== null || candidateLoading}>
    {dispatchStage === "pick" ? <OriginalPanelHeader glyph="carrier" title="执行扫描任务" onClose={onClose} /> : null}
    {dispatchShell && error ? <p className="scan-task-center__error" role="alert">{error}</p> : null}
    {!dispatchShell ? <><header className="scan-task-center__header"><div><small>全局任务</small><h2 id="scan-task-center-title">扫描中心</h2></div><button type="button" className="icon-button" aria-label="关闭扫描中心" title="关闭" onClick={onClose}><X aria-hidden="true" /></button></header>
    {error ? <p className="scan-task-center__error" role="alert">{error}</p> : null}
    <div className="scan-task-center__body">
      <section className="scan-task-center__tasks" aria-label="扫描任务列表">
        {orderTasks(visibleMissions).map((mission) => <article key={mission.id} className={`scan-task-center__task${visibleSelectedMission?.id === mission.id ? " scan-task-center__task--selected" : ""}`}><button type="button" className="scan-task-center__select" aria-label={`查看 ${mission.id}`} disabled={dispatchStage !== "detail" || pending !== null} onClick={() => selectMission(mission)}><strong>{mission.catalog?.displayName ?? mission.id}</strong>{mission.catalog ? <small>等级 {mission.catalog.level} · {mission.catalog.skullCount} 骷髅 · CR {mission.catalog.credits}</small> : null}<small>{missionStatus(mission.status)} · {mission.completesAt ? time(mission.completesAt) : time(mission.discoveredAt)}</small></button>{mission.status === "completed" ? <button type="button" className="planet-base__claim-check" disabled={pending !== null} aria-label={`确认完成 ${mission.id}`} title="确认完成" onClick={(event) => void claim(mission.id, event.currentTarget)}><Check aria-hidden="true" /></button> : null}{mission.status === "outbound" || mission.status === "executing" ? <button type="button" disabled={pending !== null} aria-label={`撤回 ${mission.id}`} onClick={() => void command(`/api/scan-missions/${encodeURIComponent(mission.id)}/withdraw`, undefined, true)}>撤回</button> : null}{mission.status === "discovered" || mission.status === "failed" ? <button type="button" disabled={pending !== null} aria-label={`放弃 ${mission.id}`} onClick={() => void drop(mission.id)}>放弃</button> : null}</article>)}
        {hasMore ? <button type="button" className="hud-command scan-task-center__load-more" aria-label="加载更多扫描任务" disabled={loadingMore || pending !== null} onClick={() => void loadMore()}>{loadingMore ? "正在加载更多任务" : "加载更多"}</button> : null}
        {!loading && visibleMissions.length === 0 ? <p>暂无扫描任务</p> : null}
      </section>
      {dispatchStage === "detail" ? <section className="scan-task-center__details" aria-label="任务详情">
        {visibleSelectedMission ? <>
          <header className="scan-task-center__details-header"><div><small>{visibleSelectedMission.kind === "pirate" ? "海盗遭遇" : visibleSelectedMission.kind === "special" ? "特殊任务" : "资源扫描"}</small><h3>{visibleSelectedMission.catalog?.displayName ?? visibleSelectedMission.id}</h3></div><strong>{missionStatus(visibleSelectedMission.status)}</strong></header>
          <dl className="scan-task-center__details-facts"><div><dt>任务状态</dt><dd>{missionStatus(visibleSelectedMission.status)}</dd></div><div><dt>发现时间</dt><dd>{time(visibleSelectedMission.discoveredAt)}</dd></div>{visibleSelectedMission.completesAt ? <div><dt>预计完成</dt><dd>{time(visibleSelectedMission.completesAt)}</dd></div> : null}{visibleSelectedMission.catalog ? <div><dt>任务规格</dt><dd>等级 {visibleSelectedMission.catalog.level} · {visibleSelectedMission.catalog.skullCount} 骷髅 · CR {visibleSelectedMission.catalog.credits}</dd></div> : null}<div><dt>敌方编队（估计）</dt><dd>{enemySummary(visibleSelectedMission)}</dd></div>{selectedRewardSummary ? <div><dt>可能的奖励</dt><dd>{selectedRewardSummary}</dd></div> : null}</dl>
          {isScanMissionDispatchable(visibleSelectedMission) ? <footer className="scan-task-center__detail-actions"><button type="button" className="hud-command" disabled={pending !== null || candidateLoading} onClick={() => void beginDispatch()}>派遣</button></footer> : null}
        </> : <div className="scan-task-center__details-empty">请选择一个扫描任务</div>}
      </section> : null}</div></> : null}
      {visibleSelectedMission && isScanMissionDispatchable(visibleSelectedMission) && dispatchStage === "pick" ? <section className="scan-task-center__candidates" aria-label="可用舰队"><div className="scan-task-center__dispatch-toolbar"><button type="button" className="hud-command" onClick={() => setDispatchStage("detail")}>返回任务详情</button><h3>{visibleSelectedMission.catalog?.displayName ?? visibleSelectedMission.id}</h3></div>{candidateLoading ? <p>正在读取</p> : visibleFleetIds.map((fleetId) => {
        const candidate = candidateByFleetId.get(fleetId);
        const fleet = rosterByFleetId.get(fleetId);
        const carrierLabel = fleet?.name ?? candidate?.name ?? (fleet ? CARRIER_LABELS[fleet.carrierModel] : candidate?.carrierModel) ?? "未知航母";
        return <article key={fleetId} className="scan-task-center__fleet-row"><FleetCandidateSummary fleet={fleet} label={carrierLabel} location={candidate?.originPlanetName ?? (fleet?.stationedPlanetId ? `驻守 ${fleet.stationedPlanetId}` : "位置资料未获取")} eta={candidate?`总耗时 ${duration(candidate.totalDurationMs)}`:""} status={!candidate && fleet?unavailableFleetStatus(fleet):undefined}/><button type="button" className="icon-button" disabled={pending !== null || !candidate} aria-label={`编成 ${carrierLabel}`} title="编成" onClick={() => candidate && void openComposition(fleetId)}><ChevronRight aria-hidden="true" /></button></article>;
      })}</section> : null}
      {visibleSelectedMission && isScanMissionDispatchable(visibleSelectedMission) && dispatchStage === "compose" && selectedFleet && selectedLoadout && composition ? <FleetComposition fleet={selectedFleet} loadout={selectedLoadout} value={composition} onChange={(next) => setComposition((current) => current ? { ...current, ...next } : current)} onBack={() => setDispatchStage("pick")} onContinue={() => setDispatchStage("payload")} showTroops={false} allowEmpty /> : null}
      {visibleSelectedMission && isScanMissionDispatchable(visibleSelectedMission) && dispatchStage === "payload" && selectedFleet && selectedLoadout && composition ? <CargoLoader
        fleet={selectedFleet}
        inventory={selectedLoadout.planet?.resources ?? { metal: 0, gas: 0, crystal: 0 }}
        availableSpyDrones={selectedLoadout.planet?.spyDrones ?? 0}
        troops={composition.troops}
        troopMaximum={selectedLoadout.planet?.troops ?? selectedFleet.troops}
        onTroopsChange={(troops) => setComposition((current) => current ? { ...current, troops } : current)}
        value={{ ...composition.cargo, spyDrones: composition.spyDrones ?? 0 }}
        allowEmpty
        onChange={(cargo) => setComposition((current) => current ? { ...current, cargo: { metal: cargo.metal, gas: cargo.gas, crystal: cargo.crystal }, spyDrones: cargo.spyDrones ?? 0 } : current)}
        onBack={() => setDispatchStage("compose")}
        onContinue={() => setDispatchStage("confirm")}
      /> : null}
      {visibleSelectedMission && isScanMissionDispatchable(visibleSelectedMission) && dispatchStage === "confirm" && selectedFleet && composition ? <section className="fleet-flow-panel" aria-label="确认派遣"><header className="fleet-flow-panel__header"><div><span>{CARRIER_LABELS[selectedFleet.carrierModel]}</span><h2>确认派遣</h2></div><strong>单航母扫描</strong></header><p>将以当前编成执行扫描任务。</p><dl><div><dt>战斗舰船</dt><dd>{Object.entries(composition.ships).filter(([, count]) => count > 0).map(([model, count]) => `${model} × ${count}`).join("、") || "无"}</dd></div><div><dt>地面部队</dt><dd>{composition.troops}</dd></div><div><dt>资源</dt><dd>金属 {composition.cargo.metal} · 气体 {composition.cargo.gas} · 晶体 {composition.cargo.crystal}</dd></div><div><dt>间谍无人机</dt><dd>{composition.spyDrones ?? 0}</dd></div></dl><footer className="fleet-flow-panel__commands"><button type="button" className="hud-command" onClick={() => setDispatchStage("payload")}>返回载荷</button><button type="button" className="hud-command" disabled={pending !== null} onClick={() => void confirmDispatch()}>确认派遣</button></footer></section> : null}
  </div>;
}
