import type { SystemMapModeView } from "./map-mode.js";

export type InfluenceGradientStop = { offset: number; alpha: number };
export type InfluenceRadialBand = { radiusRatio: number; alpha: number };

const DIPLOMACY_GRADIENT_STOPS: readonly InfluenceGradientStop[] = [
  { offset: 0, alpha: 0.13 },
  { offset: 0.42, alpha: 0.075 },
  { offset: 1, alpha: 0 }
];

function hasDiplomacyController(view: SystemMapModeView): boolean {
  return view.mode === "diplomacy"
    && view.tone !== "unknown"
    && view.tone !== "uncontrolled";
}

export function influenceGradientStops(view: SystemMapModeView): readonly InfluenceGradientStop[] {
  return hasDiplomacyController(view) ? DIPLOMACY_GRADIENT_STOPS : [];
}

function gradientAlphaAt(stops: readonly InfluenceGradientStop[], offset: number): number {
  const clampedOffset = Math.max(0, Math.min(1, offset));
  for (let index = 1; index < stops.length; index += 1) {
    const previous = stops[index - 1]!;
    const next = stops[index]!;
    if (clampedOffset > next.offset) continue;
    const progress = (clampedOffset - previous.offset) / (next.offset - previous.offset);
    return previous.alpha + (next.alpha - previous.alpha) * progress;
  }
  return stops.at(-1)?.alpha ?? 0;
}

export function influenceRadialBands(
  view: SystemMapModeView,
  bandCount = 12
): readonly InfluenceRadialBand[] {
  const stops = influenceGradientStops(view);
  if (stops.length === 0) return [];
  const radii = Array.from({ length: bandCount }, (_, index) => 1 - index / bandCount);
  radii.push(0.03);
  let compositeAlpha = 0;
  return radii.map((radiusRatio, index) => {
    const targetAlpha = gradientAlphaAt(stops, index === radii.length - 1 ? 0 : radiusRatio);
    const alpha = targetAlpha <= compositeAlpha
      ? 0
      : 1 - (1 - targetAlpha) / (1 - compositeAlpha);
    compositeAlpha = targetAlpha;
    return { radiusRatio, alpha };
  });
}

export function influenceUniformAlpha(view: SystemMapModeView): number {
  if (view.mode === "diplomacy") return 0;
  if (view.mode === "resources") return 0.055;
  if (view.tone === "unknown" || view.tone === "uncontrolled") return 0.075;
  if (view.tone === "unavailable") return 0.045;
  if (view.mode === "colonization") return 0.2;
  return 0.16;
}

export function diplomacyBorderAlphaAtZoom(zoom: number): number {
  const normalizedZoom = Number.isFinite(zoom) ? zoom : 1;
  const strategicVisibility = Math.max(0, Math.min(1, (1.05 - normalizedZoom) / 0.4));
  return Math.round(strategicVisibility * 90_000) / 1_000_000;
}

export function influenceBorderAlpha(view: SystemMapModeView, zoom: number): number {
  if (view.mode !== "diplomacy") return 0.14;
  if (!hasDiplomacyController(view)) return 0;
  return diplomacyBorderAlphaAtZoom(zoom);
}
