import type { GalaxyMapSystem } from "@gofa/contracts";

export type ColonizationIntel = GalaxyMapSystem["colonization"];
export const COLONIZATION_COLORS = { high: "#55c77b", medium: "#e5bd4f", low: "#df5d67", unavailable: "#596269" } as const;

/** Display-only normalization over the loaded main map, never the viewport.
 * Preserve authoritative scoring/weights and missing intel; fortress systems
 * are displayed separately at the requested maximum value.
 */
export function relativeColonizationSystems<T extends {mapRegion?:"main"|"voidFortress";empty:number;citadels:number;colonization?:ColonizationIntel}>(
  systems: readonly T[]
): Array<Omit<T,"colonization"> & {colonization?:ColonizationIntel}> {
  const score = (intel: ColonizationIntel | undefined) => intel?.band !== "unavailable"
    && typeof intel?.value === "number" && Number.isFinite(intel.value) ? intel.value : null;
  let minimum = Infinity, maximum = -Infinity;
  for (const system of systems) {
    if (system.mapRegion === "voidFortress") continue;
    const value = score(system.colonization);
    if (value !== null) { minimum = Math.min(minimum,value); maximum = Math.max(maximum,value); }
  }
  return systems.map(system => {
    const intel = system.colonization;
    if (system.mapRegion === "voidFortress") return {
      ...system,
      colonization: {
        emptyPlanets: intel?.emptyPlanets ?? system.empty,
        citadelPlanets: intel?.citadelPlanets ?? system.citadels,
        value: 1,
        band: "high"
      }
    };
    if (!intel) return system;
    const raw = score(intel);
    const value = raw === null ? null : maximum > minimum ? (raw-minimum)/(maximum-minimum) : .5;
    const band: ColonizationIntel["band"] = value === null ? "unavailable" : value >= .67 ? "high" : value >= .34 ? "medium" : "low";
    return {...system,colonization:{...intel,value,band}};
  });
}

function mix(a: string, b: string, t: number) {
  const ah = Number.parseInt(a.slice(1), 16), bh = Number.parseInt(b.slice(1), 16);
  const c = (shift: number) => Math.round(((ah >> shift) & 255) * (1 - t) + ((bh >> shift) & 255) * t);
  return `#${((c(16) << 16) | (c(8) << 8) | c(0)).toString(16).padStart(6, "0")}`;
}

/** Continuous display ramp; relative endpoints are a readability choice. */
export function colonizationColor(value: number | null | undefined, band: keyof typeof COLONIZATION_COLORS) {
  if (value == null || band === "unavailable") return COLONIZATION_COLORS.unavailable;
  const v = Math.max(0, Math.min(1, value));
  return v <= .5 ? mix(COLONIZATION_COLORS.low, COLONIZATION_COLORS.medium, v * 2) : mix(COLONIZATION_COLORS.medium, COLONIZATION_COLORS.high, (v - .5) * 2);
}

/** Values come from the existing server projection, never ownership or resource stock. */
export function colonizationPresentation(system: { empty: number; citadels: number; colonization?: ColonizationIntel }) {
  const intel = system.colonization;
  const band = intel?.band ?? "unavailable";
  return {
    color: colonizationColor(intel?.value, band),
    band,
    empty: intel?.emptyPlanets ?? system.empty,
    citadels: intel?.citadelPlanets ?? system.citadels,
    // Color is intrinsic system value; empty count separately indicates availability.
    visibleField: !!intel && intel.value != null && band !== "unavailable"
  };
}
