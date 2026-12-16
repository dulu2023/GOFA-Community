import { SectorSnapshotSchema, type SectorSnapshot } from "@gofa/contracts";
import type { SectorConfig } from "@gofa/content";
import { generateSectorStaticFields } from "./static-map-seed.js";

export { deriveStaticPlanetSeed, generateSectorStaticFields } from "./static-map-seed.js";

export function abundanceBonus(rating: number): number {
  if (!Number.isFinite(rating) || rating < 1 || rating > 5 || !Number.isInteger(rating * 2)) {
    throw new RangeError("Abundance rating must be a half-step from 1 to 5");
  }
  return rating - 1;
}

/**
 * Compose the backwards-compatible API/seed shape from immutable map fields
 * and live ownership state. `contentVersion` never controls this overlay.
 */
export function generateSector(config: SectorConfig): SectorSnapshot {
  const staticSector = generateSectorStaticFields(config);
  return SectorSnapshotSchema.parse({
    ...staticSector,
    systems: staticSector.systems.map((system) => ({
      ...system,
      planets: system.planets.map((planet) => ({
        ...planet,
        ownerId: system.kind === "home" ? config.homeOwnerId : null
      }))
    }))
  });
}
