import {
  sliceStructureFunctionV3Rules,
  structureFunctionItemsV3
} from "./slice-structure-function-3.js";
import type { StructureFunctionItem } from "./slice-structure-function-1.js";

/**
 * v4 replaces only values backed by the newly supplied original screenshots.
 * v3 remains available for existing jobs and save data.
 */
export const structureFunctionItemsV4 = {
  ...structureFunctionItemsV3,
  spyDrone: {
    ...structureFunctionItemsV3.spyDrone,
    cost: { metal: 28, gas: 219, crystal: 28 },
    durationMs: 137_000
  },
  quickScan: {
    ...structureFunctionItemsV3.quickScan,
    durationMs: 25_000
  },
  deepScan: {
    ...structureFunctionItemsV3.deepScan,
    durationMs: 20 * 60_000
  }
} as const satisfies Record<string, StructureFunctionItem>;

export const sliceStructureFunctionV4Rules = {
  ...sliceStructureFunctionV3Rules,
  ruleVersion: "slice-structure-function-4",
  definitions: structureFunctionItemsV4,
  provenance: {
    ...sliceStructureFunctionV3Rules.provenance,
    scanningArrayUpgrade56: "reported",
    droneCosts: "reported",
    droneDurations: "reported",
    scanDurations: "reported"
  },
  assumptions: {
    ...sliceStructureFunctionV3Rules.assumptions
  }
} as const;

export type StructureFunctionV4ItemKey = keyof typeof structureFunctionItemsV4;
