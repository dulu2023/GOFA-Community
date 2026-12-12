import { quadraticArc } from "../dist/apps/web/src/features/fleet-movement/route-geometry.js";
import { formatRemainingDuration } from "../dist/apps/web/src/features/fleet-movement/movement-time.js";

const origin = { x: 80, y: 180 };
const destination = { x: 720, y: 320 };
const viewport = { width: 800, height: 500 };
const durationMs = 120_000;

for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
  const position = quadraticArc(origin, destination, progress, viewport);
  const remaining = formatRemainingDuration(durationMs * (1 - progress));
  console.log({ progress, position, remaining });
}
