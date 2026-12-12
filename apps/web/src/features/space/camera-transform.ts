import type { Container } from "pixi.js";

export type SpatialCamera = { x: number; y: number; zoom: number };
export type ViewportSize = { width: number; height: number };
export type ViewportPoint = { x: number; y: number };

export const MIN_SPATIAL_ZOOM = 0.65;
export const MAX_SPATIAL_ZOOM = 2.4;

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

export function panSpatialCamera<T extends SpatialCamera>(
  camera: T,
  deltaX: number,
  deltaY: number
): T {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return camera;
  return { ...camera, x: camera.x + deltaX, y: camera.y + deltaY };
}

export function zoomSpatialCameraAtPoint<T extends SpatialCamera>(
  camera: T,
  requestedZoom: number,
  point: ViewportPoint,
  viewport: ViewportSize
): T {
  const nextZoom = Math.min(
    MAX_SPATIAL_ZOOM,
    Math.max(MIN_SPATIAL_ZOOM, finite(requestedZoom, camera.zoom))
  );
  const centerX = viewport.width / 2;
  const centerY = viewport.height / 2;
  const ratio = nextZoom / camera.zoom;
  return {
    ...camera,
    x: point.x - centerX - (point.x - centerX - camera.x) * ratio,
    y: point.y - centerY - (point.y - centerY - camera.y) * ratio,
    zoom: nextZoom
  };
}

export function spatialCameraCssTransform(camera: SpatialCamera): string {
  return `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`;
}

export function focusSpatialCamera<T extends SpatialCamera>(
  camera: T,
  point: ViewportPoint,
  viewport: ViewportSize,
  zoom = 1.45,
  focusAt: ViewportPoint = { x: viewport.width / 2, y: viewport.height / 2 }
): T {
  const nextZoom = Math.min(MAX_SPATIAL_ZOOM, Math.max(MIN_SPATIAL_ZOOM, zoom));
  const centerX = viewport.width / 2;
  const centerY = viewport.height / 2;
  return {
    ...camera,
    x: focusAt.x - centerX - (point.x - centerX) * nextZoom,
    y: focusAt.y - centerY - (point.y - centerY) * nextZoom,
    zoom: nextZoom
  };
}

export function applySpatialCamera(
  layer: Container,
  camera: SpatialCamera,
  viewport: ViewportSize
): void {
  layer.pivot.set(viewport.width / 2, viewport.height / 2);
  layer.position.set(viewport.width / 2 + camera.x, viewport.height / 2 + camera.y);
  layer.scale.set(camera.zoom);
}
