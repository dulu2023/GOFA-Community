import { createCommandKey } from "../../api/command-key.js";
import {
  DevelopmentJobClaimEnvelopeSchema,
  PlanetBaseStructureJobSchema,
  PlanetBaseSnapshotSchema,
  RelicProductionClaimEnvelopeSchema,
  type BlueprintType,
  type DevelopmentJobClaimEnvelope,
  type PlanetBaseSnapshot,
  type RelicProductionClaimEnvelope,
  type PlanetTechnologyType,
  type StructureFunctionItemKey,
  type StructureFunctionKind,
  type StructureType
} from "@gofa/contracts";
import {
  quoteNewStructureTaskWithRules,
  v1PlanetBaseQuoteRules,
  v2PlanetBaseQuoteRules,
  v3PlanetBaseQuoteRules,
  v4PlanetBaseQuoteRules,
  v5PlanetBaseQuoteRules
} from "@gofa/domain";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiClient, ApiError } from "../../api/client.js";

type StructureAction = "build" | "upgrade" | "remove";

type ActionRecord = {
  key: string;
  action: StructureAction;
  planetId: string;
  type: StructureType;
  structureId?: string;
  baselineJobIds: ReadonlySet<string>;
  baselineActiveBuildStructureIds: ReadonlySet<string>;
  baselineStructureLevel: number | null;
  baselineTypeCount: number;
  baselineStructurePresent: boolean;
  ambiguous: boolean;
};

type AuxiliaryActionRecord = {
  key: string;
  planetId: string;
  clearAfterRefreshGeneration: number | null;
};

type StructureAccelerationResult = {
  jobId: string;
  creditsSpent: number;
  creditsRemaining: number;
  completesAt: string;
};

const COMPLETION_RETRY_MIN_MS = 1_000;
const COMPLETION_RETRY_MAX_MS = 60_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

function key(): string { return `base-${createCommandKey()}`; }

function isActiveDevelopmentJob(status: PlanetBaseSnapshot["jobs"][number]["status"]): boolean {
  return status === "scheduled" || status === "resolving" || status === "readyToClaim";
}

function isTimeProgressingDevelopmentJob(status: PlanetBaseSnapshot["jobs"][number]["status"]): boolean {
  return status === "scheduled" || status === "resolving";
}

function isTimeProgressingMission(status: NonNullable<PlanetBaseSnapshot["scanMission"]>["status"]): boolean {
  return status === "outbound" || status === "executing" || status === "returning";
}

export function quoteStructureTaskForSnapshot(
  snapshot: PlanetBaseSnapshot,
  type: StructureType,
  targetLevel: number,
  structureId?: string
) {
  const authoritative = structureId ? snapshot.upgradeQuotes?.find((quote) =>
    quote.structureId === structureId && quote.targetLevel === targetLevel
      && snapshot.structures.some((structure) => structure.id === structureId
        && structure.type === type && structure.level + 1 === targetLevel)
  ) : undefined;
  if (authoritative) return {
    cost: authoritative.cost,
    durationMs: authoritative.durationMs,
    ruleVersion: authoritative.ruleVersion
  };
  const targetVersion = structureId
    ? snapshot.structures.find((structure) => structure.id === structureId)?.ruleVersion
      ?? snapshot.jobs.find((job) => job.structureId === structureId)?.ruleVersion
    : undefined;
  const ruleVersions = targetVersion ? [targetVersion] : [
    ...snapshot.structures.map((structure) => structure.ruleVersion),
    ...snapshot.jobs.map((job) => job.ruleVersion)
  ];
  const rules = (type === "citadelRelicCenter" && targetLevel > 1) || ruleVersions.includes("slice-planet-base-5") ? v5PlanetBaseQuoteRules
    : ruleVersions.includes("slice-planet-base-4") ? v4PlanetBaseQuoteRules
    : ruleVersions.includes("slice-planet-base-3") ? v3PlanetBaseQuoteRules
      : ruleVersions.includes("slice-planet-base-2") ? v2PlanetBaseQuoteRules
        : v1PlanetBaseQuoteRules;
  return quoteNewStructureTaskWithRules({
    type,
    targetLevel,
    efficiency: snapshot.planet.efficiency
  }, rules);
}

function abandonedPlanetResult(value: unknown): boolean {
  return typeof value === "object" && value !== null
    && (value as { planetAbandoned?: unknown }).planetAbandoned === true;
}

function structureAccelerationResult(value: unknown): StructureAccelerationResult {
  if (typeof value !== "object" || value === null) throw new Error("建筑加速响应无效");
  const result = value as Partial<StructureAccelerationResult>;
  if (typeof result.jobId !== "string"
    || !Number.isInteger(result.creditsSpent) || Number(result.creditsSpent) <= 0
    || !Number.isInteger(result.creditsRemaining) || Number(result.creditsRemaining) < 0
    || typeof result.completesAt !== "string" || !Number.isFinite(Date.parse(result.completesAt))) {
    throw new Error("建筑加速响应无效");
  }
  return {
    jobId: result.jobId,
    creditsSpent: Number(result.creditsSpent),
    creditsRemaining: Number(result.creditsRemaining),
    completesAt: result.completesAt
  };
}

function applyAcceptedStructureJob(
  snapshot: PlanetBaseSnapshot,
  response: unknown,
  optimisticJobId?: string
): PlanetBaseSnapshot | null {
  if (snapshot.planet.id.length === 0 || typeof response !== "object" || response === null) return null;
  const parsed = PlanetBaseStructureJobSchema.safeParse((response as { job?: unknown }).job);
  if (!parsed.success || (parsed.data.kind !== "build" && parsed.data.kind !== "upgrade")) return null;
  const job = parsed.data;
  const provisional = optimisticJobId ? snapshot.jobs.find((entry) => entry.id === optimisticJobId) : undefined;
  const jobsWithoutProvisional = provisional
    ? snapshot.jobs.filter((entry) => entry.id !== provisional.id)
    : snapshot.jobs;
  const jobs = jobsWithoutProvisional.some((entry) => entry.id === job.id)
    ? jobsWithoutProvisional.map((entry) => entry.id === job.id ? job : entry)
    : [...jobsWithoutProvisional, job];
  const alreadyOccupied = snapshot.structures.some((structure) => structure.slotIndex === job.slotIndex)
    || jobs.some((entry) => entry.id !== job.id && entry.slotIndex === job.slotIndex && isActiveDevelopmentJob(entry.status));
  const slots = job.kind === "build" && !provisional && !alreadyOccupied
    ? { ...snapshot.slots, used: snapshot.slots.used + 1, available: Math.max(0, snapshot.slots.available - 1) }
    : snapshot.slots;
  const inventory = {
    metal: Math.max(0, snapshot.economy.inventory.metal + (provisional?.paidCost.metal ?? 0) - job.paidCost.metal),
    gas: Math.max(0, snapshot.economy.inventory.gas + (provisional?.paidCost.gas ?? 0) - job.paidCost.gas),
    crystal: Math.max(0, snapshot.economy.inventory.crystal + (provisional?.paidCost.crystal ?? 0) - job.paidCost.crystal)
  };
  return {
    ...snapshot,
    stateVersion: provisional ? snapshot.stateVersion : snapshot.stateVersion + 1,
    economy: { ...snapshot.economy, inventory },
    jobs,
    slots
  };
}

function firstOpenStructureSlot(snapshot: PlanetBaseSnapshot): number | null {
  const occupied = new Set([
    ...snapshot.structures.map((structure) => structure.slotIndex),
    ...snapshot.jobs.filter((job) => isActiveDevelopmentJob(job.status)).map((job) => job.slotIndex)
  ]);
  for (let slotIndex = 0; slotIndex < snapshot.slots.total; slotIndex += 1) {
    if (!occupied.has(slotIndex)) return slotIndex;
  }
  return null;
}

function createOptimisticStructureJob(
  snapshot: PlanetBaseSnapshot,
  action: StructureAction,
  type: StructureType,
  structureId: string | undefined,
  id: string,
  nowMs: number
): PlanetBaseSnapshot | null {
  const structure = structureId ? snapshot.structures.find((entry) => entry.id === structureId) : undefined;
  const targetLevel = action === "upgrade" ? (structure?.level ?? 0) + 1 : 1;
  const slotIndex = action === "build" ? firstOpenStructureSlot(snapshot) : structure?.slotIndex;
  if (action === "upgrade" && !structure) return null;
  if (slotIndex === null || slotIndex === undefined) return null;
  const quote = quoteStructureTaskForSnapshot(snapshot, type, targetLevel, structureId);
  if (quote.cost.metal > snapshot.economy.inventory.metal
    || quote.cost.gas > snapshot.economy.inventory.gas
    || quote.cost.crystal > snapshot.economy.inventory.crystal) return null;
  const submittedAt = nowMs;
  const job = PlanetBaseStructureJobSchema.parse({
    id,
    structureId: structureId ?? `pending:${id}`,
    type,
    kind: action,
    slotIndex,
    status: "scheduled",
    oldLevel: action === "upgrade" ? structure!.level : 0,
    targetLevel,
    paidCost: quote.cost,
    refund: { metal: 0, gas: 0, crystal: 0 },
    submittedAt: new Date(submittedAt).toISOString(),
    completesAt: new Date(submittedAt + quote.durationMs).toISOString(),
    ruleVersion: quote.ruleVersion
  });
  const next = applyAcceptedStructureJob(snapshot, { job }, undefined);
  return next;
}

function rollbackOptimisticStructureJob(snapshot: PlanetBaseSnapshot, optimisticJobId: string): PlanetBaseSnapshot {
  const job = snapshot.jobs.find((entry) => entry.id === optimisticJobId);
  if (!job) return snapshot;
  return {
    ...snapshot,
    stateVersion: Math.max(0, snapshot.stateVersion - 1),
    jobs: snapshot.jobs.filter((entry) => entry.id !== optimisticJobId),
    economy: {
      ...snapshot.economy,
      inventory: {
        metal: snapshot.economy.inventory.metal + job.paidCost.metal,
        gas: snapshot.economy.inventory.gas + job.paidCost.gas,
        crystal: snapshot.economy.inventory.crystal + job.paidCost.crystal
      }
    },
    slots: job.kind === "build"
      ? { ...snapshot.slots, used: Math.max(0, snapshot.slots.used - 1), available: snapshot.slots.available + 1 }
      : snapshot.slots
  };
}

function logicalActionKey(
  planetId: string,
  action: StructureAction,
  type: StructureType,
  structureId?: string
): string {
  return `${planetId}:${action}:${structureId ?? type}`;
}

export function structureOperationKey(
  action: StructureAction,
  type: StructureType,
  structureId?: string
): string {
  return structureId ? `building:${structureId}` : `build:${type}`;
}

export function claimOperationKey(jobId: string): string {
  return `job:${jobId}`;
}

function scopedOperationKey(planetId: string, operationKey: string): string {
  return `${planetId}\u0000${operationKey}`;
}

function actionRecord(
  idempotencyKey: string,
  action: StructureAction,
  type: StructureType,
  planetId: string,
  structureId: string | undefined,
  snapshot: PlanetBaseSnapshot | null
): ActionRecord {
  const structures = snapshot?.planet.id === planetId ? snapshot.structures : [];
  const jobs = snapshot?.planet.id === planetId ? snapshot.jobs : [];
  return {
    key: idempotencyKey,
    action,
    planetId,
    type,
    structureId,
    baselineJobIds: new Set(jobs.map((job) => job.id)),
    baselineActiveBuildStructureIds: new Set(jobs
      .filter((job) => job.kind === "build" && job.type === type
        && isActiveDevelopmentJob(job.status))
      .map((job) => job.structureId)),
    baselineStructureLevel: structureId
      ? structures.find((structure) => structure.id === structureId)?.level ?? null
      : null,
    baselineTypeCount: structures.filter((structure) => structure.type === type).length,
    baselineStructurePresent: structureId
      ? structures.some((structure) => structure.id === structureId)
      : false,
    ambiguous: false
  };
}

function snapshotProvesAction(record: ActionRecord, snapshot: PlanetBaseSnapshot): boolean {
  if (!record.ambiguous || snapshot.planet.id !== record.planetId) return false;
  const newJobs = snapshot.jobs.filter((job) => !record.baselineJobIds.has(job.id) && !job.id.startsWith("optimistic:"));
  if (record.action === "build") {
    return snapshot.structures.filter((structure) => structure.type === record.type
      && !record.baselineActiveBuildStructureIds.has(structure.id)).length
      > record.baselineTypeCount
      || newJobs.some((job) => job.kind === "build" && job.type === record.type);
  }
  if (record.action === "upgrade") {
    const level = snapshot.structures.find((structure) => structure.id === record.structureId)?.level;
    return (record.baselineStructureLevel !== null && level !== undefined && level > record.baselineStructureLevel)
      || newJobs.some((job) => job.kind === "upgrade" && job.structureId === record.structureId);
  }
  return newJobs.some((job) => job.kind === "remove" && job.structureId === record.structureId)
    || (record.baselineStructurePresent
      && !snapshot.structures.some((structure) => structure.id === record.structureId));
}

function retryDelay(attempts: number): number {
  return Math.min(
    COMPLETION_RETRY_MAX_MS,
    COMPLETION_RETRY_MIN_MS * 2 ** Math.min(Math.max(0, attempts - 1), 6)
  );
}

export type PlanetBaseRefreshSignal = {
  generation: number;
  planetId: string | null;
};

export function usePlanetBase(
  client: ApiClient,
  planetId: string | null,
  refreshSignal?: PlanetBaseRefreshSignal,
  includeRequirements=false
) {
  const [snapshot, setSnapshot] = useState<PlanetBaseSnapshot | null>(null);
  const [error, setError] = useState("");
  const [pendingOperationKeys, setPendingOperationKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [completionRetryGeneration, setCompletionRetryGeneration] = useState(0);
  const mountedRef = useRef(true);
  const selectedPlanetRef = useRef(planetId);
  const snapshotRef = useRef<PlanetBaseSnapshot | null>(null);
  const requestGenerationRef = useRef(0);
  const refreshInFlightRef = useRef<{ planetId: string; generation: number; promise: Promise<boolean> } | null>(null);
  const acceptedRefreshGenerationRef = useRef(0);
  const pendingOperationKeysRef = useRef(new Set<string>());
  const reconcileRequestedRef = useRef(0);
  const reconcileInFlightRef = useRef<Promise<void> | null>(null);
  const actionKeysRef = useRef(new Map<string, ActionRecord>());
  const auxiliaryActionKeysRef = useRef(new Map<string, AuxiliaryActionRecord>());
  const completionAttemptsRef = useRef(new Map<string, number>());
  const observedRefreshGenerationRef = useRef(refreshSignal?.generation ?? 0);
  selectedPlanetRef.current = planetId;

  const beginOperation = useCallback((submittedPlanetId: string, operationKey: string): boolean => {
    const scopedKey = scopedOperationKey(submittedPlanetId, operationKey);
    if (pendingOperationKeysRef.current.has(scopedKey)) return false;
    pendingOperationKeysRef.current.add(scopedKey);
    if (mountedRef.current) setPendingOperationKeys(new Set(pendingOperationKeysRef.current));
    return true;
  }, []);

  const finishOperation = useCallback((submittedPlanetId: string, operationKey: string): void => {
    const scopedKey = scopedOperationKey(submittedPlanetId, operationKey);
    if (!pendingOperationKeysRef.current.delete(scopedKey)) return;
    if (mountedRef.current) setPendingOperationKeys(new Set(pendingOperationKeysRef.current));
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const refresh = useCallback((): Promise<boolean> => {
    if (!planetId) return Promise.resolve(false);
    const inFlight = refreshInFlightRef.current;
    if (inFlight?.planetId === planetId) return inFlight.promise;
    const requestedPlanetId = planetId;
    const generation = ++requestGenerationRef.current;
    const operation = (async () => {
      try {
        const payload = await client.query<unknown>(`/api/planets/${encodeURIComponent(planetId)}/base${includeRequirements?'?includeRequirements=1':''}`);
        const next = PlanetBaseSnapshotSchema.parse(payload);
        if (
          generation !== requestGenerationRef.current
          || selectedPlanetRef.current !== requestedPlanetId
          || next.planet.id !== requestedPlanetId
        ) return false;
        const current = snapshotRef.current;
        if (current?.planet.id === requestedPlanetId && current.stateVersion > next.stateVersion) return false;
        snapshotRef.current = next;
        const acceptedRefreshGeneration = ++acceptedRefreshGenerationRef.current;
        for (const [logicalAction, record] of actionKeysRef.current) {
          if (snapshotProvesAction(record, next)) actionKeysRef.current.delete(logicalAction);
        }
        for (const [logicalAction, record] of auxiliaryActionKeysRef.current) {
          if (record.planetId === requestedPlanetId
            && record.clearAfterRefreshGeneration !== null
            && acceptedRefreshGeneration > record.clearAfterRefreshGeneration) {
            auxiliaryActionKeysRef.current.delete(logicalAction);
          }
        }
        setSnapshot(next);
        setError("");
        return true;
      } catch (cause) {
        if (generation === requestGenerationRef.current && selectedPlanetRef.current === requestedPlanetId) {
          setError(cause instanceof Error ? cause.message : "基地资料读取失败");
        }
        throw cause;
      }
    })().finally(() => {
      if (refreshInFlightRef.current?.promise === operation) refreshInFlightRef.current = null;
    });
    refreshInFlightRef.current = { planetId: requestedPlanetId, generation, promise: operation };
    return operation;
  }, [client, planetId,includeRequirements]);

  const reconcileInBackground = useCallback(() => {
    reconcileRequestedRef.current += 1;
    if (reconcileInFlightRef.current) return;
    const operation = (async () => {
      let reconciledGeneration = 0;
      while (reconciledGeneration < reconcileRequestedRef.current) {
        reconciledGeneration = reconcileRequestedRef.current;
        try { await refresh(); } catch { /* The command result remains authoritative; a later refresh can retry. */ }
      }
    })().finally(() => {
      if (reconcileInFlightRef.current === operation) reconcileInFlightRef.current = null;
    });
    reconcileInFlightRef.current = operation;
  }, [refresh]);

  useEffect(() => {
    // In development React StrictMode replays the mount effect while the
    // original read is still in flight. Preserve that request and its
    // generation so the response is accepted instead of being discarded as
    // stale. A different planet still resets the controller normally.
    const inFlight = refreshInFlightRef.current;
    const replayingSameRead = inFlight?.planetId === planetId
      && inFlight.generation === requestGenerationRef.current;
    if (replayingSameRead) return;
    // If this planet was selected again after another selection invalidated
    // its earlier read, let the new generation start a fresh request.
    if (inFlight?.planetId === planetId) refreshInFlightRef.current = null;
    requestGenerationRef.current += 1;
    completionAttemptsRef.current.clear();
    snapshotRef.current = null;
    setSnapshot(null);
    setError("");
    if (!planetId) return;
    void refresh().catch(() => undefined);
  }, [planetId, refresh]);

  useEffect(() => {
    if (!refreshSignal || refreshSignal.generation === observedRefreshGenerationRef.current) return;
    observedRefreshGenerationRef.current = refreshSignal.generation;
    if (!planetId || (refreshSignal.planetId && refreshSignal.planetId !== planetId)) return;
    void refresh().catch(() => undefined);
  }, [planetId, refresh, refreshSignal?.generation, refreshSignal?.planetId]);

  useEffect(() => {
    if (!snapshot || snapshot.planet.id !== planetId) return;
    const activeJobs = [...snapshot.jobs, ...snapshot.functionJobs]
      .filter((job) => isTimeProgressingDevelopmentJob(job.status))
      .map((job) => ({ id: job.id, completesAt: job.completesAt }));
    // Legacy excavation uses a separate snapshot field, but needs the same
    // authoritative deadline refresh as manual excavation/function jobs.
    if (snapshot.relicProduction && snapshot.relicProduction.status !== "readyToClaim") {
      activeJobs.push({ id: `relic:${snapshot.relicProduction.jobId}`, completesAt: snapshot.relicProduction.dueAt });
    }
    if (snapshot.scanMission && isTimeProgressingMission(snapshot.scanMission.status) && snapshot.scanMission.completesAt) {
      activeJobs.push({
        id: `scan:${snapshot.scanMission.id}`,
        completesAt: snapshot.scanMission.completesAt
      });
    }
    activeJobs.sort((left, right) => Date.parse(left.completesAt) - Date.parse(right.completesAt));
    const activeKeys = new Set(activeJobs.map((job) => `${job.id}:${job.completesAt}`));
    for (const completionKey of completionAttemptsRef.current.keys()) {
      if (!activeKeys.has(completionKey)) completionAttemptsRef.current.delete(completionKey);
    }
    const earliest = activeJobs[0];
    if (!earliest) return;
    const completionKey = `${earliest.id}:${earliest.completesAt}`;
    const attempts = completionAttemptsRef.current.get(completionKey) ?? 0;
    const untilDue = Date.parse(earliest.completesAt) - client.clock.now();
    const delay = untilDue > 0
      ? Math.min(untilDue, MAX_TIMEOUT_MS)
      : attempts === 0 ? 0 : retryDelay(attempts);
    const timeout = setTimeout(() => {
      completionAttemptsRef.current.set(completionKey, attempts + 1);
      void refresh()
        .then((accepted) => {
          if (!accepted) setCompletionRetryGeneration((value) => value + 1);
        })
        .catch(() => setCompletionRetryGeneration((value) => value + 1));
    }, delay);
    return () => clearTimeout(timeout);
  }, [client, completionRetryGeneration, planetId, refresh, snapshot]);

  const command = useCallback(async (
    action: StructureAction,
    type: StructureType,
    structureId?: string
  ) => {
    if (!planetId) return;
    const operationKey = structureOperationKey(action, type, structureId);
    if (!beginOperation(planetId, operationKey)) return;
    const path = action === "build" ? `/api/planets/${encodeURIComponent(planetId)}/structures`
      : `/api/planets/${encodeURIComponent(planetId)}/structures/${encodeURIComponent(structureId!)}`;
    const logicalAction = logicalActionKey(planetId, action, type, structureId);
    const existing = actionKeysRef.current.get(logicalAction);
    const record = existing ?? actionRecord(
      key(),
      action,
      type,
      planetId,
      structureId,
      snapshotRef.current
    );
    actionKeysRef.current.set(logicalAction, record);
    const optimisticJobId = `optimistic:${record.key}`;
    if (action !== "remove" && mountedRef.current && snapshotRef.current) {
      const optimistic = createOptimisticStructureJob(snapshotRef.current, action, type, structureId, optimisticJobId, client.clock.now());
      if (optimistic) {
        snapshotRef.current = optimistic;
        setSnapshot(optimistic);
      }
    }
    const body = action === "build" ? { type, idempotencyKey: record.key } : { idempotencyKey: record.key };
    let commandSucceeded = false;
    try {
      const response = action === "remove"
        ? await client.deleteCommand<unknown>(path, body)
        : await client.command<unknown>(action === "upgrade" ? `${path}/upgrade` : path, body);
      commandSucceeded = true;
      actionKeysRef.current.delete(logicalAction);
      if (action === "remove" && abandonedPlanetResult(response)) {
        snapshotRef.current = null;
        setSnapshot(null);
        setError("");
        return;
      }
      if (mountedRef.current && selectedPlanetRef.current === planetId) {
        const current = snapshotRef.current;
        if (current) {
          const optimistic = applyAcceptedStructureJob(current, response, optimisticJobId);
          if (optimistic) {
            snapshotRef.current = optimistic;
            setSnapshot(optimistic);
          }
        }
      }
      // The command response is the submission acknowledgement. Reconcile the
      // full authoritative base in the background so a slow remote read cannot
      // make an accepted build/upgrade feel unresponsive.
      reconcileInBackground();
    } catch (cause) {
      if (!commandSucceeded) {
        if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) {
          actionKeysRef.current.delete(logicalAction);
          if (mountedRef.current && snapshotRef.current) {
            const rolledBack = rollbackOptimisticStructureJob(snapshotRef.current, optimisticJobId);
            snapshotRef.current = rolledBack;
            setSnapshot(rolledBack);
          }
        } else {
          record.ambiguous = true;
          if (snapshotRef.current && snapshotProvesAction(record, snapshotRef.current)) {
            actionKeysRef.current.delete(logicalAction);
          }
        }
      }
      throw cause;
    } finally {
      finishOperation(planetId, operationKey);
    }
  }, [beginOperation, client, finishOperation, planetId, reconcileInBackground]);

  const auxiliaryCommand = useCallback(async (
    logicalAction: string,
    operationKey: string,
    method: "POST" | "DELETE",
    path: string,
    payload: Record<string, unknown>
  ) => {
    if (!planetId || !beginOperation(planetId, operationKey)) return;
    const scopedLogicalAction = `${planetId}:${logicalAction}`;
    const record = auxiliaryActionKeysRef.current.get(scopedLogicalAction) ?? {
      key: key(),
      planetId,
      clearAfterRefreshGeneration: null
    };
    auxiliaryActionKeysRef.current.set(scopedLogicalAction, record);
    let commandSucceeded = false;
    try {
      const body = { ...payload, idempotencyKey: record.key };
      const response = method === "DELETE"
        ? await client.deleteCommand<unknown>(path, body)
        : await client.command<unknown>(path, body);
      commandSucceeded = true;
      record.clearAfterRefreshGeneration = acceptedRefreshGenerationRef.current;
      setError("");
      // The command response is the acknowledgement. Reconcile the full base
      // snapshot in the background so a slow read does not block interaction.
      reconcileInBackground();
      return response;
    } catch (cause) {
      if (!commandSucceeded) {
        if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) {
          auxiliaryActionKeysRef.current.delete(scopedLogicalAction);
        } else {
          record.clearAfterRefreshGeneration = acceptedRefreshGenerationRef.current;
        }
      }
      setError(cause instanceof Error ? cause.message : "建筑命令失败");
      if (cause instanceof ApiError && cause.code === "TRADE_QUOTE_STALE") void refresh();
      throw cause;
    } finally {
      finishOperation(planetId, operationKey);
    }
  }, [beginOperation, client, finishOperation, planetId, reconcileInBackground, refresh]);

  const claimDevelopmentJob = useCallback(async (path: string): Promise<DevelopmentJobClaimEnvelope | undefined> => {
    if (!planetId) return undefined;
    const submittedPlanetId = planetId;
    const submittedRequestGeneration = requestGenerationRef.current;
    const jobId = decodeURIComponent(path.split("/").at(-2) ?? path);
    const operationKey = claimOperationKey(jobId);
    if (!beginOperation(submittedPlanetId, operationKey)) return undefined;
    try {
      let receipt: DevelopmentJobClaimEnvelope;
      try {
        receipt = DevelopmentJobClaimEnvelopeSchema.parse(await client.command<unknown>(path, { idempotencyKey: key() }));
      } catch (cause) {
        if (
          mountedRef.current
          && selectedPlanetRef.current === submittedPlanetId
          && requestGenerationRef.current === submittedRequestGeneration
        ) {
          setError(cause instanceof Error ? cause.message : "建筑领取失败");
        }
        throw cause;
      }
      if (
        mountedRef.current
        && selectedPlanetRef.current === submittedPlanetId
        && requestGenerationRef.current === submittedRequestGeneration
      ) {
        setError("");
        // The claim receipt is authoritative for the immediate result. Refresh
        // the base snapshot in the background so a slow read does not delay UI.
        reconcileInBackground();
      }
      return receipt;
    } finally {
      finishOperation(submittedPlanetId, operationKey);
    }
  }, [beginOperation, client, finishOperation, planetId, reconcileInBackground]);

  const claimRelicProduction = useCallback(async (jobId: string): Promise<RelicProductionClaimEnvelope | undefined> => {
    if (!planetId) return undefined;
    const submittedPlanetId = planetId;
    const submittedRequestGeneration = requestGenerationRef.current;
    const operationKey = claimOperationKey(jobId);
    if (!beginOperation(submittedPlanetId, operationKey)) return undefined;
    try {
      const receipt = RelicProductionClaimEnvelopeSchema.parse(await client.command<unknown>(
        `/api/relic-production/${encodeURIComponent(jobId)}/claim`,
        { idempotencyKey: key() }
      ));
      if (
        mountedRef.current
        && selectedPlanetRef.current === submittedPlanetId
        && requestGenerationRef.current === submittedRequestGeneration
      ) {
        setError("");
        reconcileInBackground();
      }
      return receipt;
    } catch (cause) {
      if (
        mountedRef.current
        && selectedPlanetRef.current === submittedPlanetId
        && requestGenerationRef.current === submittedRequestGeneration
      ) setError(cause instanceof Error ? cause.message : "遗物领取失败");
      throw cause;
    } finally {
      finishOperation(submittedPlanetId, operationKey);
    }
  }, [beginOperation, client, finishOperation, planetId, reconcileInBackground]);

  const pendingPrefix = planetId ? `${planetId}\u0000` : "";
  const pendingActions = new Set(planetId
    ? [...pendingOperationKeys]
        .filter((operationKey) => operationKey.startsWith(pendingPrefix))
        .map((operationKey) => operationKey.slice(pendingPrefix.length))
    : []);

  return {
    snapshot,
    error,
    pending: pendingActions.size > 0,
    pendingActions,
    isPending: (operationKey: string) => pendingActions.has(operationKey),
    refresh,
    build: (type: StructureType) => command("build", type),
    upgrade: (id: string, type: StructureType) => command("upgrade", type, id),
    remove: (id: string, type: StructureType) => command("remove", type, id),
    accelerateStructure: async (jobId: string) => {
      if (jobId.startsWith("optimistic:")) return undefined;
      return structureAccelerationResult(await auxiliaryCommand(
        `accelerate-structure:${jobId}`,
        claimOperationKey(jobId),
        "POST",
        `/api/structure-jobs/${encodeURIComponent(jobId)}/accelerate`,
        {}
      ));
    },
    cancelStructure: (jobId: string) => auxiliaryCommand(
      `cancel-structure:${jobId}`,
      claimOperationKey(jobId),
      "POST",
      `/api/structure-jobs/${encodeURIComponent(jobId)}/cancel`,
      {}
    ),
    claimStructureJob: (jobId: string) => claimDevelopmentJob(
      `/api/structure-jobs/${encodeURIComponent(jobId)}/claim`
    ),
    runFunction: (
      structureId: string,
      kind: StructureFunctionKind,
      itemKey: StructureFunctionItemKey,
      quantity: number
    ) => {
      const production = kind === "buildShip" || kind === "buildCarrier";
      const expectedProductionEventPpm = production
        ? snapshotRef.current?.functionOptions.find(option => option.structureId === structureId
            && option.kind === kind && option.itemKey === itemKey)?.batchQuote?.productionEventPpm
        : undefined;
      if (production && expectedProductionEventPpm === undefined) {
        return Promise.reject(new Error("生产活动报价尚未加载，请刷新建筑页面后重试"));
      }
      return auxiliaryCommand(
        `function:${structureId}:${kind}:${itemKey}:${quantity}`,
        `building:${structureId}`,
        "POST",
        `/api/planets/${encodeURIComponent(planetId!)}/structures/${encodeURIComponent(structureId)}/functions`,
        {kind,itemKey,quantity,...(production ? {expectedProductionEventPpm} : {})}
      );
    },
    accelerateFunction: (jobId: string) => auxiliaryCommand(
      `accelerate:${jobId}`,
      claimOperationKey(jobId),
      "POST",
      `/api/structure-function-jobs/${encodeURIComponent(jobId)}/accelerate`,
      {}
    ),
    cancelFunction: (jobId: string) => auxiliaryCommand(
      `cancel:${jobId}`,
      claimOperationKey(jobId),
      "POST",
      `/api/structure-function-jobs/${encodeURIComponent(jobId)}/cancel`,
      {}
    ),
    claimFunctionJob: (jobId: string) => claimDevelopmentJob(
      `/api/structure-function-jobs/${encodeURIComponent(jobId)}/claim`
    ),
    claimRelicProduction,
    cancelRelicProduction: (jobId:string) => auxiliaryCommand(
      `relic-cancel:${jobId}`, claimOperationKey(jobId), 'POST', `/api/relic-production/${encodeURIComponent(jobId)}/cancel`, {}
    ),
    accelerateRelicProduction: (jobId:string) => auxiliaryCommand(
      `relic-accelerate:${jobId}`, claimOperationKey(jobId), 'POST', `/api/relic-production/${encodeURIComponent(jobId)}/accelerate`, {}
    ),
    startScanMission: (missionId: string, fleetId: string) => auxiliaryCommand(
      `scan-start:${missionId}:${fleetId}`,
      `scan:${missionId}`,
      "POST",
      `/api/scan-missions/${encodeURIComponent(missionId)}/start`,
      { fleetId }
    ),
    dropScanMission: (missionId: string) => auxiliaryCommand(
      `scan-drop:${missionId}`,
      `scan:${missionId}`,
      "DELETE",
      `/api/scan-missions/${encodeURIComponent(missionId)}`,
      {}
    ),
    removeTechnology: (technologyType: PlanetTechnologyType) => auxiliaryCommand(
      `technology-remove:${technologyType}`,
      `technology:${technologyType}`,
      "DELETE",
      `/api/planets/${encodeURIComponent(planetId!)}/technologies/${encodeURIComponent(technologyType)}`,
      {}
    ),
    removeBlueprint: (blueprintType: BlueprintType) => auxiliaryCommand(
      `blueprint-remove:${blueprintType}`,
      `blueprint:${blueprintType}`,
      "DELETE",
      `/api/planets/${encodeURIComponent(planetId!)}/blueprints/${encodeURIComponent(blueprintType)}`,
      {}
    ),
    transferFreighters: (
      fleetId: string,
      model: "freighterMk1" | "freighterMk2",
      quantity: number,
      direction: "embark" | "disembark"
    ) => auxiliaryCommand(
      `freighter:${fleetId}:${model}:${quantity}:${direction}`,
      `fleet:${fleetId}`,
      "POST",
      `/api/planets/${encodeURIComponent(planetId!)}/fleets/${encodeURIComponent(fleetId)}/freighters`,
      { model, quantity, direction, expectedStateVersion: snapshotRef.current?.stateVersion }
    ),
    trade: (soldResource: "metal" | "gas" | "crystal", boughtResource: "metal" | "gas" | "crystal", soldAmount: number) => auxiliaryCommand(
      `trade:${soldResource}:${boughtResource}:${soldAmount}`,
      "trade",
      "POST",
      `/api/planets/${encodeURIComponent(planetId!)}/trade`,
      { soldResource, boughtResource, soldAmount, tradeRate: snapshotRef.current?.modifiers.tradeRate }
    )
  };
}
