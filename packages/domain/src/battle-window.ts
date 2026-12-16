/** Ordinary combat closes on UTC wall-clock five-minute boundaries.
 * Arrival exactly at a boundary belongs to that boundary, not the next one.
 * Scan mission combat does not use this clock.
 */
export const BATTLE_WINDOW_MS = 5 * 60_000;
export function battleWindowAt(arrivalAtMs: number): number {
  if (!Number.isFinite(arrivalAtMs)) throw new RangeError('Invalid battle arrival time');
  return Math.ceil(arrivalAtMs / BATTLE_WINDOW_MS) * BATTLE_WINDOW_MS;
}
