import { useEffect } from "react";

export type ClaimPosition = {
  x: number;
  y: number;
};

export type XpClaimFeedbackEvent = {
  id: number;
  amount: number;
  position: ClaimPosition;
};

const FEEDBACK_DURATION_MS = 1_400;

export function XpClaimFeedback({ event, onComplete }: {
  event: XpClaimFeedbackEvent | null;
  onComplete(): void;
}) {
  useEffect(() => {
    if (!event) return;
    const timeout = window.setTimeout(onComplete, FEEDBACK_DURATION_MS);
    return () => window.clearTimeout(timeout);
  }, [event, onComplete]);

  if (!event) return null;
  const reducedMotion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  return (
    <div
      key={event.id}
      className={`xp-claim-feedback${reducedMotion ? " is-reduced-motion" : ""}`}
      role="status"
      aria-live="polite"
      style={{ left: event.position.x, top: event.position.y }}
    >
      {!reducedMotion ? <>
        <span className="xp-claim-feedback__ring" aria-hidden="true" />
        {Array.from({ length: 4 }, (_, index) => (
          <span key={index} className={`xp-claim-feedback__particle xp-claim-feedback__particle--${index + 1}`} aria-hidden="true" />
        ))}
      </> : null}
      <strong>+{event.amount} XP</strong>
    </div>
  );
}
