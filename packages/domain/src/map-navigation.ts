export type MapMode = "ownership" | "diplomacy" | "resources" | "colonization";
export type Camera = { x: number; y: number; zoom: number; mode: MapMode };
export type MapNavigation = {
  level: "galaxy" | "system";
  selectedSystemId: string | null;
  camera: Camera;
};

export const createMapNavigation = (camera: Camera): MapNavigation => ({
  level: "galaxy",
  selectedSystemId: null,
  camera
});

export const selectSystem = (state: MapNavigation, id: string): MapNavigation => ({
  ...state,
  selectedSystemId: id
});

export const enterSelectedSystem = (state: MapNavigation): MapNavigation => {
  if (!state.selectedSystemId) throw new Error("Select a system before entering");
  return { ...state, level: "system" };
};

export const leaveSystem = (state: MapNavigation): MapNavigation => ({
  ...state,
  level: "galaxy"
});
