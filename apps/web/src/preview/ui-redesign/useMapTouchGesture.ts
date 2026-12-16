import { useEffect, useRef, type RefObject } from 'react';

type Point = { x: number; y: number };
type Options = {
  disabled?: boolean;
  ignoreSelector?: string;
  onStart(point: Point): void;
  onPan(dx: number, dy: number, point: Point): void;
  onPinch(factor: number, point: Point): void;
  onEnd(cancelled: boolean): void;
};

/** Touch owns its gesture until touchend, independently of pointer capture. */
export function useMapTouchGesture(stage: RefObject<HTMLDivElement | null>, options: Options) {
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    const points = new Map<number, Point>();
    let origin: Point | null = null;
    let moved = false;
    const reset = (cancelled: boolean) => {
      if (!points.size) return;
      points.clear(); origin = null; moved = false;
      latest.current.onEnd(cancelled);
    };
    const read = (event: TouchEvent) => Array.from(event.touches)
      .filter(touch => points.has(touch.identifier))
      .map(touch => ({ id: touch.identifier, x: touch.clientX, y: touch.clientY }));
    const start = (event: TouchEvent) => {
      const config = latest.current;
      if (config.disabled || (config.ignoreSelector && event.target instanceof Element && event.target.closest(config.ignoreSelector))) return;
      const wasEmpty = points.size === 0;
      for (const touch of Array.from(event.changedTouches)) points.set(touch.identifier, { x: touch.clientX, y: touch.clientY });
      if (wasEmpty) {
        origin = points.values().next().value!;
        moved = false;
        config.onStart(origin);
      }
      if (points.size >= 2 && event.cancelable) event.preventDefault();
    };
    const move = (event: TouchEvent) => {
      if (!points.size) return;
      if (latest.current.disabled) { reset(true); return; }
      const next = read(event);
      if (next.length >= 2) {
        if (event.cancelable) event.preventDefault();
        const [a, b] = next;
        const beforeA = points.get(a!.id)!, beforeB = points.get(b!.id)!;
        const before = Math.hypot(beforeA.x - beforeB.x, beforeA.y - beforeB.y);
        const after = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        if (before > 0 && after > 0) {
          moved = true;
          latest.current.onPinch(after / before, { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 });
        }
      } else if (next.length === 1) {
        const point = next[0]!, previous = points.get(point.id)!;
        if (!moved && origin && Math.hypot(point.x - origin.x, point.y - origin.y) < 4) return;
        // Keep sub-threshold taps clickable; cancel browser gestures only
        // once the contact becomes a map drag.
        if (event.cancelable) event.preventDefault();
        moved = true;
        latest.current.onPan(point.x - previous.x, point.y - previous.y, point);
      }
      for (const point of next) points.set(point.id, point);
    };
    const end = (event: TouchEvent) => {
      if (!points.size) return;
      const owned = Array.from(event.changedTouches).some(touch => points.has(touch.identifier));
      if (!owned) return;
      if (moved && event.cancelable) event.preventDefault();
      if (event.type === 'touchcancel') { reset(true); return; }
      const remaining = read(event);
      points.clear();
      for (const point of remaining) points.set(point.id, point);
      origin = remaining[0] ?? null;
      if (!points.size) { moved = false; latest.current.onEnd(false); }
    };
    const blur = () => reset(true);
    node.addEventListener('touchstart', start, { passive: false });
    window.addEventListener('touchmove', move, { passive: false });
    window.addEventListener('touchend', end, { passive: false });
    window.addEventListener('touchcancel', end, { passive: false });
    window.addEventListener('blur', blur);
    return () => {
      node.removeEventListener('touchstart', start);
      window.removeEventListener('touchmove', move);
      window.removeEventListener('touchend', end);
      window.removeEventListener('touchcancel', end);
      window.removeEventListener('blur', blur);
    };
  }, [stage]);
}
