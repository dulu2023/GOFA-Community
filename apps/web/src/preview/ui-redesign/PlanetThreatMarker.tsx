import type {IncomingFleetMovement} from "@gofa/contracts";
import {durationLabel} from "./operation-time.js";
import "./planet-threat-marker.css";

export function incomingThreatAt(movement: IncomingFleetMovement): number {
  return Date.parse(movement.combatAt ?? movement.dueAt);
}

export function incomingThreatLabel(movement: IncomingFleetMovement, now: number): string {
  const remainingMs = incomingThreatAt(movement) - now;
  return remainingMs > 0 ? durationLabel(remainingMs) : "战斗处理中";
}

export function PlanetThreatMarker() {
  return <span className="original-planet-threat-marker" aria-hidden="true">
    <svg viewBox="0 0 100 90" aria-hidden="true">
      <path d="M50 3 97 86H3Z" fill="#ffd000" stroke="#322400" strokeWidth="2"/>
      <path d="m50 31-3 29-12-17 5 25-19-7 15 15h30l14-17-21 9 7-24-13 17Z" fill="#080b0b"/>
    </svg>
  </span>;
}
