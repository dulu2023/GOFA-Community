import { useEffect, useRef } from "react";

const DEFAULT_DURATION = 1_800;

export function CommandToast({
  message,
  onDismiss,
  duration = DEFAULT_DURATION
}: {
  message: string | null;
  onDismiss(): void;
  duration?: number;
}) {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (message === null) return;
    const timer = window.setTimeout(() => onDismissRef.current(), duration);
    return () => window.clearTimeout(timer);
  }, [duration, message]);

  if (message === null) return null;
  return <div className="command-toast" role="status" aria-live="polite">{message}</div>;
}
