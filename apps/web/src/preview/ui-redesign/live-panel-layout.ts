// These pages replace the HUD, rather than floating over the current system.
export function isFullscreenLivePanel(panel: string | null): boolean {
  return panel !== null && ['starlist','fleet','reports','commander','dispatch','mothership','alliance','player','bookmarks','rankings','settings'].includes(panel);
}
