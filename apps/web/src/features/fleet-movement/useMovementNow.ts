import { useEffect, useState } from "react";

export function useMovementNow(now: () => number): number {
  const [current, setCurrent] = useState(() => now());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const update = () => {
      const next = now();
      setCurrent(next);
      const delay = Math.max(1, 1_000 - (next % 1_000));
      timer = setTimeout(() => {
        if (!stopped) update();
      }, delay);
    };

    update();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [now]);

  return current;
}
