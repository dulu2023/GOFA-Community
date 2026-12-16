import { sliceAccelerationRules } from "@gofa/content/acceleration-rules";

export function quoteCreditAcceleration(remainingMs: number): number {
  if (!Number.isFinite(remainingMs)) {
    throw new RangeError("Remaining duration must be finite");
  }
  if (remainingMs <= 0) return 0;

  const quote = Math.round(
    sliceAccelerationRules.maximumCredits * remainingMs
      / (remainingMs + sliceAccelerationRules.halfSaturationMs)
  );
  return Math.max(1, Math.min(sliceAccelerationRules.maximumCredits, quote));
}
