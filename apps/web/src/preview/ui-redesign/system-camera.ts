export type SystemCamera = { yaw: number; pitch: number; distance: number; offsetY:number };
export type SystemOrbit = { radius: number; angle: number };
export type SystemViewport = { width: number; height: number };
export const DEFAULT_SYSTEM_CAMERA: SystemCamera = { yaw: 0, pitch: 38, distance: 4,offsetY:0 };
const radians = Math.PI / 180;
export const PLANET_DIAMETER = .11;
// Stronger presentation contrast: diameter follows slots, not their square root.
// Keep the 12-slot reference and a readable minimum; not an original numeric formula.
export function planetDiameter(slots: number): number {
  return PLANET_DIAMETER * Math.max(.35,Math.min(12,Number.isFinite(slots)?slots:12)/12);
}
const FOCAL_LENGTH=1.6;

// Distinct orbits for every body, with no seven-slot modulo collisions.
export function orbitFor(index: number, count: number): SystemOrbit {
  return { radius: .42 + .7 * index / Math.max(1, count - 1), angle: 105 + index * 137.508 };
}
export function dragSystemCamera(camera: SystemCamera, dx: number, dy: number, hemisphere: number): SystemCamera {
  return { ...camera, yaw: camera.yaw - dx * .4 * hemisphere, pitch: Math.max(0, Math.min(90, camera.pitch + dy * .35)) };
}
export function projectSystemPoint(orbit: SystemOrbit, camera: SystemCamera, viewport: SystemViewport) {
  const angle = (orbit.angle + camera.yaw) * radians;
  const x = orbit.radius * Math.cos(angle);
  const planarY = orbit.radius * Math.sin(angle);
  const y = planarY * Math.sin(camera.pitch * radians);
  const depth = planarY * Math.cos(camera.pitch * radians);
  const cameraDepth=camera.distance-depth;
  const visible=cameraDepth>.25;
  const scale = Math.min(viewport.width, viewport.height) * FOCAL_LENGTH / Math.max(.25, cameraDepth);
  return { x: viewport.width / 2 + x * scale, y: viewport.height * (.5+(camera.offsetY??0)) + y * scale, scale, depth,visible };
}
export function focusSystemCamera(camera: SystemCamera, orbit: SystemOrbit, viewport: SystemViewport): SystemCamera {
  const portrait = viewport.width <= 540 && viewport.height > viewport.width;
  const diameter = Math.min(viewport.width * (portrait ? .32 : .21), viewport.height * .34, 220);
  const targetX = viewport.width * (portrait ? .68 : .255);
  const targetY = viewport.height * (portrait ? .19 : .56);
  const x = (targetX - viewport.width / 2) * PLANET_DIAMETER / diameter;
  const angle = Math.acos(Math.max(-.95, Math.min(.95, x / orbit.radius))) / radians;
  const planarY = orbit.radius * Math.sin(angle * radians);
  // Portrait uses a camera framing offset; landscape keeps the sun anchored.
  const y = (portrait ? viewport.height * .03 : targetY - viewport.height / 2) * PLANET_DIAMETER / diameter;
  const pitch = Math.asin(Math.min(.95, y / planarY)) / radians;
  const desiredYaw = angle - orbit.angle;
  const delta = ((desiredYaw - camera.yaw) % 360 + 540) % 360 - 180;
  const distance = planarY * Math.cos(pitch * radians) + Math.min(viewport.width, viewport.height) * FOCAL_LENGTH * PLANET_DIAMETER / diameter;
  return { yaw: camera.yaw + delta, pitch, distance,offsetY:portrait?-.34:0 };
}
