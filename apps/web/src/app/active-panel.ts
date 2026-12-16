export type DispatchOrderKind = "attack" | "transport" | "station" | "transfer" | "espionage";
export type DispatchStage = "pick" | "compose" | "cargo" | "confirm";

type RootPanel =
  | { kind: "none" }
  | { kind: "planetList" }
  | { kind: "fleetList" }
  | { kind: "planetBase"; planetId: string }
  | { kind: "mothership" }
  | { kind: "alliance"; allianceId?: string | null }
  | { kind: "fleetDetails"; fleetId: string; view?: "showcase" | "loadout" }
  | { kind: "movementDetails"; orderId: string }
  | {
      kind: "dispatch";
      orderKind: DispatchOrderKind;
      stage: DispatchStage;
      planetId: string;
    };

type ReportsPanel = { kind: "reports"; reportId?: string; returnTo?: RootPanel };
type CommanderPanel = { kind: "commander"; returnTo?: RootPanel };
type PlayerProfilePanel = {
  kind: "playerProfile";
  playerId: string;
  returnTo?: RootPanel | ReportsPanel;
};

export type ActivePanel = RootPanel | ReportsPanel | CommanderPanel | PlayerProfilePanel;

export type PanelEvent =
  | { type: "openPlanetList" }
  | { type: "openFleetList" }
  | { type: "openPlanetBase"; planetId: string }
  | { type: "openCommander" }
  | { type: "openMothership" }
  | { type: "openAlliance"; allianceId?: string | null }
  | { type: "openReports" }
  | { type: "openReportDetail"; reportId: string }
  | { type: "openPlayerProfile"; playerId: string }
  | { type: "openFleetDetails"; fleetId: string; view?: "showcase" | "loadout" }
  | { type: "openMovementDetails"; orderId: string }
  | { type: "startDispatch"; orderKind: DispatchOrderKind; planetId: string }
  | { type: "setDispatchStage"; stage: DispatchStage }
  | { type: "cancelDispatch" }
  | { type: "viewerChanged" }
  | { type: "dismissAll" }
  | { type: "back" }
  | { type: "close" };

export function transitionPanel(state: ActivePanel, event: PanelEvent): ActivePanel {
  switch (event.type) {
    case "openPlanetList": return { kind: "planetList" };
    case "openFleetList": return { kind: "fleetList" };
    case "openPlanetBase": return { kind: "planetBase", planetId: event.planetId };
    case "openCommander": return state.kind === "planetBase"
      ? { kind: "commander", returnTo: state }
      : { kind: "commander" };
    case "openMothership": return { kind: "mothership" };
    case "openAlliance": return event.allianceId === undefined
      ? { kind: "alliance" }
      : { kind: "alliance", allianceId: event.allianceId };
    case "openReports": {
      if (state.kind === "reports") return { kind: "reports", returnTo: state.returnTo };
      const candidate = state.kind === "playerProfile"
        ? state.returnTo?.kind === "reports" ? state.returnTo.returnTo : state.returnTo
        : state.kind === "none" ? undefined : state;
      const returnTo = candidate?.kind === "planetBase" ? candidate : undefined;
      return returnTo ? { kind: "reports", returnTo } : { kind: "reports" };
    }
    case "openReportDetail": return state.kind === "reports"
      ? { ...state, reportId: event.reportId }
      : { kind: "reports", reportId: event.reportId };
    case "openPlayerProfile": {
      const returnTo: RootPanel | ReportsPanel | undefined = state.kind === "playerProfile" || state.kind === "commander"
        ? state.returnTo
        : state.kind === "none" ? undefined : state;
      return returnTo
        ? { kind: "playerProfile", playerId: event.playerId, returnTo }
        : { kind: "playerProfile", playerId: event.playerId };
    }
    case "openFleetDetails": return event.view
      ? { kind: "fleetDetails", fleetId: event.fleetId, view: event.view }
      : { kind: "fleetDetails", fleetId: event.fleetId };
    case "openMovementDetails": return { kind: "movementDetails", orderId: event.orderId };
    case "startDispatch": return {
      kind: "dispatch",
      orderKind: event.orderKind,
      stage: "pick",
      planetId: event.planetId
    };
    case "setDispatchStage": return state.kind === "dispatch"
      ? { ...state, stage: event.stage }
      : state;
    case "cancelDispatch": return state.kind === "dispatch" ? { kind: "none" } : state;
    case "viewerChanged": return state.kind === "planetList" || state.kind === "fleetList"
      ? state
      : { kind: "none" };
    case "dismissAll": return { kind: "none" };
    case "close": return state.kind === "reports" || state.kind === "commander" || state.kind === "playerProfile"
      ? state.returnTo ?? { kind: "none" }
      : { kind: "none" };
    case "back": {
      if (state.kind === "fleetDetails") return { kind: "fleetList" };
      if (state.kind === "reports" && state.reportId !== undefined) {
        return state.returnTo ? { kind: "reports", returnTo: state.returnTo } : { kind: "reports" };
      }
      if (state.kind === "playerProfile") return state.returnTo ?? { kind: "none" };
      if (state.kind === "commander") return state.returnTo ?? { kind: "none" };
      return { kind: "none" };
    }
  }
}
