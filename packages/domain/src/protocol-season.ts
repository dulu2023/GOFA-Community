export type ProtocolSeasonStatus = "registration" | "active" | "frozen" | "settling" | "archived";

export type OperationalSeasonPhase = "registration" | "active" | "readOnlySettlement" | "archived";

export type ProtocolSeasonWindow = {
  startsAt: Date;
  freezesAt: Date;
  settlesAt: Date;
};

export function operationalSeasonPhaseAt(
  window: ProtocolSeasonWindow,
  lifecycle: { status: ProtocolSeasonStatus; checkpoint: string | null },
  now: Date
): OperationalSeasonPhase {
  if (lifecycle.status === "archived" && lifecycle.checkpoint === "complete") return "archived";
  if (now < window.startsAt) return "registration";
  if (lifecycle.status === "active" && now < window.freezesAt) return "active";
  return "readOnlySettlement";
}

export function assertCommandCompletesBeforeFreeze(
  window: ProtocolSeasonWindow,
  completesAt: Date
): void {
  if (completesAt >= window.freezesAt) throw new Error("SEASON_COMMAND_EXCEEDS_FREEZE");
}

export function canTransitionSeason(
  current: ProtocolSeasonStatus,
  next: ProtocolSeasonStatus
): boolean {
  return (current === "registration" && next === "active")
    || (current === "active" && next === "frozen")
    || (current === "frozen" && next === "settling")
    || (current === "settling" && next === "archived");
}
