import {
  DevelopmentJobReceiptSchema,
  FrozenDevelopmentOutcomeSchema,
  type DevelopmentJobReceipt,
  type DevelopmentJobStatus,
  type StructureFunctionKind
} from "@gofa/contracts";

export const ACTIVE_DEVELOPMENT_JOB_STATUSES = [
  "scheduled",
  "resolving",
  "readyToClaim"
] as const satisfies readonly DevelopmentJobStatus[];

export const TERMINAL_DEVELOPMENT_JOB_STATUSES = [
  "claimed",
  "cancelled",
  "invalidated"
] as const satisfies readonly DevelopmentJobStatus[];

export const OCCUPATION_PRESERVED_FUNCTION_KINDS = [
  "quickScan",
  "deepScan"
] as const satisfies readonly StructureFunctionKind[];

export function readableDevelopmentJobReceipt(value: unknown): DevelopmentJobReceipt | null {
  const parsed = DevelopmentJobReceiptSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function isOccupationPreservedReadyFunctionJob(input: {
  status: string;
  kind: string;
}): boolean {
  return input.status === "readyToClaim"
    && OCCUPATION_PRESERVED_FUNCTION_KINDS.some((kind) => kind === input.kind);
}

export function detachableReadyScanSource(input: {
  actorId: string;
  planetId: string | null;
  structureId: string | null;
  status: string;
  kind: string;
  readyAt: Date | null;
  sourceStructureLevel: number | null;
  frozenResult: unknown;
}): { sourcePlanetId: string; sourceStructureId: string } | null {
  if (!input.actorId || !input.planetId || !input.structureId || !input.readyAt
    || !input.sourceStructureLevel
    || !isOccupationPreservedReadyFunctionJob(input)) return null;
  const frozen = FrozenDevelopmentOutcomeSchema.safeParse(input.frozenResult);
  if (!frozen.success || frozen.data.kind !== "scanDiscovery") return null;
  const expectedScanType = input.kind === "quickScan" ? "quick" : "deep";
  if (frozen.data.value.scanningArrayId !== input.structureId
    || frozen.data.value.scanType !== expectedScanType
    || frozen.data.value.sourceStructureLevel !== input.sourceStructureLevel) return null;
  return { sourcePlanetId: input.planetId, sourceStructureId: input.structureId };
}
